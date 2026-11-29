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

  // Full reconciliation with the server: channel list, open channel's members,
  // and every loaded channel's messages since the last confirmed one.
  async function sync() {
    if (!auth.user) return
    if (syncing) {
      again = true
      return
    }
    syncing = true
    try {
      if (!isDemo) {
        // UC9: offline receives nothing; reconciliation waits for going online.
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
      channels.error = cause.message
    } finally {
      syncing = false
      if (again) {
        again = false
        sync()
      }
    }
  }

  // Demo mode: the mock service only says "something changed".
  function receiveDemo(kind = 'data') {
    if (!auth.user) return

    if (auth.user.status === 'offline') {
      if (kind === 'data') pending.value++
      return
    }

    if (kind === 'drafts') typing.refresh()
    else sync()
  }

  // API mode: socket events carry what changed.
  function receiveLive(kind, payload) {
    if (!auth.user) return
    switch (kind) {
      case 'ready':
        // (Re)connected and subscribed: fetch anything missed while away.
        sync()
        typing.refresh()
        break
      case 'disconnected':
        // Drafts we hold may be stale; the server clears ours for others.
        typing.clearRemote()
        break
      case 'draft':
        if (auth.user.status !== 'offline') typing.applyRemote(payload)
        break
      case 'message':
        messages.receive(payload)
        // UC8: rules decide (visibility, DND, all/mentions); click opens the channel.
        notifications.check(id => channels.select(id)).catch(() => {})
        break
      case 'channels':
      case 'channel-removed':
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
      stop = workspaceService.onExternalChange(receiveLive)
      notifications.start().catch(() => {})
      // Coming back to the tab reconciles too, in case the socket missed something.
      globalThis.addEventListener('focus', focus)
      document.addEventListener('visibilitychange', focus)
      return
    }
    stop = workspaceService.onExternalChange(receiveDemo)
    notifications.start().catch(() => {})
  })
  onUnmounted(() => {
    globalThis.removeEventListener('focus', focus)
    document.removeEventListener('visibilitychange', focus)
    stop?.()
    notifications.stop()
  })
  return { pending }
}
