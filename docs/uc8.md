# UC8: Notifications

## Rules

A **desktop notification** (the browser Notification API) is shown for a new message only when **all** of these hold:

1. The app is **not visible**: another tab is in front, or the window is minimized.
2. The user is **online**. Do not disturb and offline suppress notifications.
3. Someone **else** sent the message.
4. The preference is **"All new messages"**, or it's **"Only when someone mentions me"** and the message mentions the user.

Clicking the notification focuses the app and **opens that channel**. If more than 3 messages arrive at once, one summary notification ("5 new messages") is shown instead of a burst.

The preference is set in the profile menu under **Notifications** and saved on the account (`users.notification_mode`, UC9 migration). The browser's permission is asked once by the prompt in the corner, or later from the same dialog.

## Who decides what

| Decision | Where | Why |
|---|---|---|
| Who receives the message at all | **server** (channel rooms; offline users are in none) | security and UC9 |
| Who was really mentioned | **server** (`message.mentions`, only real channel members) | consistent with UC6 |
| Is the app visible? | **client** | only the browser knows |
| DND, all or mentions | **client**, from the saved profile | the preference is already on the user object |

## Flow

```
server: message committed ──► socket "message" to channel room
client: realtime.js ──► workspace.js inbox (only messages from others)
                    └─► useLiveUpdates: messages.receive() + notifications.check()
notifications.check(): incoming(cursor) → shouldNotify(...) → new Notification(...)
```

### 1. Inbox behind `incoming(cursor)`

The notification store pulls with `incoming(cursor)`; the demo service had the same interface. The real service keeps a short in-memory list of live messages from **other people**, numbered locally:

[frontend/src/services/api/workspace.js](../frontend/src/services/api/workspace.js)

```js
realtime?.on((kind, payload) => {
  if (kind !== 'message' || !user || String(payload.senderId) === user.id) return
  inbox.push({ seq: ++inboxSeq, message: mapMessage(payload) })
  if (inbox.length > 200) inbox = inbox.slice(-100)
})
// …
async incoming(cursor = null) {
  if (cursor === null) return { items: [], cursor: inboxSeq }   // baseline: "from now on"
  return { items: inbox.filter(entry => entry.seq > cursor).map(entry => entry.message), cursor: inboxSeq }
},
```

Logging out clears the inbox. Messages fetched by a catch-up (UC7) **don't** produce notifications. That's deliberate: after being away or offline, the user sees the messages in the app, and a burst of old notifications would be noise.

### 2. The rules

[frontend/src/features/notifications/rules.js](../frontend/src/features/notifications/rules.js)

```js
export function shouldNotify({ message, user, visible }) {
  if (!user || visible || user.status === 'offline') return false
  if (user.status === 'dnd') return false
  if (message.senderId === user.id) return false
  if ((user.notifications ?? 'all') === 'mentions') return mentions(message, user)
  return true
}

// The server stores mentions as user ids (only real channel members).
function mentions(message, user) {
  if (Array.isArray(message.mentions)) return message.mentions.includes(user.id)
  return isAddressed(message.body, user, [user])   // demo service fallback
}
```

Using the server's `mentions` list means "mentions only" behaves exactly like the UC6 highlighting. `@ada` written by someone in a channel where ada isn't a member doesn't count.

### 3. Showing it

[notifications.store.js](../frontend/src/features/notifications/notifications.store.js) is unchanged from the prototype:

- It checks the visibility with `document.hidden`, or Quasar's `AppVisibility`.
- It respects the browser permission.
- It groups bursts of more than 3.
- `onclick` focuses the window and calls `channels.select(channelId)`.

[useLiveUpdates.js](../frontend/src/features/chat/composables/useLiveUpdates.js):

```js
case 'message':
  messages.receive(payload)
  // UC8: rules decide (visibility, DND, all/mentions); click opens the channel.
  notifications.check(id => channels.select(id)).catch(() => {})
  break
```

`capabilities.notifications = true` turns on the permission prompt, the **Notifications** menu item and the settings dialog, with its "send a test notification" button.

## Trying it

1. Log in as A and B in two windows, both in one channel. In A, allow notifications.
2. Switch A's window to another tab. B sends a message. ✅ A gets a notification. Clicking it opens the channel.
3. In A, set **Only when someone mentions me**. A normal message gives no notification; `@a-nickname` does.
4. Set A to **Do not disturb**. ✅ No notification, but the message still appears in the app.
5. Set A to **Offline**. ✅ Nothing arrives at all (UC9).

On Windows, also check that browser notifications are allowed under Settings → System → Notifications, and that Focus Assist isn't on.

## Tests

[frontend/tests/notifications.test.js](../frontend/tests/notifications.test.js) covers:

- notifications only while the app is hidden and the user is online; never for DND, offline or your own messages
- "mentions only" uses the server's mention list; text that only looks like a mention doesn't count
- the text is shortened to 120 characters and names the channel, with a fallback when the name isn't known yet
- `incoming()` returns only messages from others, after the cursor

The server-side parts (offline users get nothing, mentions contain only members) are covered by the UC6 and UC9 backend tests.
