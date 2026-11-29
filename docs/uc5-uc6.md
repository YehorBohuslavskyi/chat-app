# UC5 and UC6: how they work in our project

This document explains two use cases and points to the code that implements them:

- **UC5: leaving and deleting channels**, including automatic deletion of inactive channels.
- **UC6: mentioning members** with `@nickname`.

Both use the same building blocks:

- **Backend:** AdonisJS services with Lucid queries on PostgreSQL (Supabase).
- **Frontend:** Vue/Quasar stores and components that call the REST API.

---

## Common basis: the channel lock

Every operation on a channel, including leaving, deleting and sending a message, runs inside `ChannelService.locked()`. It does four things:

1. Opens a database transaction.
2. Locks the channel row with `SELECT … FOR UPDATE`, so two operations on the same channel can't interleave.
3. Checks whether the channel has expired. If it has, it deletes the channel and reports it as missing.
4. Runs the actual action. Lifecycle events (`channel.deleted`, `member.removed`, …) are published **only after the commit**, so a rolled-back operation never announces anything.

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L42-L69)

```ts
private async locked<T>(channelId: number, action: (trx, channel, events) => Promise<T>) {
  const events: ChannelEvent[] = []
  const result = await db.transaction(async (trx) => {
    const channel = await trx.from('channels').where('id', channelId).forUpdate().first()
    if (!channel) return { missing: true as const }
    if (this.expired(channel)) {
      await trx.from('channels').where('id', channelId).delete()
      events.push({ type: 'channel.deleted', channelId })
      return { missing: true as const }
    }
    return { missing: false as const, value: await action(trx, channel, events) }
  })
  publishChannelEvents(events)
  // Throw after commit so expiry deletion is not rolled back.
  if (result.missing) domainError('Channel not found or expired', 404, 'E_CHANNEL_NOT_FOUND')
  return result.value
}
```

---

## UC5: Leaving and deleting channels

### Rules

| Who | Action | Result |
|---|---|---|
| Ordinary member | `/cancel` or **Leave** in the UI | The member is removed; the channel stays. |
| Administrator (creator) | `/cancel`, `/quit`, **Leave** or **Delete** | The whole channel is deleted with everything in it. |
| Ordinary member | `/quit` (delete) | Rejected: only the administrator can delete. |
| Nobody (automatic) | No message for **more than 30 days** | The channel is deleted and its name becomes free. |

### 1. Entry points: slash commands and UI share one operation

The routes for the UI buttons and the `/commands` endpoint call the same service method, so the rules can't differ between them.

[backend/start/routes.ts](../backend/start/routes.ts)

```ts
router.post('channels/:id/leave', [ChannelsController, 'leave'])
router.delete('channels/:id', [ChannelsController, 'destroy'])
router.post('commands', [ChannelsController, 'command'])
```

[backend/app/controllers/channels_controller.ts](../backend/app/controllers/channels_controller.ts#L85-L91)

```ts
async leave(ctx: HttpContext) {
  return { data: await channels.leave(channelId(ctx), ctx.auth.user!.id) }
}

async destroy(ctx: HttpContext) {
  return { data: await channels.leave(channelId(ctx), ctx.auth.user!.id, true) }
}
```

In the command handler, `/cancel` means leave and `/quit` means delete:

[backend/app/controllers/channels_controller.ts](../backend/app/controllers/channels_controller.ts#L120-L122)

```ts
if (args.length) domainError(`Usage: ${command}`, 422, 'E_COMMAND_SYNTAX')
if (command === '/list') return { data: await channels.members(input.channelId, userId) }
return { data: await channels.leave(input.channelId, userId, command === '/quit') }
```

### 2. The leave/delete logic

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L348-L360)

```ts
async leave(channelId: number, userId: number, deleteOnly = false) {
  return this.locked(channelId, async (trx, channel, events) => {
    await this.requireMember(trx, channelId, userId)
    if (deleteOnly) this.requireAdmin(channel, userId)      // /quit: admin only
    if (channel.admin_id === userId) {                       // admin leaving = delete
      await trx.from('channels').where('id', channelId).delete()
      events.push({ type: 'channel.deleted', channelId })
      return { deleted: true }
    }
    await this.removeMember(trx, channelId, userId, events)  // ordinary member leaves
    return { deleted: false }
  })
}
```

When an ordinary member leaves, their kick votes are removed too, both the votes they cast and the votes against them:

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L277-L291)

