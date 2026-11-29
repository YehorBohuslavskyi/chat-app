import { defineStore } from 'pinia'
import { ref } from 'vue'
import { workspaceService } from '../../services/index.js'
import {
  applyCatchUp,
  applyLive,
  applyNewest,
  applyOlder,
  emptyHistory
} from './utils/history.js'

const pageSize = 20

export const useMessagesStore = defineStore('messages', () => {
  const byChannel = ref({})
  let generation = 0
  const revisions = new Map()
  const stateFor = id => (byChannel.value[id] ||= emptyHistory())

  const guard = id => {
    const ticket = generation
    const revision = revisions.get(id)
    return () => ticket === generation && revision === revisions.get(id)
  }
  async function load(id) {
    const state = stateFor(id)
    if (state.loading) return
    const current = guard(id)
    state.loading = true
    state.error = ''
    try {
      const result = await workspaceService.messageHistory(id, {
        limit: pageSize
      })
      if (!current()) return
      applyNewest(state, result)
    } catch (cause) {
      if (current()) state.error = cause.message
    } finally {
      if (current()) state.loading = false
    }
  }
  async function loadOlder(id) {
    const state = stateFor(id)
    if (!state.loaded || !state.hasMore || state.loading || state.loadingOlder)
      return
    const current = guard(id)
    state.loadingOlder = true
    state.olderError = ''
    try {
      const result = await workspaceService.messageHistory(id, {
        before: state.items[0]?.id ?? null,
        limit: pageSize
      })
      if (!current()) return
      applyOlder(state, result)
    } catch (cause) {
      if (current()) state.olderError = cause.message
    } finally {
      if (current()) state.loadingOlder = false
    }
  }

  // Fetch everything after the confirmed cursor (reconnect, back online, focus).
  async function catchUp(id) {
    const state = stateFor(id)
    if (!state.loaded) return
    const current = guard(id)
    let hasMore = true
    while (hasMore) {
      const result = await workspaceService.messageHistory(id, {
        after: state.cursor ?? 0,
        limit: 50
      })
      if (!current()) return
      applyCatchUp(state, result)
      hasMore = result.hasMore
    }
  }

  async function catchUpAll() {
    const ids = Object.keys(byChannel.value).filter(
      id => byChannel.value[id].loaded
    )
    await Promise.all(ids.map(catchUp))
  }

  async function simulateIncoming(id, { delay = 0, mention = false } = {}) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay))
    await workspaceService.simulateIncoming(id, { mention })
  }
  async function send(id, body) {
    const current = guard(id)
    const message = await workspaceService.sendMessage(id, body)
    if (!current()) return
    applyLive(stateFor(id), message)
  }
  // A live message from the socket. Merged only into channels whose history is
  // loaded; an unopened channel fetches its history when it is opened.
  function receive(message) {
    const state = byChannel.value[message.channelId]
    // A history read can overlap delivery. Keep messages received while that
    // first page is in flight, then merge the response instead of losing them.
    if (state) applyLive(state, message)
  }
  function reset() {
    generation++
    revisions.clear()
    byChannel.value = {}
  }
  function forget(id) {
    revisions.set(id, (revisions.get(id) || 0) + 1)
    delete byChannel.value[id]
  }
  return {
    byChannel,
    load,
    loadOlder,
    catchUp,
    catchUpAll,
    simulateIncoming,
    send,
    receive,
    reset,
    forget
  }
})
