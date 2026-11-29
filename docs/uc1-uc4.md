# UC1–UC4: how they work in our project

This document explains four use cases and points to the code that implements them. UC5 and UC6 are in [uc5-uc6.md](uc5-uc6.md).

- **UC1: accounts.** Registration, login, staying logged in, logout.
- **UC2: channels.** Creating, joining, listing and discovering public and private channels.
- **UC3: messages.** Sending messages and loading the history.
- **UC4: membership management.** Invitations, revoking access, kick votes and bans.

How the pieces fit together:

- **Backend:** AdonisJS. HTTP routes go to controllers, controllers call services, and services use Lucid queries on PostgreSQL (Supabase). Input is validated with VineJS.
- **Frontend:** Vue/Quasar. Components use Pinia stores, which call the API adapter `frontend/src/services/api/workspace.js`.

Every route except signup and login requires a login token:

[backend/start/routes.ts](../backend/start/routes.ts)

```ts
router.group(() => {
  router.post('signup', [controllers.NewAccount, 'store'])
  router.post('login', [controllers.AccessTokens, 'store'])
}).prefix('auth')

router.group(() => {
  router.get('channels', [ChannelsController, 'index'])
  router.post('channels', [ChannelsController, 'store'])
  // … all channel and message routes …
}).use(middleware.auth())
```

---

## UC1: Accounts

### Rules

- Registration requires a **first name, last name, nickname, e-mail and password** (8–32 characters, entered twice).
- The **nickname and e-mail are unique**. Both are stored lowercase, so `ADA` and `ada` count as the same nickname.
- Passwords are stored only as a hash.
- After login, the client gets an **access token** that it sends as `Authorization: Bearer <token>`.
- **Logout** deletes that token on the server, so it stops working immediately.

### 1. Database: extending the users table

The starter `users` table got name and nickname columns in a separate migration. Existing accounts got a placeholder nickname so the column could become `NOT NULL`:

[backend/database/migrations/1794000000000_extend_accounts.ts](../backend/database/migrations/1794000000000_extend_accounts.ts)

```ts
this.schema.alterTable('users', (table) => {
  table.string('first_name', 100).notNullable().defaultTo('')
  table.string('last_name', 100).notNullable().defaultTo('')
  table.string('nickname', 32).nullable().unique()
})
// … existing users get nickname `legacy-<id>` …
this.schema.alterTable('users', (table) => {
  table.string('nickname', 32).notNullable().alter()
})
```

### 2. Validation

The validator trims and lowercases the input before checking it, and it checks uniqueness against the database:

[backend/app/validators/user.ts](../backend/app/validators/user.ts)

```ts
const email = () => vine.string().trim().toLowerCase().email().maxLength(254)
const password = () => vine.string().minLength(8).maxLength(32)

export const signupValidator = vine.create({
  firstName: vine.string().trim().minLength(1).maxLength(100),
  lastName: vine.string().trim().minLength(1).maxLength(100),
  nickname: vine.string().trim().toLowerCase().minLength(2).maxLength(32)
    .regex(/^[a-z0-9][a-z0-9_-]*$/)
    .unique({ table: 'users', column: 'nickname' }),
  email: email().unique({ table: 'users', column: 'email' }),
  password: password(),
  passwordConfirmation: password().sameAs('password'),
})
```

### 3. Registration and login

Registration creates the user and returns a token, so the user is logged in straight away. The password is hashed automatically by the `withAuthFinder(hash)` mixin on the `User` model.

[backend/app/controllers/new_account_controller.ts](../backend/app/controllers/new_account_controller.ts)

```ts
const { firstName, lastName, nickname, email, password } =
  await request.validateUsing(signupValidator)
const user = await User.create({
  firstName, lastName, nickname,
  fullName: `${firstName} ${lastName}`,
  email, password,
})
const token = await User.accessTokens.create(user)
return serialize({ user: UserTransformer.transform(user), token: token.value!.release() })
```

Login checks the e-mail and password and issues a new token. Logout deletes the current token:

[backend/app/controllers/access_tokens_controller.ts](../backend/app/controllers/access_tokens_controller.ts)

