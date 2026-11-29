import type { Server as HttpServer } from 'node:http'
import { Server, type Socket } from 'socket.io'
import type { UserStatus } from '#models/user'
import { Secret } from '@adonisjs/core/helpers'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import { channelEvents, type ChannelEvent } from '#services/channel_events'
import { messageEvents, type MessageDto } from '#services/message_service'
import { presence } from '#services/presence'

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

// UC11: an unsent draft. Kept in memory only; never stored in the database.
export interface DraftPayload {
  channelId: number
  user: SocketUser
  text: string // '' = no longer typing (sent, deleted, left, went offline)
  updatedAt: string
}

const maxDraftLength = 4000

export const userRoom = (id: number) => `user:${id}`
export const channelRoom = (id: number) => `channel:${id}`

export class Realtime {
  io: Server | null = null
  // Bumped on every committed membership change. Lets a connecting socket detect
  // that its membership read may be stale and read again (see joinChannels).
  private epoch = 0
  private listeners: Array<() => void> = []
  // channelId → userId → current draft
  private drafts = new Map<number, Map<number, DraftPayload>>()
  private draftOwners = new Map<string, string>()
  private draftTimer: ReturnType<typeof setInterval> | null = null

  attach(httpServer: HttpServer, options: { corsOrigin?: string[] } = {}) {
    if (this.io) return this.io
    const io = new Server(httpServer, {
      // Same-origin in development (Vite proxies /socket.io). Other origins only if configured.
      cors: options.corsOrigin?.length ? { origin: options.corsOrigin } : undefined,
    })
    this.io = io
    this.draftTimer = setInterval(() => this.expireDrafts(), 5000)
    this.draftTimer.unref()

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
    if (this.draftTimer) clearInterval(this.draftTimer)
    this.draftTimer = null
    this.drafts.clear()
    this.draftOwners.clear()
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
    const first = presence.connect(user.id)
    socket.on('disconnect', () => {
      this.clearSocketDrafts(socket.id)
      // UC10: the last closed connection makes the user appear offline.
      if (presence.disconnect(user.id)) {
        this.clearUserDrafts(user.id) // UC11: nobody types without a connection
        this.publishPresence(user.id).catch(() => {})
      }
    })
    socket.on('draft:set', (input: unknown) => this.setDraft(socket, input))
    socket.on('drafts:get', (input: unknown, ack: unknown) => {
      if (typeof ack === 'function') ack(this.listDrafts(socket, input))
    })
    try {
      await this.joinChannels(socket, user.id)
      // Tells the client its rooms are in place: it now reconciles over HTTP,
      // and anything committed after this point arrives live.
      await this.publishAccount(user.id, socket)
      socket.emit('ready')
      if (first) await this.publishPresence(user.id)
    } catch (error) {
      logger.error({ err: error }, 'Could not join channel rooms')
      socket.disconnect(true)
    }
  }

  // UC10: tell everyone who shares a channel with the user what others see now.
  async publishPresence(userId: number) {
    const io = this.io
    if (!io) return
    let seen: number
    let user: { status: UserStatus } | undefined
    let rows: { channel_id: number }[]
    do {
      seen = this.epoch
      user = await db.from('users').where('id', userId).select('status').first()
      rows = await db.from('channel_members').where('user_id', userId).select('channel_id')
    } while (seen !== this.epoch)
    if (!user) return
    const payload = { userId, status: presence.effective(userId, user.status) }
    const rooms = rows.map((row) => channelRoom(Number(row.channel_id)))
    io.to([...rooms, userRoom(userId)]).emit('presence', payload)
  }

  // Joins the rooms of the user's current memberships, unless the user is
  // offline (UC9: offline receives nothing live). If a membership or status
  // change commits while the read is running, the read may be stale: read again.
  async joinChannels(socket: Socket, userId: number) {
    let ids: number[]
    let seen: number
    let receiving: boolean
    do {
      seen = this.epoch
      const user = await db.from('users').where('id', userId).select('status').first()
      receiving = !!user && user.status !== 'offline'
      const rows = receiving
        ? await db.from('channel_members').where('user_id', userId).select('channel_id')
        : []
      ids = rows.map((row) => Number(row.channel_id))
    } while (seen !== this.epoch)
    if (!socket.connected) return
    this.leaveChannels(socket)
    socket.data.receiving = receiving
    socket.join(ids.map(channelRoom))
  }

  private leaveChannels(socket: Socket) {
    for (const room of [...socket.rooms]) if (room.startsWith('channel:')) socket.leave(room)
  }

  // UC9: called after the new status is saved.
  async statusChanged(userId: number, previous: UserStatus, status: UserStatus) {
    this.epoch++
    const io = this.io
    if (!io) return
    const sockets = [...io.sockets.sockets.values()].filter((socket) =>
      socket.rooms.has(userRoom(userId))
    )
    // Read committed state instead of trusting a possibly stale HTTP request's
    // previous status. Repeated/concurrent status requests must reconcile too.
    for (const socket of sockets) await this.joinChannels(socket, userId)
    if (sockets.some((socket) => !socket.data.receiving)) this.clearUserDrafts(userId)
    await this.publishAccount(userId)
    if (previous !== status) io.to(userRoom(userId)).emit('ready')
    await this.publishPresence(userId)
  }

