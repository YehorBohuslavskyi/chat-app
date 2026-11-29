import { defineStore } from 'pinia'
import { ref } from 'vue'
import { workspaceService } from '../../services/index.js'
import { useAuthStore } from '../auth/auth.store.js'

export const staleAfterMs = 30000

export const useTypingStore = defineStore('typing', () => {
  const drafts = ref([])
  const channelId = ref(null)
  let loading = false
  let again = false
  let revision = 0

  async function refresh() {
    const id = channelId.value
    const ticket = revision
    if (!id) return
    if (loading) {
      again = true
      return
    }
    loading = true
    try {
      const result = await workspaceService.drafts(id)
      if (channelId.value === id && ticket === revision) drafts.value = result
      else if (channelId.value === id) again = true
    } catch {
      if (channelId.value === id && ticket === revision) drafts.value = []
    } finally {
      loading = false
      if (again) {
        again = false
        refresh()
      }
    }
  }
  function watchChannel(id) {
    revision++
    channelId.value = id
    drafts.value = []
    refresh()
  }

  function unwatchChannel(id) {
    if (channelId.value === id) watchChannel(null)
  }
  function clearRemote() {
    revision++
    drafts.value = []
  }
  // UC11 (live): one draft changed. Empty text means the person stopped typing.
  function applyRemote(draft) {
    if (draft.channelId !== channelId.value) return
    revision++
    const others = drafts.value.filter(item => item.user.id !== draft.user.id)
    drafts.value = draft.text ? [...others, draft] : others
  }

  const published = new Map()
  function publish(id, text) {
    const offline = useAuthStore().user?.status === 'offline'
    if (offline || text.trimStart().startsWith('/') || !text.trim()) text = ''
    if ((published.get(id) || '') === text) return
    published.set(id, text)
    workspaceService.setDraft(id, text).catch(() => {})
  }
  function clearOwn(id) {
    publish(id, '')
  }

  function withdrawAll() {
    for (const [id, text] of published) if (text) clearOwn(id)
  }
  function reset() {
    revision++
    published.clear()
    channelId.value = null
    drafts.value = []
  }
  function forgetPublished() {
    published.clear()
  }
  return {
    drafts,
    channelId,
    refresh,
    watchChannel,
    unwatchChannel,
    clearRemote,
    forgetPublished,
    applyRemote,
    publish,
    clearOwn,
    withdrawAll,
    reset,
    simulateTyping: id => workspaceService.simulateTyping(id)
  }
})
