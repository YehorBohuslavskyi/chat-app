import type { UserStatus } from '#models/user'

const connections = new Map<number, number>()

export const presence = {
  connect(userId: number) {
    const count = (connections.get(userId) ?? 0) + 1
    connections.set(userId, count)
    return count === 1
  },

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
