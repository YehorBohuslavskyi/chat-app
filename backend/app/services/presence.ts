import type { UserStatus } from '#models/user'

/*
 * UC10: who is connected right now (in-process).
 *
 * The status a user chose (users.status) is shown only while they have at least
 * one open socket. With no connection they appear offline, whatever they chose.
 * Kept free of other imports so ChannelService and Realtime can both use it.
 */
const connections = new Map<number, number>()

export const presence = {
  // Returns true if this was the user's first open connection.
  connect(userId: number) {
    const count = (connections.get(userId) ?? 0) + 1
    connections.set(userId, count)
    return count === 1
  },
  // Returns true if this was the user's last open connection.
  disconnect(userId: number) {
    const count = (connections.get(userId) ?? 1) - 1
    if (count > 0) connections.set(userId, count)
    else connections.delete(userId)
    return count <= 0
  },
  isConnected(userId: number) {
    return connections.has(userId)
  },
  effective(userId: number, chosen: UserStatus): UserStatus {
    return connections.has(userId) ? chosen : 'offline'
  },
}
