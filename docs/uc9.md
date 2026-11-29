# UC9: Online, do not disturb, offline

## Rules

| Status | Live messages | Notifications (UC8) | Shown to others (UC10) |
|---|---|---|---|
| **Online** | yes | yes (per preference) | online |
| **Do not disturb** | yes | **no** | do not disturb |
| **Offline** | **no**, paused | no | offline |

- The status is **chosen by the user** in the profile menu (bottom left) and **saved on the account**, so it survives reloads and applies to every device.
- **Offline** means the user receives no live messages, typing or drafts. The app shows a banner: "You are offline. Incoming messages are paused." The user can't send messages while offline.
- Switching **back to online or DND** fetches everything missed while offline (the UC7 catch-up) and resumes live delivery.

## Database

A separate, additive migration adds two columns to `users`. It doesn't touch the earlier migrations.

[backend/database/migrations/1794000000004_add_user_presence_and_notifications.ts](../backend/database/migrations/1794000000004_add_user_presence_and_notifications.ts)

```ts
this.schema.raw(
  `ALTER TABLE users ADD COLUMN status varchar(8) NOT NULL DEFAULT 'online'
   CHECK (status IN ('online', 'dnd', 'offline'))`
)
this.schema.raw(
  `ALTER TABLE users ADD COLUMN notification_mode varchar(8) NOT NULL DEFAULT 'all'
   CHECK (notification_mode IN ('all', 'mentions'))`
)
```

The migration uses raw `ALTER TABLE` rather than Knex's `enum()`. On SQLite, which the tests use, `enum()` would rebuild the `users` table, and that fails because other tables have foreign keys to `users`. PostgreSQL accepts either form.

**Supabase:** run `node ace migration:run` once from `backend` to add the columns.

## API

| Request | Body | Returns |
|---|---|---|
| `PATCH /api/v1/account/status` | `{ "status": "online" \| "dnd" \| "offline" }` | the profile, now including `status` |
| `PATCH /api/v1/account/notifications` | `{ "mode": "all" \| "mentions" }` | the profile, now including `notificationMode` |

`GET /account/profile`, signup and login now return `status` and `notificationMode` too. An invalid value gives `422`; a request without a login gives `401`.

## How offline pauses delivery

A socket receives a channel's events only while it's in that channel's room (Part 1). So "offline" simply means **the user's sockets are in no channel rooms**. They stay connected, so going back online is instant and needs no reconnect.

[backend/app/services/realtime.ts](../backend/app/services/realtime.ts)

```ts
async statusChanged(userId: number, previous: UserStatus, status: UserStatus) {
  this.epoch++
  const sockets = await io.in(userRoom(userId)).fetchSockets()
  if (status === 'offline') {
    for (const socket of sockets) this.leaveChannels(socket)
  } else if (previous === 'offline') {
    for (const socket of sockets) await this.joinChannels(socket, userId)
    // Rooms are back: the client catches up everything missed while offline.
    io.to(userRoom(userId)).emit('ready')
  }
}
```

The same check applies when a socket **connects** while the user is offline: `joinChannels()` reads the status and joins nothing.

```ts
const user = await db.from('users').where('id', userId).select('status').first()
const rows = user && user.status !== 'offline'
  ? await db.from('channel_members').where('user_id', userId).select('channel_id')
  : []
```

Do not disturb stays in the rooms. It still receives messages; only the notifications are muted (UC8).

## Going back online without losing messages

The order of steps matters:

1. The client sends `PATCH /account/status { status: 'online' }`.
2. The server saves the status, **puts the sockets back into their rooms**, and only then responds:
   ```ts
   user.status = status
   await user.save()
   await realtime.statusChanged(user.id, previous, status)
   return serialize(UserTransformer.transform(user))
   ```
3. The client then runs the UC7 catch-up (`after = confirmed cursor`).

A message committed **before** step 2 is in the database and found by the catch-up. A message committed **after** step 2 arrives live. None falls between the two. The server also sends `ready`, so other tabs of the same user catch up as well.

## Frontend

- [services/api/workspace.js](../frontend/src/services/api/workspace.js): `setStatus()` and `setNotificationMode()` call the endpoints. `mapUser` now carries `status` and `notifications`.
- [services/index.js](../frontend/src/services/index.js): `capabilities.presence = true` turns on the status menu in [ChatLayout.vue](../frontend/src/layouts/ChatLayout.vue).
- [useLiveUpdates.js](../frontend/src/features/chat/composables/useLiveUpdates.js): while offline, `sync()` does nothing (no HTTP reconciliation either). A watcher runs `sync()` when the status leaves offline:
  ```js
  // UC9: offline receives nothing; reconciliation waits for going online.
  if (auth.user.status === 'offline') return
  ```
- These pieces already existed and are reused: the offline banner with its "Go online" button, the block on sending while offline, and the status dot on the avatar.

## Tests

[backend/tests/functional/status.spec.ts](../backend/tests/functional/status.spec.ts) uses real sockets and several users:

- new accounts are `online` with `all`; both can be changed; invalid values give `422`; anonymous requests give `401`
- **offline** gets no live messages; switching to online sends `ready`; catch-up returns exactly the missed message; later messages arrive live
- a user who **connects while offline** receives nothing
- **do not disturb** still receives messages live

[frontend/tests/api-workspace.test.js](../frontend/tests/api-workspace.test.js) covers:

- **"status and notification preference are saved through the API and mapped"**
