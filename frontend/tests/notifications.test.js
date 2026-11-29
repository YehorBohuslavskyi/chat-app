import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  notificationText,
  shouldNotify
} from '../src/features/notifications/rules.js'
import { createApiService } from '../src/services/api/workspace.js'
import { createRealtime } from '../src/services/api/realtime.js'
import { fakeSocketFactory } from './helpers/fake-socket.js'

const me = { id: '1', nickName: 'ada', status: 'online', notifications: 'all' }
const from = (extra = {}) => ({
  id: 5,
  channelId: '2',
  channelName: 'general',
  senderId: '3',
  body: 'hello',
  sender: { firstName: 'Bob', lastName: 'B' },
  mentions: [],
  ...extra
})

test('notifies only while the app is hidden and the user is online', () => {
  assert.equal(
    shouldNotify({ message: from(), user: me, visible: false }),
    true
  )
  assert.equal(
    shouldNotify({ message: from(), user: me, visible: true }),
    false
  )
  for (const status of ['dnd', 'offline'])
    assert.equal(
      shouldNotify({
        message: from(),
        user: { ...me, status },
        visible: false
      }),
      false
    )
  assert.equal(
    shouldNotify({
      message: from({ senderId: '1' }),
      user: me,
      visible: false
    }),
    false
  )
})

test('"mentions only" uses the server mention list', () => {
  const user = { ...me, notifications: 'mentions' }
  assert.equal(shouldNotify({ message: from(), user, visible: false }), false)
  assert.equal(
    shouldNotify({ message: from({ mentions: ['1'] }), user, visible: false }),
    true
  )
  // Text alone does not count when the server says it was not a real mention.
  assert.equal(
    shouldNotify({
      message: from({ body: '@ada hi', mentions: [] }),
      user,
      visible: false
    }),
    false
  )
})

test('notification text shortens long bodies and names the channel', () => {
  const { title, body } = notificationText(from({ body: 'x'.repeat(200) }))
  assert.equal(title, 'Bob B in #general')
  assert.equal(body.length, 120)
  assert.equal(
    notificationText(from({ channelName: undefined })).title,
    'Bob B'
  )
})

test('incoming() returns live messages from others after the cursor', async () => {
  const { factory, sockets } = fakeSocketFactory()
  const service = createApiService({
    realtime: createRealtime({ factory }),
    fetcher: async () =>
      new Response(
        JSON.stringify({
          data: {
            user: { id: 1, nickname: 'ada', firstName: 'Ada', lastName: 'L' },
            token: 't'
          }
        })
      )
  })
  await service.login({ email: 'a@example.com', password: 'x' })
  const start = await service.incoming(null)
  assert.deepEqual(start.items, [])
  const wire = (id, senderId) => ({
    id,
    channelId: 2,
    senderId,
    body: 'b',
    createdAt: '2026-11-29T10:00:00.000Z',
    sender: { id: senderId, nickname: 'x', firstName: 'X', lastName: 'Y' },
    mentions: []
  })
  sockets[0].fire('message', wire(10, 3))
  sockets[0].fire('message', wire(11, 1)) // own message: never notified
  const first = await service.incoming(start.cursor)
  assert.deepEqual(
    first.items.map(item => item.id),
    [10]
  )
  sockets[0].fire('message', wire(12, 3))
  const second = await service.incoming(first.cursor)
  assert.deepEqual(
    second.items.map(item => item.id),
    [12]
  )
})
