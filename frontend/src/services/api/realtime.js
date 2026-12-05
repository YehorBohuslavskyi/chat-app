import { io } from 'socket.io-client'

const forwarded = {
  ready: 'ready',
  message: 'message',
  'channels:changed': 'channels',
  'channel:removed': 'channel-removed',
  'members:changed': 'members',
  presence: 'presence',
  'account:changed': 'account',
  draft: 'draft'
}

export function createRealtime({ url, factory = io } = {}) {
  let socket = null
  const listeners = new Set()
  const emit = (kind, payload) =>
    listeners.forEach(listener => {
      try {
        listener(kind, payload)
      } catch {}
    })

  return {
    connect(token) {
      this.disconnect()
      if (!token) return
      socket = factory(url, {
        auth: { token },
        transports: ['websocket', 'polling']
      })
      for (const [event, kind] of Object.entries(forwarded))
        socket.on(event, payload => emit(kind, payload))
      socket.on('disconnect', () => emit('disconnected'))
    },
    disconnect() {
      socket?.removeAllListeners()
      socket?.disconnect()
      socket = null
    },
    get connected() {
      return !!socket?.connected
    },

    send(event, data) {
      if (socket?.connected) socket.emit(event, data)
    },

    async request(event, data, ms = 3000) {
      if (!socket?.connected) return null
      try {
        return await socket.timeout(ms).emitWithAck(event, data)
      } catch {
        return null
      }
    },
    socket: () => socket,
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}
