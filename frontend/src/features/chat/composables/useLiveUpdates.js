import { onMounted, onUnmounted, ref, watch } from 'vue'
import { isDemo, workspaceService } from '../../../services/index.js'
import { useAuthStore } from '../../auth/auth.store.js'
import { useChannelsStore } from '../../channels/channels.store.js'
import { useMessagesStore } from '../messages.store.js'
import { useNotificationsStore } from '../../notifications/notifications.store.js'
import { useTypingStore } from '../typing.store.js'

export function useLiveUpdates() {
  const auth = useAuthStore()
  const channels = useChannelsStore()
  const messages = useMessagesStore()
  const notifications = useNotificationsStore()
  const typing = useTypingStore()

  const pending = ref(0)
  let syncing = false
  let again = false
  let stopped = false

  async function sync() {
    if (!auth.user || stopped) return
    if (syncing) {
      again = true
      return
    }
    syncing = true
    try {
      if (!isDemo) {
        if (auth.user.status === 'offline') return
        await channels.sync()
        await messages.catchUpAll()
        return
      }
      const results = await Promise.allSettled([
        notifications.check(id => channels.select(id)),
        (async () => {
          await channels.sync()
          await messages.catchUpAll()
          await typing.refresh()
        })()
      ])
      const failure = results.find(result => result.status === 'rejected')
      if (failure) throw failure.reason
    } catch (cause) {
      if (!stopped && auth.user) channels.error = cause.message
    } finally {
      syncing = false
      if (again) {
        again = false
        sync()
      }
    }
  }

  function receiveDemo(kind = 'data') {
    if (!auth.user) return

    if (auth.user.status === 'offline') {
      if (kind === 'data') pending.value++
      return
    }

    if (kind === 'drafts') typing.refresh()
    else sync()
  }

  function receiveLive(kind, payload) {
    if (!auth.user) return
    switch (kind) {
      case 'ready':
        sync()
        typing.refresh()
        break
      case 'disconnected':
        typing.clearRemote()
        typing.forgetPublished()
        break
      case 'account':
        auth.syncAccount()
        break
      case 'draft':
        if (auth.user.status !== 'offline') typing.applyRemote(payload)
        break
      case 'message':
        if (auth.user.status === 'offline') break
        messages.receive(payload)

        notifications.check(id => channels.select(id)).catch(() => {})
        break
      case 'channels':
        if (auth.user.status === 'offline') break
        sync()
        break
      case 'channel-removed':
        channels.remove(String(payload.channelId))
        typing.clearRemote()
        if (auth.user.status === 'offline') break
        channels.sync().catch(cause => {
          channels.error = cause.message
        })
        break
      case 'members':
        channels.refreshMembers(String(payload?.channelId))
        break
      case 'presence':
        channels.applyPresence(payload.userId, payload.status)
        break
    }
  }

  watch(
    () => auth.user?.status,
    (status, previous) => {
      if (previous === 'offline' && status !== 'offline') {
        pending.value = 0
        sync()
      }
      if (status === 'offline') {
        typing.clearRemote()
        typing.withdrawAll()
      }
    }
  )
  let stop
  const focus = () => {
    if (!document.hidden) sync()
  }
  onMounted(() => {
    if (!isDemo) {
      auth.syncAccount()
      stop = workspaceService.onExternalChange(receiveLive)
      notifications.start().catch(() => {})

      sync()

      globalThis.addEventListener('focus', focus)
      document.addEventListener('visibilitychange', focus)
      return
    }
    stop = workspaceService.onExternalChange(receiveDemo)
    notifications.start().catch(() => {})
  })
  onUnmounted(() => {
    stopped = true
    globalThis.removeEventListener('focus', focus)
    document.removeEventListener('visibilitychange', focus)
    stop?.()
    notifications.stop()
  })
  return { pending }
}
