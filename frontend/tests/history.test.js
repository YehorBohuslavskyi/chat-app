import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyCatchUp,
  applyLive,
  applyNewest,
  applyOlder,
  emptyHistory
} from '../src/features/chat/utils/history.js'

const m = id => ({ id, body: `#${id}` })
const ids = state => state.items.map(item => item.id)

test('live messages are shown but do not move the confirmed cursor', () => {
  const state = emptyHistory()
  applyNewest(state, { items: [m(1), m(2)], hasMore: false })
  assert.equal(state.cursor, 2)
  // 4 arrives live; 3 was lost while the socket was reconnecting.
  applyLive(state, m(4))
  assert.deepEqual(ids(state), [1, 2, 4])
  assert.equal(state.cursor, 2)
  // Catch-up asks after the cursor (2), so 3 is recovered; 4 is not duplicated.
  applyCatchUp(state, { items: [m(3), m(4)], hasMore: false })
  assert.deepEqual(ids(state), [1, 2, 3, 4])
  assert.equal(state.cursor, 4)
})

test('out-of-order live delivery is sorted and duplicates collapse', () => {
  const state = emptyHistory()
  applyNewest(state, { items: [], hasMore: false })
  assert.equal(state.cursor, 0)
  applyLive(state, m(7))
  applyLive(state, m(5))
  applyLive(state, m(7))
  assert.deepEqual(ids(state), [5, 7])
})

test('older pages extend history without touching the cursor', () => {
  const state = emptyHistory()
  applyNewest(state, { items: [m(30), m(31)], hasMore: true })
  applyOlder(state, { items: [m(10), m(20)], hasMore: false })
  assert.deepEqual(ids(state), [10, 20, 30, 31])
  assert.equal(state.cursor, 31)
  assert.equal(state.hasMore, false)
})

test('an empty catch-up keeps the cursor', () => {
  const state = emptyHistory()
  applyNewest(state, { items: [m(3)], hasMore: false })
  applyCatchUp(state, { items: [], hasMore: false })
  assert.equal(state.cursor, 3)
})
