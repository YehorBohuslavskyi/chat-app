import { io as connect, type Socket } from 'socket.io-client'
import app from '@adonisjs/core/services/app'
import env from '#start/env'
import User from '#models/user'
import realtime from '#services/realtime'

let sequence = 0

export async function makeUser(prefix = 'live') {
  const number = `${Date.now().toString(36)}${++sequence}`
  return User.create({
    firstName: 'Live',
    lastName: `Tester${sequence}`,
    fullName: `Live Tester${sequence}`,
    nickname: `${prefix}-${number}`,
    email: `${prefix}-${number}@example.com`,
    password: 'test-password',
  })
}

export async function attachRealtime() {
  const server = await app.container.make('server')
  realtime.attach(server.getNodeServer() as import('node:http').Server)
}

export const url = () => `http://${env.get('HOST')}:${env.get('PORT')}`

export async function tokenFor(user: User) {
  const token = await User.accessTokens.create(user)
  return token.value!.release()
}

const open: Socket[] = []

// Connects with a real access token and waits until the server has joined its rooms.
export async function connectAs(user: User, token?: string) {
  const socket = connect(url(), {
    auth: { token: token ?? (await tokenFor(user)) },
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
  })
  open.push(socket)
  await next(socket, 'ready', 3000)
  return socket
}

export function closeAll() {
  for (const socket of open.splice(0)) socket.disconnect()
}

// Resolves with the next payload of `event`, or rejects after `ms`.
export function next<T = any>(socket: Socket, event: string, ms = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler)
      reject(new Error(`Timed out waiting for "${event}"`))
    }, ms)
    const handler = (payload: T) => {
      clearTimeout(timer)
      resolve(payload)
    }
    socket.once(event, handler)
  })
}

// Resolves true if `event` does NOT arrive within `ms`.
export function silent(socket: Socket, event: string, ms = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const handler = () => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      socket.off(event, handler)
      resolve(true)
    }, ms)
    socket.once(event, handler)
  })
}
