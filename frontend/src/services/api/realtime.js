import { io } from 'socket.io-client'

// Server → client events and the kind passed to onExternalChange listeners.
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

/*
 * One authenticated Socket.IO connection per signed-in session.
 * Socket.IO reconnects by itself; every (re)connection ends with the server's
 * `ready` event, after which the client reconciles state over HTTP.
 */
export function createRealtime({ url, factory = io } = {}) {
  let socket = null
  const listeners = new Set()
  const emit = (kind, payload) =>
    listeners.forEach(listener => {
      try {
        listener(kind, payload)
      } catch {
        /* One failing listener must not stop the others. */
      }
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
    // Fire-and-forget (e.g. a draft edit). Dropped while disconnected.
    send(event, data) {
      if (socket?.connected) socket.emit(event, data)
    },
    // Request/response with a timeout (e.g. current drafts of a channel).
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
