import type { Server as HttpServer } from 'node:http'
import { Server, type Socket } from 'socket.io'
import { Secret } from '@adonisjs/core/helpers'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import { channelEvents, type ChannelEvent } from '#services/channel_events'
import { messageEvents, type MessageDto } from '#services/message_service'

/*
 * Real-time layer (Socket.IO on the same HTTP server and port as the API).
 *
 * Rooms:
 * - `user:<id>`: every socket of one user (several tabs or devices).
 * - `channel:<id>`: sockets allowed to receive that channel's live events.
 *
 * Joining a channel room requires a membership row in the database. Rooms are
 * the only thing that decides who receives a channel's events, so they are
 * kept in step with committed membership events (see onChannelEvent).
 */

export interface SocketUser {
  id: number
  nickname: string
  firstName: string
  lastName: string
}

export const userRoom = (id: number) => `user:${id}`
export const channelRoom = (id: number) => `channel:${id}`

export class Realtime {
  io: Server | null = null
  // Bumped on every committed membership change. Lets a connecting socket detect
  // that its membership read may be stale and read again (see joinChannels).
  private epoch = 0
  private listeners: Array<() => void> = []

  attach(httpServer: HttpServer, options: { corsOrigin?: string[] } = {}) {
    if (this.io) return this.io
    const io = new Server(httpServer, {
      // Same-origin in development (Vite proxies /socket.io). Other origins only if configured.
      cors: options.corsOrigin?.length ? { origin: options.corsOrigin } : undefined,
    })
    this.io = io

    io.use((socket, next) => {
      this.authenticate(socket).then(
        () => next(),
        () => next(new Error('E_UNAUTHORIZED'))
      )
    })
    io.on('connection', (socket) => this.onConnection(socket))

    const onChannel = (event: ChannelEvent) => this.onChannelEvent(event)
    const onMessage = (message: MessageDto) => this.publishMessage(message)
    channelEvents.on('change', onChannel)
    messageEvents.on('created', onMessage)
    this.listeners.push(
      () => channelEvents.off('change', onChannel),
      () => messageEvents.off('created', onMessage)
    )
    return io
  }

  async close() {
    for (const stop of this.listeners.splice(0)) stop()
    const io = this.io
    this.io = null
    if (io) await new Promise<void>((resolve) => io.close(() => resolve()))
  }

  // Same token as the REST API (Authorization: Bearer), sent in the handshake.
  private async authenticate(socket: Socket) {
    const raw = socket.handshake.auth?.token
    if (typeof raw !== 'string' || !raw) throw new Error('missing token')
    const token = await User.accessTokens.verify(new Secret(raw))
    if (!token) throw new Error('invalid token')
    const user = await User.find(token.tokenableId)
    if (!user) throw new Error('unknown user')
    socket.data.tokenId = String(token.identifier)
    socket.data.user = {
      id: user.id,
      nickname: user.nickname,
      firstName: user.firstName,
      lastName: user.lastName,
    } satisfies SocketUser
  }

  private async onConnection(socket: Socket) {
    const user: SocketUser = socket.data.user
    socket.join(userRoom(user.id))
    try {
      await this.joinChannels(socket, user.id)
      // Tells the client its rooms are in place: it now reconciles over HTTP,
      // and anything committed after this point arrives live.
      socket.emit('ready')
    } catch (error) {
      logger.error({ err: error }, 'Could not join channel rooms')
      socket.disconnect(true)
    }
  }

  // Joins the rooms of the user's current memberships. If a membership event
  // commits while the read is running, the read may be stale, so read again.
  async joinChannels(socket: Socket, userId: number) {
    let ids: number[]
    let seen: number
    do {
      seen = this.epoch
      const rows = await db.from('channel_members').where('user_id', userId).select('channel_id')
      ids = rows.map((row) => Number(row.channel_id))
    } while (seen !== this.epoch)
    if (socket.connected) socket.join(ids.map(channelRoom))
  }

  private onChannelEvent(event: ChannelEvent) {
    this.epoch++
    const io = this.io
    if (!io) return
    const room = channelRoom(event.channelId)
    switch (event.type) {
      case 'channel.created':
        io.in(userRoom(event.userId)).socketsJoin(room)
        io.to(userRoom(event.userId)).emit('channels:changed')
        break
      case 'member.added':
        io.in(userRoom(event.userId)).socketsJoin(room)
        io.to(userRoom(event.userId)).emit('channels:changed')
        io.to(room).emit('members:changed', { channelId: event.channelId })
        break
      case 'member.removed':
        // Leave first, so the removed user gets nothing more from this channel.
        io.in(userRoom(event.userId)).socketsLeave(room)
        io.to(userRoom(event.userId)).emit('channel:removed', { channelId: event.channelId })
        io.to(room).emit('members:changed', { channelId: event.channelId })
        break
      case 'channel.deleted':
        io.to(room).emit('channel:removed', { channelId: event.channelId })
        io.in(room).socketsLeave(room)
        break
    }
  }

  publishMessage(message: MessageDto) {
    this.io?.to(channelRoom(message.channelId)).emit('message', message)
  }

  // Logout revokes the token; sockets opened with it must not outlive it.
  async disconnectToken(tokenId: string) {
    const io = this.io
    if (!io) return
    for (const socket of await io.fetchSockets()) {
      if (socket.data.tokenId === tokenId) socket.disconnect(true)
    }
  }
}

export default new Realtime()
