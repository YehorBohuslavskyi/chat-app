import { isAddressed } from '../chat/utils/mentions.js'

export function shouldNotify({ message, user, visible }) {
  if (!user || visible || user.status === 'offline') return false
  if (user.status === 'dnd') return false
  if (message.senderId === user.id) return false

  if ((user.notifications ?? 'all') === 'mentions')
    return mentions(message, user)
  return true
}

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