```ts
async store({ request, serialize }: HttpContext) {
  const { email, password } = await request.validateUsing(loginValidator)
  const user = await User.verifyCredentials(email, password)
  const token = await User.accessTokens.create(user)
  return serialize({ user: UserTransformer.transform(user), token: token.value!.release() })
}

async destroy({ auth }: HttpContext) {
  const user = auth.getUserOrFail()
  if (user.currentAccessToken) {
    await User.accessTokens.delete(user, user.currentAccessToken.identifier)
  }
  return { message: 'Logged out successfully' }
}
```

The response never contains the password. `UserTransformer` picks only public fields (`id`, `firstName`, `lastName`, `nickname`, `email`, …).

### 4. Frontend: storing the token and staying logged in

The API adapter keeps the token in `sessionStorage`. The password is never stored.

[frontend/src/services/api/workspace.js](../frontend/src/services/api/workspace.js)

```js
async function authenticate(path, input) {
  const result = await request(path, { method: 'POST', body: input, authenticated: false })
  generation++
  cache.clear()
  setToken(result.token)          // sessionStorage
  user = mapUser(result.user)
  return user
}
```

After a page reload, the stored token is checked with `GET /account/profile`. If the server answers `401` (the token expired or the user logged out elsewhere), the session is cleared and the login page is shown:

```js
async restoreSession() {
  if (!token) return null
  try {
    user = mapUser(await request('/account/profile'))
    return user
  } catch (error) {
    if (error.status === 401) return null
    throw error
  }
},
```

### Tests

[backend/tests/functional/backend_foundation.spec.ts](../backend/tests/functional/backend_foundation.spec.ts) covers:

- **"registration normalizes names, protects credentials and supports login/logout":** names are trimmed and lowercased, the password isn't returned and is stored hashed, a duplicate nickname gives `422`, and after logout the token gives `401`.
- **"unauthenticated requests and invalid commands are rejected":** a request without a token gets `401`.

---

## UC2: Channels

### Rules

- A channel is **public** (anyone can join) or **private** (invitation only).
- The channel name is **unique**: 2–32 characters, lowercase letters, digits, `_` and `-`.
- The creator becomes the channel's **administrator** and its first member.
- `/join name` joins an existing public channel, or **creates** the channel if the name is free. `/join name private` creates a private one.
- Users who were banned from a channel can't join it again on their own.
- The channel list shows the user's channels, with **new invitations at the top**.

### 1. Database

[backend/database/migrations/1794000000001_create_channel_tables.ts](../backend/database/migrations/1794000000001_create_channel_tables.ts)

```ts
this.schema.createTable('channels', (table) => {
  table.increments('id')
  table.string('name', 32).notNullable().unique()
  table.string('description', 160).notNullable().defaultTo('')
  table.enum('type', ['public', 'private']).notNullable()
  table.integer('admin_id').unsigned().notNullable().references('id').inTable('users')
  table.timestamp('created_at', { useTz: true }).notNullable()
  table.timestamp('last_message_at', { useTz: true }).notNullable().index()
})
this.schema.createTable('channel_members', (table) => {
  // channel_id, user_id → both ON DELETE CASCADE
  table.timestamp('joined_at', { useTz: true }).notNullable()
  table.timestamp('invited_at', { useTz: true }).nullable()
  table.boolean('invitation_seen').notNullable().defaultTo(true)
  table.primary(['channel_id', 'user_id'])
})
```

### 2. Creating a channel

The channel and the administrator's membership are created in one transaction. If an expired channel still holds the name, it's deleted first so the name can be reused.

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L98-L128)

```ts
async create(userId: number, input: { name: string; type: 'public' | 'private'; description?: string }) {
  const existing = await db.from('channels').where('name', input.name).first()
  if (existing) await this.expireOne(existing.id)
  // …
  const channel = await db.transaction(async (trx) => {
    const timestamp = this.now().toJSDate()
    await trx.table('channels').insert({
      name: input.name, type: input.type, description: input.description || '',
      admin_id: userId, created_at: timestamp, last_message_at: timestamp,
    })
    const created = await trx.from('channels').where('name', input.name).firstOrFail()
    await trx.table('channel_members').insert({
      channel_id: created.id, user_id: userId, joined_at: timestamp, invitation_seen: true,
    })
    // …
  })
}
```