```ts
await trx.from('channel_members').where({ channel_id: channelId, user_id: userId }).delete()
// Votes count current members and reset when a target leaves or is removed.
await trx
  .from('kick_votes')
  .where('channel_id', channelId)
  .where((query) => query.where('voter_id', userId).orWhere('target_id', userId))
  .delete()
events.push({ type: 'member.removed', channelId, userId })
```

### 3. Deleting a channel deletes everything in it

The code deletes only the `channels` row. Every dependent table has a foreign key with `ON DELETE CASCADE`, so the database removes the related rows itself:

- memberships, bans and kick votes
- messages, and through them, mentions

[backend/database/migrations/1794000000003_create_message_tables.ts](../backend/database/migrations/1794000000003_create_message_tables.ts)

```ts
table
  .integer('channel_id')
  .unsigned()
  .notNullable()
  .references('id')
  .inTable('channels')
  .onDelete('CASCADE')
```

The channel name is `UNIQUE`, so once the row is gone the name is free and anyone can create a new channel with it.

### 4. Automatic expiry after 30 days without messages

`channels.last_message_at` is set when the channel is created, and again by every new message (see UC6, step 4). A channel is expired when that time is **more than** 30 days ago:

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L32-L40)

```ts
private expired(channel: ChannelRow) {
  const time = /* last_message_at converted to milliseconds */
  return time < this.now().minus({ days: 30 }).toMillis()
}
```

Expiry is enforced in three places:

- **On every access:** `locked()` (shown above) deletes an expired channel before doing anything else.
- **When listing:** `list()` calls `expireOne()` for every channel the user belongs to, so an expired channel disappears from the sidebar.
- **Periodically:** an Ace command removes all expired channels in batches of 100. Run it manually or from a scheduler:

[backend/commands/expire_channels.ts](../backend/commands/expire_channels.ts)

```ts
export default class ExpireChannels extends BaseCommand {
  static commandName = 'channels:expire'
  static description = 'Delete channels with more than 30 days without messages'
  static options: CommandOptions = { startApp: true }

  async run() {
    const { default: ChannelService } = await import('#services/channel_service')
    const count = await new ChannelService().expireInactive()
    this.logger.success(`Expired ${count} channels`)
  }
}
```

```
node ace channels:expire
```

A message being sent and an expiry check can't overlap. Both lock the same channel row. If a message arrives first, it refreshes `last_message_at`, and the expiry check that follows sees an active channel.

### 5. Frontend: what the other members see

The frontend refreshes the channel list every 3 seconds. If the open channel has disappeared because someone left, it was deleted, or it expired, the store forgets its messages and shows a notice:

[frontend/src/features/channels/channels.store.js](../frontend/src/features/channels/channels.store.js)

```js
const remaining = new Set(channels.value.map(channel => channel.id))
for (const channel of before)
  if (!remaining.has(channel.id)) useMessagesStore().forget(channel.id)
if (previous && !remaining.has(previous.id))
  notice.value = `You no longer have access to #${previous.name}. You were removed, or the channel was deleted or expired after ${inactiveDays} days without messages.`
