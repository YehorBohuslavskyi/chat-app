import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApiService } from '../src/services/api/workspace.js'
import { createRealtime } from '../src/services/api/realtime.js'
import { fakeSocketFactory } from './helpers/fake-socket.js'

const response = data => new Response(JSON.stringify({ data }), { status: 200 })
const profile = { id: 1, nickname: 'ada', firstName: 'Ada', lastName: 'L' }

test('login opens an authenticated socket; logout closes it', async () => {
  const { factory, sockets } = fakeSocketFactory()
  const realtime = createRealtime({ factory })
  const service = createApiService({
    realtime,
    fetcher: async url =>
      response(
        url.endsWith('/auth/login') ? { user: profile, token: 'tok-1' } : {}
      )
  })
  await service.login({ email: 'a@example.com', password: 'x' })
  assert.equal(sockets.length, 1)
  assert.deepEqual(sockets[0].options.auth, { token: 'tok-1' })
  await service.logout()
  assert.equal(sockets[0].connected, false)
})

test('socket events reach listeners; messages are mapped like history items', async () => {
  const { factory, sockets } = fakeSocketFactory()
  const service = createApiService({
    realtime: createRealtime({ factory }),
    fetcher: async url =>
      url.endsWith('/auth/login')
        ? response({ user: profile, token: 'tok' })
        : response([{ id: 2, name: 'general', type: 'public', adminId: 1 }])
  })
  await service.login({ email: 'a@example.com', password: 'x' })
  await service.listChannels()
  const seen = []
  const stop = service.onExternalChange((kind, payload) =>
    seen.push([kind, payload])
  )
  sockets[0].fire('message', {
    id: 9,
    channelId: 2,
    senderId: 3,
    body: 'hi',
    createdAt: '2026-11-29T10:00:00.000Z',
    sender: { id: 3, nickname: 'bob', firstName: 'Bob', lastName: 'B' },
    mentions: [1]
  })
  sockets[0].fire('channel:removed', { channelId: 2 })
  sockets[0].fire('ready')
  stop()
  sockets[0].fire('ready')

  assert.equal(seen.length, 3)
  const [kind, message] = seen[0]
  assert.equal(kind, 'message')
  assert.equal(message.channelId, '2')
  assert.equal(message.channelName, 'general')
  assert.equal(message.sender.nickName, 'bob')
  assert.deepEqual(message.mentions, ['1'])
  assert.deepEqual(seen[1], ['channel-removed', { channelId: 2 }])
  assert.equal(seen[2][0], 'ready')
})

test('presence events carry string user ids for the member list', async () => {
  const { factory, sockets } = fakeSocketFactory()
  const service = createApiService({
    realtime: createRealtime({ factory }),
    fetcher: async () => response({ user: profile, token: 'tok' })
  })
  await service.login({ email: 'a@example.com', password: 'x' })
  const seen = []
  service.onExternalChange((kind, payload) => seen.push([kind, payload]))
  sockets[0].fire('presence', { userId: 3, status: 'dnd' })
  assert.deepEqual(seen, [['presence', { userId: '3', status: 'dnd' }]])
})

test('account changes update the session used by notification rules', async () => {
  const { factory, sockets } = fakeSocketFactory()
  const service = createApiService({
    realtime: createRealtime({ factory }),
    fetcher: async () => response({ user: profile, token: 'tok' })
  })
  await service.login({ email: 'a@example.com', password: 'x' })
  sockets[0].fire('account:changed', {
    status: 'dnd',
    notificationMode: 'mentions'
  })
  assert.equal(service.sessionUser().status, 'dnd')
  assert.equal(service.sessionUser().notifications, 'mentions')
})

test('drafts: edits are sent, current drafts are requested, live drafts are mapped', async () => {
  const { factory, sockets } = fakeSocketFactory()
  const service = createApiService({
    realtime: createRealtime({ factory }),
    fetcher: async () => response({ user: profile, token: 'tok' })
  })
  await service.login({ email: 'a@example.com', password: 'x' })
  const socket = sockets[0]
  const draft = {
    channelId: 2,
    user: { id: 3, nickname: 'bob', firstName: 'Bob', lastName: 'B' },
    text: 'half',
    updatedAt: '2026-11-29T10:00:00.000Z'
  }
  socket.acks['drafts:get'] = data => (data.channelId === 2 ? [draft] : [])

  await service.setDraft('2', 'hel')
  assert.deepEqual(socket.emitted.at(-1), [
    'draft:set',
    { channelId: 2, text: 'hel' }
  ])

  const list = await service.drafts('2')
  assert.equal(list[0].user.nickName, 'bob')
  assert.equal(list[0].channelId, '2')
  assert.equal(list[0].text, 'half')

  const seen = []
  service.onExternalChange((kind, payload) => seen.push([kind, payload]))
  socket.fire('draft', { ...draft, text: '' })
  assert.equal(seen[0][0], 'draft')
  assert.equal(seen[0][1].user.id, '3')
  assert.equal(seen[0][1].text, '')

  socket.connected = false
  assert.deepEqual(await service.drafts('2'), [])
})