### 3. Joining (`/join`)

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L130-L165)

```ts
async join(userId: number, name: string, type: 'public' | 'private' = 'public') {
  let existing = await db.from('channels').where('name', name).first()
  if (existing && (await this.expireOne(existing.id))) existing = undefined
  if (!existing) {
    try {
      return await this.create(userId, { name, type })     // free name → create
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      // A concurrent creator won the unique name; reapply access rules.
      existing = await db.from('channels').where('name', name).first()
    }
  }
  return this.locked(existing.id, async (trx, channel, events) => {
    const banned = await trx.from('channel_bans')
      .where({ channel_id: channel.id, user_id: userId }).first()
    if (banned) domainError('You are banned from this channel', 403, 'E_BANNED')
    const member = await trx.from('channel_members')
      .where({ channel_id: channel.id, user_id: userId }).first()
    if (member) return channel                               // already a member
    if (channel.type === 'private')
      domainError('An invitation is required', 403, 'E_PRIVATE_CHANNEL')
    await trx.table('channel_members').insert({ /* … */ })
    events.push({ type: 'member.added', channelId: channel.id, userId })
    return channel
  })
}
```

If two users try to create the same name at the same moment, the database's `UNIQUE` constraint rejects the second one. That user then simply joins the channel the first user created.

### 4. Listing and discovering

`list()` returns the user's channels, ordered so that unseen invitations come first:

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L167-L181)

```ts
return db.from('channels as c')
  .join('channel_members as m', 'c.id', 'm.channel_id')
  .where('m.user_id', userId)
  .select('c.*', 'm.invited_at', 'm.invitation_seen')
  .orderBy('m.invitation_seen', 'asc')
  .orderBy('m.invited_at', 'desc')
  .orderBy('c.name', 'asc')
```

`discover()` searches **only public, non-expired channels** that the user isn't banned from:

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L183-L198)

```ts
const rows = await db.from('channels')
  .where('type', 'public')
  .where('last_message_at', '>=', this.now().minus({ days: 30 }).toJSDate())
  .where('name', 'like', `%${query}%`)
  .whereNotIn('id', db.from('channel_bans').where('user_id', userId).select('channel_id'))
  .orderBy('name')
  .limit(50)
```

### 5. Frontend

Typed commands are parsed on the client first, so syntax errors show up without a server call. Then the matching store action runs. Creating or joining reloads the list and opens the channel:

[frontend/src/features/chat/utils/parseCommand.js](../frontend/src/features/chat/utils/parseCommand.js)

```js
const syntax = {
  join: { min: 1, max: 2, usage: '/join channel-name [private]' },
  invite: { min: 1, max: 1, usage: '/invite nickname' },
  // …
}
export function parseCommand(text) {
  const value = text.trim()
  if (!value.startsWith('/')) return { type: 'message', body: value }
  // … checks argument count, returns { type: 'command', name, args }
}
```

[frontend/src/features/channels/channels.store.js](../frontend/src/features/channels/channels.store.js)

```js
async function join(name, type) {
  const channel = await workspaceService.joinChannel(name, type)
  await refresh()
  await select(channel.id)
}
```

### Tests

[backend/tests/functional/backend_foundation.spec.ts](../backend/tests/functional/backend_foundation.spec.ts) covers:

- **"public discovery hides private, expired and banned channels"**
- **"UI routes and slash commands use the same channel rules":** `/join` and `POST /channels/join` lead to the same channel; the name is case-insensitive.
- **"unauthenticated requests and invalid commands are rejected":** an invalid channel name or `/join` syntax gives `422`.

---

## UC3: Sending messages and history

### Rules

- Only **members** of a channel can read and write its messages.
- A message has **1–4000 characters** after trimming.
- Every saved message updates `channels.last_message_at`. This keeps the channel from expiring; see UC5.
- History loads in pages of 20, starting with the newest messages, and older pages load as the user scrolls up.

### 1. Database

[backend/database/migrations/1794000000003_create_message_tables.ts](../backend/database/migrations/1794000000003_create_message_tables.ts)

