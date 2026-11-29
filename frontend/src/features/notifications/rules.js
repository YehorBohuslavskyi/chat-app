import { isAddressed } from '../chat/utils/mentions.js'

// UC8: a desktop notification is shown only when ALL of these hold:
// - the app is not visible (another tab, minimized, …)
// - the user is online (not offline, not do-not-disturb)
// - someone else sent it
// - mode "all", or mode "mentions" and the message mentions the user
export function shouldNotify({ message, user, visible }) {
  if (!user || visible || user.status === 'offline') return false
  if (user.status === 'dnd') return false
  if (message.senderId === user.id) return false

  if ((user.notifications ?? 'all') === 'mentions')
    return mentions(message, user)
  return true
}

// The server stores mentions as user ids (only real channel members). The demo
// service has no such list, so it falls back to parsing the body.
function mentions(message, user) {
  if (Array.isArray(message.mentions)) return message.mentions.includes(user.id)
  return isAddressed(message.body, user, [user])
}

export function notificationText(message, max = 120) {
  const { firstName, lastName } = message.sender
  const text = message.body.replace(/\s+/g, ' ').trim()
  return {
    title: message.channelName
      ? `${firstName} ${lastName} in #${message.channelName}`
      : `${firstName} ${lastName}`,
    body: text.length > max ? `${text.slice(0, max - 1)}…` : text
  }
}