```

### Tests

[backend/tests/functional/backend_foundation.spec.ts](../backend/tests/functional/backend_foundation.spec.ts) covers:

- **"ordinary leaving preserves channel; administrator leaving cascades and releases name":** a member can't `/quit`, a member leaving keeps the channel, the administrator leaving deletes it and its memberships, and the name can be reused.
- **"expiration excludes exactly 30 days, commits deletion and releases the name":** exactly 30 days is still active; 30 days and 1 second is deleted.

[backend/tests/functional/messages.spec.ts](../backend/tests/functional/messages.spec.ts) covers:

- **"deleting a channel deletes its messages and mentions":** the cascade also removes messages and mentions.

---

## UC6: Mentioning members (`@nickname`)

### Rules

- A mention is `@` followed by a nickname (letters, digits, `_`, `-`), case-insensitive.
- The `@` must not be in the middle of a word, so `alice@example.com` is **not** a mention.
- Only **current members of the channel** can be mentioned. Mentioning yourself is ignored.
- Mentioned users see the message highlighted with a **"mentioned you"** label.

### 1. Typing: suggestions in the composer

When the text before the cursor ends with `@` plus part of a nickname, the composer suggests matching channel members. Clicking a suggestion completes the nickname.

[frontend/src/features/chat/components/MessageComposer.vue](../frontend/src/features/chat/components/MessageComposer.vue#L19-L47)

```js
const mentionQuery = computed(
  () => body.value.match(/(?:^|\s)@([a-zA-Z0-9_-]*)$/)?.[1]
)
const suggestions = computed(() =>
  mentionQuery.value === undefined
    ? []
    : props.members
        .filter(user => user.nickName.startsWith(mentionQuery.value.toLowerCase()))
        .slice(0, 5)
)
function mention(user) {
  body.value = body.value.replace(/@[a-zA-Z0-9_-]*$/, `@${user.nickName} `)
  input.value?.focus()
}
```

### 2. Sending: the API call

The frontend API adapter posts the message and converts the response IDs to strings, the format the rest of the frontend uses:

[frontend/src/services/api/workspace.js](../frontend/src/services/api/workspace.js)

```js
async sendMessage(id, body) {
  return mapMessage(await post(`/channels/${id}/messages`, { body }))
},
```

On the backend, the request is validated (1–4000 characters after trimming) before any database work:

[backend/app/validators/message.ts](../backend/app/validators/message.ts)

```ts
export const sendMessageValidator = vine.create({
  body: vine.string().trim().minLength(1).maxLength(4000),
})
```

### 3. Finding mentions in the text

The backend uses **the same regular expression as the frontend**, so both sides agree on what counts as a mention:

[backend/app/services/message_service.ts](../backend/app/services/message_service.ts#L4-L9)

```ts
// Same rule as frontend/src/features/chat/utils/mentions.js, so both sides agree on mentions.
const MENTION = /(?<![\w@])@([a-zA-Z0-9_-]+)/g

