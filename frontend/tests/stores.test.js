import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { workspaceService } from '../src/services/index.js'
import { useAuthStore } from '../src/features/auth/auth.store.js'
import { useMessagesStore } from '../src/features/chat/messages.store.js'
import { useTypingStore } from '../src/features/chat/typing.store.js'

function deferred() {
  let resolve
  const promise = new Promise(done => {
    resolve = done
  })
  return { promise, resolve }
}

test('a live message arriving during initial history loading is retained', async t => {
  setActivePinia(createPinia())
  const pending = deferred()
  t.mock.method(workspaceService, 'messageHistory', () => pending.promise)
  const messages = useMessagesStore()
  const loading = messages.load('2')
  messages.receive({ id: 12, channelId: '2', body: 'arrived during read' })
  pending.resolve({ items: [{ id: 11, channelId: '2' }], hasMore: false })
  await loading
  assert.deepEqual(
    messages.byChannel['2'].items.map(item => item.id),
    [11, 12]
  )
  assert.equal(messages.byChannel['2'].cursor, 11)
})

test('removal invalidates a pending history response', async t => {
  setActivePinia(createPinia())
  const pending = deferred()
  t.mock.method(workspaceService, 'messageHistory', () => pending.promise)
  const messages = useMessagesStore()
  const loading = messages.load('2')
  messages.forget('2')
  pending.resolve({ items: [{ id: 11, channelId: '2' }], hasMore: false })
  await loading
  assert.equal(messages.byChannel['2'], undefined)
})

test('rapid draft edits, deletion and commands publish in order', t => {
  setActivePinia(createPinia())
  useAuthStore().user = { id: '1', status: 'online' }
  const published = []
  t.mock.method(workspaceService, 'setDraft', async (id, text) => {
    published.push([id, text])
  })
  const typing = useTypingStore()
  for (const text of ['h', 'he', 'hello', '', '/list'])
    typing.publish('2', text)
  assert.deepEqual(published, [
    ['2', 'h'],
    ['2', 'he'],
    ['2', 'hello'],
    ['2', '']
  ])
})

test('a late snapshot cannot resurrect a cleared draft', async t => {
  setActivePinia(createPinia())
  const pending = deferred()
  let calls = 0
  t.mock.method(workspaceService, 'drafts', () =>
    ++calls === 1 ? pending.promise : Promise.resolve([])
  )
  const typing = useTypingStore()
  typing.watchChannel('2')
  const draft = { channelId: '2', user: { id: '3' }, text: 'old' }
  typing.applyRemote({ ...draft, text: '' })
  pending.resolve([draft])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(typing.drafts, [])
})
