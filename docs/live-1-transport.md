# Part 1: Real-time transport (Socket.IO)

The foundation for UC7–UC11. Before this part, the frontend asked the server for news every 3 seconds. Now the server pushes changes to the clients as they happen.

## Why Socket.IO

- It runs on the **same HTTP server and port** as the AdonisJS API (3333), so no second server is needed.
- It reconnects automatically after a network drop.
- **Rooms** fit the chat model directly: one room per channel, one room per user.

## How a connection works

1. After login, or after a page reload restores the session, the frontend opens a socket with the **same access token** the REST API uses:
   ```js
   socket = io(url, { auth: { token }, transports: ['websocket', 'polling'] })
   ```
2. The server verifies the token with the same provider as the HTTP `auth` middleware. A missing or invalid token is refused with `E_UNAUTHORIZED`.
3. The server joins the socket to:
   - `user:<id>`: all of that user's tabs and devices
   - `channel:<id>`: one room for each channel the user is a **member of, according to the database**
4. The server sends `ready`. The client then **reconciles over HTTP**: it reloads the channel list and catches up messages (see Part 2). Anything committed after that point arrives live.

This happens on the first connection **and after every reconnect**, so a dropped connection loses nothing.

[backend/app/services/realtime.ts](../backend/app/services/realtime.ts)

```ts
private async authenticate(socket: Socket) {
  const raw = socket.handshake.auth?.token
  if (typeof raw !== 'string' || !raw) throw new Error('missing token')
  const token = await User.accessTokens.verify(new Secret(raw))
  if (!token) throw new Error('invalid token')
  const user = await User.find(token.tokenableId)
  if (!user) throw new Error('unknown user')
  socket.data.tokenId = String(token.identifier)
  socket.data.user = { id: user.id, nickname: user.nickname, firstName: user.firstName, lastName: user.lastName }
}
```

## Who receives what: rooms follow committed membership

The client never says "subscribe me to channel 5". Room membership is decided only by the server:

- **On connect:** from the `channel_members` table.
- **Afterwards:** from the committed membership events that the channel service already publishes (`channelEvents`).

| Event (after commit) | Server action | Client receives |
|---|---|---|
| `channel.created` | creator's sockets join `channel:<id>` | `channels:changed` |
| `member.added` (join, invite) | that user's sockets join `channel:<id>` | user: `channels:changed`; channel: `members:changed` |
| `member.removed` (leave, revoke, kick/ban) | that user's sockets **leave** `channel:<id>` first | user: `channel:removed`; channel: `members:changed` |
| `channel.deleted` (admin leaves, `/quit`, expiry) | everybody leaves `channel:<id>` | `channel:removed` |
| message committed | none | channel: `message` |

```ts
case 'member.removed':
  // Leave first, so the removed user gets nothing more from this channel.
  io.in(userRoom(event.userId)).socketsLeave(room)
  io.to(userRoom(event.userId)).emit('channel:removed', { channelId: event.channelId })
  io.to(room).emit('members:changed', { channelId: event.channelId })
  break
```

So a revoked or banned user stops receiving the channel's messages **immediately**, without reconnecting and without any polling delay.

### Race on connect

The membership read on connect is asynchronous. A revoke could commit *during* that read, and the socket would then join a room it no longer belongs to. To prevent that, every membership event increments a counter (`epoch`). If the counter changed while the read was running, the server reads again:

```ts
do {
  seen = this.epoch
  const rows = await db.from('channel_members').where('user_id', userId).select('channel_id')
  ids = rows.map((row) => Number(row.channel_id))
} while (seen !== this.epoch)
if (socket.connected) socket.join(ids.map(channelRoom))
```

## Messages are broadcast only after commit

`MessageService.send()` emits `messageEvents.emit('created', message)` only **after** `withMember()` has returned, which means the transaction has committed. A message that was rolled back (validation failed, the user isn't a member, the channel expired) is never broadcast.

[backend/app/services/message_service.ts](../backend/app/services/message_service.ts)

```ts
async send(channelId: number, senderId: number, body: string): Promise<MessageDto> {
  const message = await this.insert(channelId, senderId, body)
  // withMember has returned, so the transaction is committed: safe to announce.
  messageEvents.emit('created', message)
  return message
}
```

Messages are still **sent over HTTP** (`POST /channels/:id/messages`). That keeps validation, error codes and tests in one place. The socket only delivers.

## Logout closes live connections

Logout deletes the token, and the server disconnects every socket that was opened with that token:

```ts
await User.accessTokens.delete(user, tokenId)
await realtime.disconnectToken(String(tokenId))
```

## Where it is started

[backend/providers/realtime_provider.ts](../backend/providers/realtime_provider.ts) attaches Socket.IO in the provider's `ready()` hook, after AdonisJS has created the HTTP server. This happens only in the `web` environment; tests attach it themselves.

- **Development:** the Quasar dev server proxies `/socket.io` to `localhost:3333` (`ws: true` in `quasar.config.js`), so the browser connects to the same origin.
- **Production:** set `SIDEBY_SOCKET_URL` for the frontend build if the API is on another origin, and `CORS_ORIGIN` on the backend.

## Frontend

| File | Role |
|---|---|
| [services/api/realtime.js](../frontend/src/services/api/realtime.js) | Opens and closes the socket and forwards server events as `(kind, payload)` |
| [services/api/workspace.js](../frontend/src/services/api/workspace.js) | Connects after login or session restore, disconnects on logout or expiry; `onExternalChange` maps message payloads |
| [features/chat/composables/useLiveUpdates.js](../frontend/src/features/chat/composables/useLiveUpdates.js) | `ready` → full sync; `message` → merge; `channels`/`channel-removed` → reload the list; `members` → refresh the member panel |
| [features/chat/messages.store.js](../frontend/src/features/chat/messages.store.js) | `receive(message)` merges into loaded channels, skipping duplicates by id |

The 3-second polling is gone. The frontend still reconciles once when the window gets focus again, as a safety net.

## Tests

[backend/tests/functional/realtime.spec.ts](../backend/tests/functional/realtime.spec.ts) uses real Socket.IO clients and several users:

- connections without a token, or with an invalid one, are refused
- members get messages live, the sender's own tabs too, and outsiders don't
- an invited user starts receiving without reconnecting
- revoked, banned and leaving users get `channel:removed` and no further messages
- remaining members get `members:changed`
- deleting a channel notifies every member
- logout closes sockets opened with that token

[frontend/tests/realtime.test.js](../frontend/tests/realtime.test.js) uses a fake socket:

- login opens a socket with the token, and logout closes it
- events reach listeners, and live messages are mapped like history items

## Limits

The event bus is **in-process**. Running several backend processes would need a shared adapter (for example the Socket.IO Redis adapter). The same applies if the `channels:expire` cleanup runs as a separate process: its deletions aren't pushed live, but clients still see them on their next reconnect or focus sync.
