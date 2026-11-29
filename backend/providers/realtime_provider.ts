import type { ApplicationService } from '@adonisjs/core/types'
import env from '#start/env'

// Attaches Socket.IO to the HTTP server once it exists (ready runs after setNodeServer).
export default class RealtimeProvider {
  constructor(protected app: ApplicationService) {}

  async ready() {
    if (this.app.getEnvironment() !== 'web') return
    const server = await this.app.container.make('server')
    const nodeServer = server.getNodeServer()
    if (!nodeServer || !('listen' in nodeServer)) return
    const { default: realtime } = await import('#services/realtime')
    const origins = (env.get('CORS_ORIGIN') || '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean)
    realtime.attach(nodeServer as import('node:http').Server, { corsOrigin: origins })
  }

  async shutdown() {
    const { default: realtime } = await import('#services/realtime')
    await realtime.close()
  }
}