  async publishAccount(userId: number, connectingSocket?: Socket) {
    this.epoch++
    let seen: number
    let user: { status: UserStatus; notification_mode: string } | undefined
    do {
      seen = this.epoch
      user = await db
        .from('users')
        .where('id', userId)
        .select('status', 'notification_mode')
        .first()
    } while (seen !== this.epoch)
    if (user)
      // A connection snapshot belongs only to the connecting tab. Broadcasting
      // it can overwrite a concurrent settings change in an existing tab.
      (connectingSocket ?? this.io?.to(userRoom(userId)))?.emit('account:changed', {
        status: user.status,
        notificationMode: user.notification_mode,
      })
  }

  private joinReceivingUser(userId: number, room: string) {
    // Membership changes are synchronous with room updates. Do not re-subscribe
    // an offline account when it creates, joins, or is invited to a channel.
    for (const socket of this.io?.sockets.sockets.values() ?? []) {
      if (socket.rooms.has(userRoom(userId)) && socket.data.receiving) socket.join(room)
    }
  }

  private onChannelEvent(event: ChannelEvent) {
    this.epoch++
    const io = this.io
    if (!io) return
    const room = channelRoom(event.channelId)
    switch (event.type) {
      case 'channel.created':
        this.joinReceivingUser(event.userId, room)
        io.to(userRoom(event.userId)).emit('channels:changed')
        break
      case 'member.added':
        this.joinReceivingUser(event.userId, room)
        io.to(userRoom(event.userId)).emit('channels:changed')
        io.to(room).emit('members:changed', { channelId: event.channelId })
        break
      case 'member.removed':
        // Leave first, so the removed user gets nothing more from this channel.
        io.in(userRoom(event.userId)).socketsLeave(room)
        this.clearDraft(event.channelId, event.userId)
        io.to(userRoom(event.userId)).emit('channel:removed', { channelId: event.channelId })
        io.to(room).emit('members:changed', { channelId: event.channelId })
        break
      case 'channel.deleted':
        io.to(room).emit('channel:removed', { channelId: event.channelId })
        io.in(room).socketsLeave(room)
        for (const userId of this.drafts.get(event.channelId)?.keys() ?? [])
          this.draftOwners.delete(`${event.channelId}:${userId}`)
        this.drafts.delete(event.channelId)
        break
    }
  }

  publishMessage(message: MessageDto) {
    this.io?.to(channelRoom(message.channelId)).emit('message', message)
    // UC11: the draft became a message.
    this.clearDraft(message.channelId, message.senderId)
  }

  /*
   * UC11: typing and live drafts.
   * Authorization is room membership: a socket is in `channel:<id>` only if the
   * user is a current member and not offline. Drafts go to the room, except to
   * the author's own sockets.
   */
  private setDraft(socket: Socket, input: unknown) {
    const { channelId, text } = (input ?? {}) as { channelId?: unknown; text?: unknown }
    if (!Number.isSafeInteger(channelId) || typeof text !== 'string') return
    const id = channelId as number
    if (!socket.rooms.has(channelRoom(id))) return
    const user: SocketUser = socket.data.user
    const value = text.slice(0, maxDraftLength)
    if (!value.trim()) return this.clearDraft(id, user.id)

    const draft: DraftPayload = {
      channelId: id,
      user,
      text: value,
      updatedAt: new Date().toISOString(),
    }
    let channel = this.drafts.get(id)
    if (!channel) this.drafts.set(id, (channel = new Map()))
    channel.set(user.id, draft)
    this.draftOwners.set(`${id}:${user.id}`, socket.id)
    this.io?.to(channelRoom(id)).except(userRoom(user.id)).emit('draft', draft)
  }

  // Current drafts of a channel for a socket that just opened it.
  private listDrafts(socket: Socket, input: unknown): DraftPayload[] {
    this.expireDrafts()
    const channelId = (input as { channelId?: unknown } | undefined)?.channelId
    if (!Number.isSafeInteger(channelId)) return []
    const id = channelId as number
    if (!socket.rooms.has(channelRoom(id))) return []
    const own = (socket.data.user as SocketUser).id
    return [...(this.drafts.get(id)?.values() ?? [])].filter((draft) => draft.user.id !== own)
  }

  private clearDraft(channelId: number, userId: number) {
    const channel = this.drafts.get(channelId)
    const draft = channel?.get(userId)
    if (!channel || !draft) return
    channel.delete(userId)
    this.draftOwners.delete(`${channelId}:${userId}`)
    if (!channel.size) this.drafts.delete(channelId)
    this.io
      ?.to(channelRoom(channelId))
      .except(userRoom(userId))
      .emit('draft', { ...draft, text: '', updatedAt: new Date().toISOString() })
  }

  private clearUserDrafts(userId: number) {
    for (const channelId of [...this.drafts.keys()]) this.clearDraft(channelId, userId)
  }

  private clearSocketDrafts(socketId: string) {
    for (const [channelId, drafts] of this.drafts) {
      for (const userId of drafts.keys()) {
        if (this.draftOwners.get(`${channelId}:${userId}`) === socketId)
          this.clearDraft(channelId, userId)
      }
    }
  }

  private expireDrafts() {
    const cutoff = Date.now() - 30000
    for (const [channelId, drafts] of this.drafts) {
      for (const draft of drafts.values()) {
        if (Date.parse(draft.updatedAt) < cutoff) this.clearDraft(channelId, draft.user.id)
      }
    }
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