```ts
this.schema.createTable('messages', (table) => {
  // Increasing id doubles as the history cursor (see data_model/logical_model.md).
  table.increments('id')
  table.integer('channel_id').unsigned().notNullable()
    .references('id').inTable('channels').onDelete('CASCADE')
  table.integer('sender_id').unsigned().notNullable()
    .references('id').inTable('users').onDelete('CASCADE')
  table.text('body').notNullable()
  table.timestamp('created_at', { useTz: true }).notNullable()
  table.index(['channel_id', 'id'])          // fast "newest messages of a channel"
})
```

This migration also enables Row Level Security and revokes access for Supabase's public API roles, as the earlier migrations do. Only our backend can read messages.

### 2. Routes and validation

[backend/start/routes.ts](../backend/start/routes.ts)

```ts
router.get('channels/:id/messages', [MessagesController, 'index'])
router.post('channels/:id/messages', [MessagesController, 'store'])
```

[backend/app/validators/message.ts](../backend/app/validators/message.ts)

```ts
export const sendMessageValidator = vine.create({
  body: vine.string().trim().minLength(1).maxLength(4000),
})

export const historyValidator = vine.create({
  before: vine.number().positive().withoutDecimals().optional(),
  after: vine.number().min(0).withoutDecimals().optional(),
  limit: vine.number().min(1).max(50).withoutDecimals().optional(),
})
```

### 3. Sending

`send()` runs inside `ChannelService.withMember()`, which does three things:

1. Locks the channel row.
2. Rejects missing or expired channels with `404`.
3. Rejects non-members with `403`.

The message, its mentions and the `last_message_at` update are saved in **one transaction**. Mentions are explained in UC6.

[backend/app/services/message_service.ts](../backend/app/services/message_service.ts#L92-L120)

```ts
async send(channelId: number, senderId: number, body: string) {
  return this.channels.withMember(channelId, senderId, async (trx) => {
    const createdAt = this.now().toJSDate()
    const [inserted] = await trx
      .table('messages')
      .insert({ channel_id: channelId, sender_id: senderId, body, created_at: createdAt })
      .returning('id')
    // … store mentions (UC6) …
    await trx.from('channels').where('id', channelId).update({ last_message_at: createdAt })
    // … return the message with sender details
  })
}
```

The membership check, reused from the channel service:

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L85-L96)

```ts
// Message writes must use this transaction and update last_message_at within it.
async withMember<T>(channelId: number, userId: number, action: (trx, channel) => Promise<T>) {
  return this.locked(channelId, async (trx, channel) => {
    await this.requireMember(trx, channelId, userId)
    return action(trx, channel)
  })
}
```

### 4. History with a cursor

Message IDs only ever grow, so the ID works as a page cursor:

| Request | Returns |
|---|---|
| `GET …/messages?limit=20` | The newest 20 messages (when a channel is opened) |
| `GET …/messages?before=<id>` | 20 messages older than `<id>` (scrolling up) |
| `GET …/messages?after=<id>` | Messages newer than `<id>` (checking for new ones) |

