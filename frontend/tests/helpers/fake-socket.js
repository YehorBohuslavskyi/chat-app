// Minimal stand-in for a socket.io-client socket.
export function fakeSocketFactory() {
  const sockets = []
  const factory = (url, options) => {
    const handlers = new Map()
    const socket = {
      url,
      options,
      connected: true,
      emitted: [],
      // Test-provided responses for emitWithAck: { eventName: data => reply }
      acks: {},
      timeout() {
        return {
          emitWithAck: async (event, data) => socket.acks[event]?.(data)
        }
      },
      on(event, handler) {
        handlers.set(event, handler)
        return socket
      },
      emit(...args) {
        socket.emitted.push(args)
      },
      fire(event, payload) {
        handlers.get(event)?.(payload)
      },
      removeAllListeners() {
        handlers.clear()
      },
      disconnect() {
        socket.connected = false
      }
    }
    sockets.push(socket)
    return socket
  }
  return { factory, sockets }
}
