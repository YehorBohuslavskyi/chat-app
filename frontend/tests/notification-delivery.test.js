import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { workspaceService } from '../src/services/index.js'
import { useAuthStore } from '../src/features/auth/auth.store.js'
import { useNotificationsStore } from '../src/features/notifications/notifications.store.js'

test('a background burst keeps a sender and preview for every message', async t => {
  setActivePinia(createPinia())
  useAuthStore().user = { id: '1', status: 'online', notifications: 'all' }
  const original = Object.fromEntries(
    ['Notification', 'document', 'navigator'].map(key => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key)
    ])
  )
  t.after(() => {
    for (const [key, descriptor] of Object.entries(original)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const delivered = []
  const registration = {
    active: {},
    showNotification: async (title, options) => {
      delivered.push({ title, body: options.body })
    }
  }
  Object.defineProperties(globalThis, {
    Notification: {
      configurable: true,
      value: Object.assign(function () {}, { permission: 'granted' })
    },
    document: {
      configurable: true,
      value: { hidden: true, baseURI: 'http://localhost:9000/' }
    },
    navigator: {
      configurable: true,
      value: {
        serviceWorker: { getRegistration: async () => registration }
      }
    }
  })
  const items = Array.from({ length: 4 }, (_, index) => ({
    id: index + 1,
    channelId: '2',
    channelName: 'general',
    senderId: '3',
    sender: { firstName: 'Martin', lastName: 'Kovac' },
    body: `Message ${index + 1}`
  }))
  t.mock.method(workspaceService, 'incoming', async cursor =>
    cursor === null ? { cursor: 0, items: [] } : { cursor: 4, items }
  )
  const notifications = useNotificationsStore()
  await notifications.start()
  await notifications.check(() => {})
  assert.deepEqual(
    delivered,
    items.map(message => ({
      title: 'Martin Kovac in #general',
      body: message.body
    }))
  )
})