[backend/app/services/message_service.ts](../backend/app/services/message_service.ts#L36-L64)

```ts
const query = trx
  .from('messages as msg')
  .join('users as u', 'u.id', 'msg.sender_id')
  .where('msg.channel_id', channelId)
  .select(/* message + sender fields */)
  .limit(limit + 1)                       // one extra row tells us if there is more
if (before !== undefined) query.where('msg.id', '<', before)
if (after !== undefined) query.where('msg.id', '>', after).orderBy('msg.id', 'asc')
else query.orderBy('msg.id', 'desc')

const rows: MessageRow[] = await query
const hasMore = rows.length > limit
const page = rows.slice(0, limit)
if (after === undefined) page.reverse()  // always return oldest first
```

### 5. Frontend

The API adapter calls the two endpoints. It converts IDs to strings, the format the rest of the frontend uses, but keeps the message ID a number for sorting:

[frontend/src/services/api/workspace.js](../frontend/src/services/api/workspace.js)

```js
async messageHistory(id, { before = null, after = null, limit = 20 } = {}) {
  const query = new URLSearchParams({ limit: String(limit) })
  if (before !== null) query.set('before', String(before))
  if (after !== null) query.set('after', String(after))
  const result = await request(`/channels/${id}/messages?${query}`)
  return { items: result.items.map(mapMessage), hasMore: result.hasMore }
},
async sendMessage(id, body) {
  return mapMessage(await post(`/channels/${id}/messages`, { body }))
},
```

The messages store adds the sent message right away and skips duplicates by ID:

[frontend/src/features/chat/messages.store.js](../frontend/src/features/chat/messages.store.js)

```js
const merge = (state, items) => {
  state.items = Array.from(
    new Map([...items, ...state.items].map(item => [item.id, item])).values()
  ).sort((a, b) => a.id - b.id)
}
async function send(id, body) {
  const message = await workspaceService.sendMessage(id, body)
  const state = stateFor(id)
  if (!state.items.some(item => item.id === message.id)) state.items.push(message)
}
```

Other members get new messages by **polling**. Every 3 seconds (and when the window gets focus), the app reloads the channel list and asks every open channel for messages after the last one it has:

[frontend/src/features/chat/composables/useLiveUpdates.js](../frontend/src/features/chat/composables/useLiveUpdates.js)

```js
if (!isDemo) {
  // Polling stands in for the real-time transport until it exists.
  await channels.sync()
  await messages.catchUpAll()
  return
}
// …
interval = setInterval(focus, 3000)
```

Real-time delivery over WebSockets will replace this polling in the final version (UC7–UC11).

### Tests

[backend/tests/functional/messages.spec.ts](../backend/tests/functional/messages.spec.ts) covers:

- **"member sends a message: saved, mentions stored, last_message_at refreshed"**
- **"non-members, anonymous users and invalid bodies are rejected":** `401`, `403`, an empty or 4001-character body gives `422`, and an unknown channel gives `404`.
- **"history: newest page, older pages, catch-up and member-only access":** the order, `hasMore`, `before`, `after`, a non-member gets `403`, and `before` and `after` together give `422`.

[frontend/tests/api-workspace.test.js](../frontend/tests/api-workspace.test.js) covers:

- **"messages: send and history map backend payloads and pass cursors"**

---

## UC4: Invitations, revoking, kicking and bans

### Rules

| Action | Private channel | Public channel |
|---|---|---|
| `/invite nick` | Only the administrator | Any member |
| `/revoke nick` | Administrator removes the member, without a ban | Not allowed |
| `/kick nick` | Not allowed | Administrator bans immediately. A regular member casts a vote, and the **3rd distinct voter** bans the user. |
| Restore a banned user | n/a | Only the administrator, with `/invite` |

- Nobody can kick or revoke **themselves** or **the administrator**.
- An invitation adds the user immediately. The channel is **highlighted** in their list until they open it.
- A ban removes the membership and blocks rejoining.

### 1. Database

[backend/database/migrations/1794000000001_create_channel_tables.ts](../backend/database/migrations/1794000000001_create_channel_tables.ts)

```ts
this.schema.createTable('channel_bans', (table) => {
  // channel_id, user_id → ON DELETE CASCADE
  table.enum('reason', ['admin', 'votes']).notNullable()
  table.timestamp('banned_at', { useTz: true }).notNullable()
  table.primary(['channel_id', 'user_id'])
})
this.schema.createTable('kick_votes', (table) => {
  // channel_id, target_id, voter_id → ON DELETE CASCADE
  table.timestamp('created_at', { useTz: true }).notNullable()
  table.primary(['channel_id', 'target_id', 'voter_id'])   // one vote per voter
})
```

The invitation state is two columns on `channel_members`: `invited_at` and `invitation_seen`. There's no separate invitations table.

### 2. One operation for commands and UI

Slash commands and UI buttons call the same service methods:

[backend/app/controllers/channels_controller.ts](../backend/app/controllers/channels_controller.ts#L111-L119)

```ts
if (['/invite', '/revoke', '/kick'].includes(command)) {
  if (args.length !== 1) domainError(`Usage: ${command} nickname`, 422, 'E_COMMAND_SYNTAX')
  const { nickname } = await nicknameValidator.validate({ nickname: args[0] })
  if (command === '/invite') return { data: await channels.invite(input.channelId, userId, nickname) }
  if (command === '/revoke') return { data: await channels.revoke(input.channelId, userId, nickname) }
  return { data: await channels.kick(input.channelId, userId, nickname) }
}
```

### 3. Invite, including restoring a banned user

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L228-L259)

```ts
async invite(channelId: number, actorId: number, nickname: string) {
  return this.locked(channelId, async (trx, channel, events) => {
    await this.requireMember(trx, channelId, actorId)
    if (channel.type === 'private') this.requireAdmin(channel, actorId)
    const target = await this.target(trx, nickname)
    const banned = await trx.from('channel_bans')
      .where({ channel_id: channelId, user_id: target.id }).first()
    if (banned) {
      this.requireAdmin(channel, actorId)                 // only admin lifts a ban
      await trx.from('channel_bans').where({ channel_id: channelId, user_id: target.id }).delete()
      await trx.from('kick_votes').where({ channel_id: channelId, target_id: target.id }).delete()
    }
    // … if not a member yet: insert with invited_at = now, invitation_seen = false
    return { userId: target.id, invited: !existing, restored: !!banned }
  })
}
```

Opening the channel marks the invitation as seen (`POST /channels/:id/seen`), which removes the highlight.

### 4. Revoke (private channels)

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L293-L305)

