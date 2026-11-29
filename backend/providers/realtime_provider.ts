import type { ApplicationService } from '@adonisjs/core/types'
import env from '#start/env'
import logger from '@adonisjs/core/services/logger'
import ChannelService from '#services/channel_service'

// Attaches Socket.IO to the HTTP server once it exists (ready runs after setNodeServer).
export default class RealtimeProvider {
  constructor(protected app: ApplicationService) {}
  private expiryTimer: ReturnType<typeof setInterval> | null = null
  private expiryRun: Promise<void> | null = null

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
    // Run expiry in the serving process so committed deletions also remove
    // rooms and notify connected clients. The CLI command remains available.
    const channels = new ChannelService()
    const expire = () => {
      this.expiryRun ??= channels
        .expireInactive()
        .then(() => {})
        .catch((error) => logger.error({ err: error }, 'Channel expiry failed'))
        .finally(() => {
          this.expiryRun = null
        })
    }
    expire()
    this.expiryTimer = setInterval(expire, 60 * 60 * 1000)
    this.expiryTimer.unref()
  }

  async shutdown() {
    if (this.expiryTimer) clearInterval(this.expiryTimer)
    this.expiryTimer = null
    await this.expiryRun
    const { default: realtime } = await import('#services/realtime')
    await realtime.close()
  }
}