export function mentionedNicknames(body: string) {
  return [...new Set([...body.matchAll(MENTION)].map((match) => match[1].toLowerCase()))]
}
```

- `(?<![\w@])` means the `@` must not follow a letter, digit or another `@`. This rules out e-mail addresses and `@@x`.
- Nicknames are lowercased and duplicates removed. `@Ada … @ada` counts as one mention.

### 4. Saving the message and its mentions in one transaction

`send()` runs inside `withMember()`, which is `locked()` plus a membership check. All of the following succeed together or not at all:

1. Insert the message.
2. Turn nicknames into user IDs, keeping **only current channel members** other than the sender.
3. Insert one `message_mentions` row per mentioned user.
4. Refresh `channels.last_message_at`. This is what keeps the channel from expiring (UC5).

[backend/app/services/message_service.ts](../backend/app/services/message_service.ts#L92-L120)

```ts
async send(channelId: number, senderId: number, body: string) {
  return this.channels.withMember(channelId, senderId, async (trx) => {
    const createdAt = this.now().toJSDate()
    const [inserted] = await trx
      .table('messages')
      .insert({ channel_id: channelId, sender_id: senderId, body, created_at: createdAt })
      .returning('id')
    const id = Number(typeof inserted === 'object' ? inserted.id : inserted)

    // Only current channel members can be mentioned; mentioning yourself is ignored.
    const nicknames = mentionedNicknames(body)
    const mentioned: { id: number }[] = nicknames.length
      ? await trx
          .from('users as u')
          .join('channel_members as m', 'u.id', 'm.user_id')
          .where('m.channel_id', channelId)
          .whereIn('u.nickname', nicknames)
          .whereNot('u.id', senderId)
          .select('u.id')
      : []
    if (mentioned.length) {
      await trx
        .table('message_mentions')
        .insert(mentioned.map((user) => ({ message_id: id, user_id: user.id })))
    }

    await trx.from('channels').where('id', channelId).update({ last_message_at: createdAt })
    // … load the sender and return the message, including `mentions: [userId, …]`
  })
}
```

The mention table links messages and users many-to-many. Its composite primary key stops the same user from being stored twice for one message:

[backend/database/migrations/1794000000003_create_message_tables.ts](../backend/database/migrations/1794000000003_create_message_tables.ts)

```ts
this.schema.createTable('message_mentions', (table) => {
  table.integer('message_id').unsigned().notNullable()
    .references('id').inTable('messages').onDelete('CASCADE')
  table.integer('user_id').unsigned().notNullable()
    .references('id').inTable('users').onDelete('CASCADE')
  table.primary(['message_id', 'user_id'])
  table.index(['user_id'])
})
```

### 5. API response

`POST /api/v1/channels/:id/messages` returns `201`:

```json
{
  "data": {
    "id": 42,
    "channelId": 3,
    "senderId": 1,
    "body": "Hey @bob, check this",
    "createdAt": "2026-11-11T18:30:00.000Z",
    "sender": { "id": 1, "nickname": "alice", "firstName": "Alice", "lastName": "Smith" },
    "mentions": [2]
  }
}
```

Errors: `401` not logged in, `403 E_NOT_MEMBER`, `404 E_CHANNEL_NOT_FOUND` (missing or expired), `422` invalid body.
`GET /api/v1/channels/:id/messages` returns the same message shape, including `mentions`, so mentions are still there after a reload.

### 6. Displaying mentions

The frontend splits a message into plain text and mention parts, using the same pattern. A part is marked as a mention only if the nickname belongs to a channel member:

[frontend/src/features/chat/utils/mentions.js](../frontend/src/features/chat/utils/mentions.js)

```js
export function messageParts(body, members = []) {
  const known = new Set(members.map(user => user.nickName.toLowerCase()))
  return body
    .split(/((?<![\w@])@[a-zA-Z0-9_-]+)/g)
    .filter(Boolean)
    .map(text => ({
      text,
      mention: text.startsWith('@') && known.has(text.slice(1).toLowerCase())
    }))
}

export function isAddressed(body, user, members) {
  return messageParts(body, members).some(
    part => part.mention && part.text.slice(1).toLowerCase() === user?.nickName.toLowerCase()
  )
}
```

`MessageItem.vue` wraps mention parts in `<mark>`. If the current user is mentioned, it highlights the whole message and adds the label:

[frontend/src/features/chat/components/MessageItem.vue](../frontend/src/features/chat/components/MessageItem.vue)

```vue
<article class="message" :class="{ addressed }"
  :aria-label="addressed ? 'Message mentioning you' : undefined">
  …
  <span v-if="addressed" class="mention-label">mentioned you</span>
  <p>
    <template v-for="(part, index) in parts" :key="index">
      <mark v-if="part.mention">{{ part.text }}</mark>
      <template v-else>{{ part.text }}</template>
    </template>
  </p>
</article>
```

The other members get new messages through polling: every 3 seconds the frontend asks for messages newer than the last one it has (`GET …/messages?after=<last id>`). A mention therefore shows up for the mentioned user within about 3 seconds.

### Tests

[backend/tests/functional/messages.spec.ts](../backend/tests/functional/messages.spec.ts) covers:

- **"mention parsing matches the frontend rule":** case-insensitivity, no duplicates, e-mail addresses and `@@x` ignored.
- **"member sends a message: saved, mentions stored, last_message_at refreshed":** a mention of a non-member and a mention of yourself are **not** stored; only the other member is.
- **"non-members, anonymous users and invalid bodies are rejected":** `401`, `403`, `422` and `404`.

[frontend/tests/api-workspace.test.js](../frontend/tests/api-workspace.test.js) covers:

- **"messages: send and history map backend payloads and pass cursors":** the frontend maps the response correctly, including `mentions`.

Run them with:

```
cd backend  && node ace test
cd frontend && npm test
```

### Known limitation

The backend ignores mentions of yourself and stores no row for them. The frontend still highlights a message as "mentioned you" if you mention yourself. This only affects how the message looks.
