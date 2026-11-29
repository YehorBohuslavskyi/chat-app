# UC7: Message history and catching up on missed messages

## What the user sees

- Opening a channel shows the **newest 20 messages**.
- **Scrolling up** loads older messages, 20 at a time ("infinite scroll"), until the beginning of the channel.
- New messages appear **live** (Part 1).
- After a **lost connection**, a **return to the tab**, or **going back online** (UC9), everything missed is fetched. Nothing is skipped, nothing is shown twice, and the order is always correct.

## Server: one endpoint, three modes

`GET /api/v1/channels/:id/messages` (members only):

| Query | Returns | Used for |
|---|---|---|
| `?limit=20` | the newest 20 | opening a channel |
| `?before=<id>&limit=20` | 20 older than `<id>` | scrolling up |
| `?after=<id>&limit=50` | everything newer than `<id>`, oldest first | catching up |

`hasMore` tells the client whether to ask again. The server fetches `limit + 1` rows; if the extra row exists, there is more.

[backend/app/services/message_service.ts](../backend/app/services/message_service.ts) (`history()`)

```ts
.limit(limit + 1)
if (before !== undefined) query.where('msg.id', '<', before)
if (after !== undefined) query.where('msg.id', '>', after).orderBy('msg.id', 'asc')
else query.orderBy('msg.id', 'desc')
const rows = await query
const hasMore = rows.length > limit
const page = rows.slice(0, limit)
if (after === undefined) page.reverse()  // always oldest first
```

## The race problem

The handoff warned that "an auto-increment ID alone does not guarantee transaction commit ordering". In general that's true:

1. Transaction A gets id **11**, transaction B gets id **12**.
2. B commits first, and a client receives 12 live.
3. If the client now remembers "I have up to 12" and later asks `after=12`, it never gets 11.

Two separate measures prevent this.

### 1. Server: within a channel, ids commit in order

A message is inserted only inside `ChannelService.withMember()`. That function locks the channel row with `SELECT … FOR UPDATE` **before** the insert and holds the lock until **commit**. A second sender in the same channel waits at the lock, so it gets its id only after the first message is committed.

```
sender A:  lock channel ── insert (id 11) ── update last_message_at ── COMMIT ── unlock
sender B:          wait for lock ……………………………………………………………………………… lock ── insert (id 12) ── COMMIT
```

So **within one channel**, ids are assigned and committed in the same order. When a reader sees id N in a channel, every smaller id of that channel is already committed and visible. A history response is therefore **complete up to its last id**. (Ids interleave across channels, but every query is per channel, so that doesn't matter.)

### 2. Client: a confirmed cursor that only history moves

The socket can still lose messages, for example during a reconnect. So the client keeps, per channel, a **confirmed cursor**: the highest id up to which it is known to hold *every* message.

| Source | Shown? | Moves cursor? |
|---|---|---|
| newest page (opening the channel) | yes | yes, to its last id |
| catch-up page (`after=cursor`) | yes | yes, to its last id |
| older page (`before=…`) | yes | no |
| **live socket message** | **yes, immediately** | **no** |
| own sent message | yes | no |

Catch-up always asks for `after=cursor`, so it fills every gap left by lost live messages. Duplicates collapse because messages are merged by id.

[frontend/src/features/chat/utils/history.js](../frontend/src/features/chat/utils/history.js)

```js
// A catch-up page (after = cursor): complete from cursor to its last item.
export function applyCatchUp(state, result) {
  merge(state, result.items)
  const last = result.items.at(-1)?.id
  if (last !== undefined) state.cursor = Math.max(state.cursor ?? 0, last)
}

// A live message: shown at once, but the cursor waits for confirmation.
export function applyLive(state, message) {
  merge(state, [message])
}
```

[frontend/src/features/chat/messages.store.js](../frontend/src/features/chat/messages.store.js)

```js
async function catchUp(id) {
  // …
  while (hasMore) {
    const result = await workspaceService.messageHistory(id, { after: state.cursor ?? 0, limit: 50 })
    applyCatchUp(state, result)
    hasMore = result.hasMore
  }
}
```

## When catch-up runs

[frontend/src/features/chat/composables/useLiveUpdates.js](../frontend/src/features/chat/composables/useLiveUpdates.js):

- **Socket `ready`** (first connect and every reconnect): `sync()`, which reloads channels and runs `catchUpAll()`.
- **Window focus or tab visible again:** `sync()`.
- **Status changes from offline to online or DND (UC9):** `sync()`.

The order matters. The server sends `ready` only **after** the socket has joined its channel rooms. Everything committed after that point arrives live, and everything before it is fetched by the catch-up. A message committed in between may arrive both ways; it's shown once.

## Infinite scroll

Already in [MessageList.vue](../frontend/src/features/chat/components/MessageList.vue):

- Scrolling near the top calls `loadOlder()`, and the scroll position is kept so the view doesn't jump.
- If the first page doesn't fill the screen, older pages load until it does, or until `hasMore` is false.

## Tests

**Backend** ([messages.spec.ts](../backend/tests/functional/messages.spec.ts)):

- **"history: newest page, older pages, catch-up and member-only access"**
- **"catch-up after a confirmed id returns every later message once, in order":** 8 concurrent sends from two users, then catch-up in one page and in steps of 3. Same ids, same order, nothing missing.

**Frontend** ([history.test.js](../frontend/tests/history.test.js)):

- a live message doesn't move the cursor, and a message lost during a reconnect is recovered by catch-up without duplicates
- out-of-order live delivery is sorted, and duplicates collapse
- older pages don't touch the cursor
- an empty catch-up keeps the cursor

The automated tests run on SQLite, which runs every transaction one after another. So the lock argument above holds on PostgreSQL by design, not because a test proved it there. The live check against Supabase is listed in the final report.