```ts
async revoke(channelId: number, actorId: number, nickname: string) {
  return this.locked(channelId, async (trx, channel, events) => {
    await this.requireMember(trx, channelId, actorId)
    this.requireAdmin(channel, actorId)
    if (channel.type !== 'private') domainError('Revoke is for private channels', 422, 'E_CHANNEL_TYPE')
    const target = await this.target(trx, nickname)
    this.protectTarget(channel, actorId, target.id)
    await this.requireMember(trx, channelId, target.id)
    await this.removeMember(trx, channelId, target.id, events)
    return { removed: true }
  })
}
```

### 5. Kick votes and bans (public channels)

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L307-L346)

```ts
let votes = 0
if (actorId !== channel.admin_id) {
  await trx.table('kick_votes')
    .insert({ channel_id: channelId, target_id: target.id, voter_id: actorId, created_at: … })
    .onConflict(['channel_id', 'target_id', 'voter_id'])
    .ignore()                                            // repeated vote = no-op
  const count = await trx.from('kick_votes')
    .where({ channel_id: channelId, target_id: target.id })
    .count('* as total').first()
  votes = Number(count!.total)
}
const banned = actorId === channel.admin_id || votes >= 3
if (banned) {
  await trx.table('channel_bans').insert({
    channel_id: channelId, user_id: target.id,
    reason: actorId === channel.admin_id ? 'admin' : 'votes',
    banned_at: this.now().toJSDate(),
  })
  await this.removeMember(trx, channelId, target.id, events)
}
return { banned, votes }
```

The protection rule:

[backend/app/services/channel_service.ts](../backend/app/services/channel_service.ts#L271-L275)

```ts
private protectTarget(channel: ChannelRow, actorId: number, targetId: number) {
  if (targetId === actorId || targetId === channel.admin_id) {
    domainError('Cannot moderate yourself or the administrator', 403, 'E_PROTECTED_MEMBER')
  }
}
```

All of this runs inside `locked()` with the channel row locked, so votes cast at the same moment can't miscount.

### 6. Frontend

The UI shows the vote result returned by the API:

[frontend/src/features/chat/composables/useChatActions.js](../frontend/src/features/chat/composables/useChatActions.js)

```js
case 'kick': {
  const result = await channels.kick(channelId, parsed.args[0])
  feedback.value =
    result.outcome === 'banned'
      ? `@${result.nickName} is now banned from this channel.`
      : `Your vote to kick @${result.nickName} was counted (${result.votes}/${result.needed}).`
}
```

A user who was revoked or banned loses the channel from their list on the next refresh, within about 3 seconds, and sees an access notice. That part is shown in [uc5-uc6.md](uc5-uc6.md), UC5 step 5.

### Tests

[backend/tests/functional/backend_foundation.spec.ts](../backend/tests/functional/backend_foundation.spec.ts) covers:

- **"private channels require invitations and only administrators can invite/revoke":** the invitation highlight, marking it seen, and revoking.
- **"three distinct votes ban, duplicates do not count, only administrator restores access"**
- **"administrator kick is immediate and protected members cannot be targeted"**
- **"failed authorization does not publish membership events"**

Run them with:

```
cd backend  && node ace test
cd frontend && npm test
```
