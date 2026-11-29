import { defineStore } from 'pinia'
import { ref } from 'vue'
import { AppVisibility } from 'quasar'
import { workspaceService } from '../../services/index.js'
import { useAuthStore } from '../auth/auth.store.js'
import { notificationText, shouldNotify } from './rules.js'

const supported = () => typeof globalThis.Notification === 'function'

const isVisible = () =>
  typeof globalThis.document?.hidden === 'boolean'
    ? !globalThis.document.hidden
    : AppVisibility.appVisible

const burstLimit = 3

export const useNotificationsStore = defineStore('notifications', () => {
  const permission = ref(supported() ? Notification.permission : 'unsupported')
  const deliveryError = ref('')
  const testStatus = ref('')
  const deliveryStatus = ref('')
  let testTimer = null

  let cursor = null
  let generation = 0
  let initializing = null
  let checks = Promise.resolve()

  function syncPermission() {
    permission.value = supported() ? Notification.permission : 'unsupported'
  }

  async function requestPermission() {
    if (!supported()) return syncPermission()
    permission.value = await Notification.requestPermission()
  }

  function start() {
    if (initializing) return initializing
    if (cursor !== null) return Promise.resolve()
    const ticket = generation
    initializing = workspaceService
      .incoming(null)
      .then(result => {
        if (ticket === generation) cursor = result.cursor
      })
      .finally(() => {
        if (ticket === generation) initializing = null
      })
    return initializing
  }
  function stop() {
    generation++
    initializing = null
    checks = Promise.resolve()
    cursor = null
    clearTimeout(testTimer)
    testTimer = null
    testStatus.value = ''
    globalThis.navigator?.serviceWorker
      ?.getRegistration()
      .then(registration => registration?.getNotifications())
      .then(notifications =>
        notifications?.forEach(notification => notification.close())
      )
      .catch(() => {})
  }
  async function show(title, body, onClick, channelId = null) {
    const ticket = generation
    deliveryError.value = ''
    deliveryStatus.value =
      'Notification requested; waiting for the browser to confirm display.'
    try {
      // Mobile browsers require persistent service-worker notifications.
      // https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerRegistration/showNotification
      const registration =
        await globalThis.navigator?.serviceWorker?.getRegistration()
      if (
        ticket !== generation ||
        useAuthStore().user?.status !== 'online' ||
        isVisible()
      )
        return
      if (registration?.active) {
        await registration.showNotification(title, {
          body,
          icon: new URL('icons/icon-192.png', document.baseURI).href,
          data: { channelId }
        })
        deliveryStatus.value = 'The browser accepted the notification.'
        return
      }
      const notification = new Notification(title, {
        body,
        requireInteraction: true
      })
      notification.onshow = () => {
        deliveryStatus.value =
          'The browser reported that it displayed the notification. If no popup was visible, check Windows notification banners and Do not disturb.'
      }
      notification.onerror = () => {
        deliveryStatus.value = 'The browser reported a notification error.'
        deliveryError.value =
          'The browser could not display the notification. Check browser and system notification settings.'
      }
      notification.onclick = () => {
        if (ticket === generation) {
          globalThis.focus?.()
          onClick?.()
        }
        notification.close()
      }
    } catch (cause) {
      deliveryStatus.value = 'Notification creation failed.'
      deliveryError.value =
        (cause?.message ? cause.message + ' ' : '') +
        'This browser could not show a desktop notification. Check site permissions and system notification settings.'
    }
  }
  function testNotification() {
    syncPermission()
    deliveryError.value = ''
    clearTimeout(testTimer)
    if (permission.value !== 'granted') {
      testStatus.value = 'Allow browser notifications first.'
      return
    }
    testStatus.value =
      'Switch to another tab now. A test notification will be sent in 5 seconds.'
    testTimer = setTimeout(async () => {
      testTimer = null
      if (isVisible()) {
        testStatus.value =
          'Test skipped because Sideby is visible. Try again and switch tabs.'
        return
      }
      const user = useAuthStore().user
      if (!user || user.status === 'dnd' || user.status === 'offline') {
        testStatus.value = 'Choose Online status before testing notifications.'
        return
      }
      await show(
        'Sideby notification test',
        'Background notifications are working.',
        () => globalThis.focus?.()
      )
      testStatus.value = deliveryError.value
        ? 'The test could not be sent.'
        : 'Test requested. See the delivery result below.'
    }, 5000)
  }

  function check(open) {
    const ticket = generation
    const userId = useAuthStore().user?.id
    const current = () =>
      ticket === generation && userId === useAuthStore().user?.id
    const task = checks.then(async () => {
      if (!userId || !current()) return
      if (cursor === null) await start()
      if (!current()) return
      const result = await workspaceService.incoming(cursor)
      if (!current()) return
      cursor = result.cursor
      syncPermission()
      if (permission.value !== 'granted') return
      const user = useAuthStore().user
      const due = result.items.filter(message =>
        shouldNotify({ message, user, visible: isVisible() })
      )
      if (due.length > burstLimit) {
        await show(
          due.length + ' new messages',
          'Open Sideby to catch up.',
          () => open(due.at(-1).channelId),
          due.at(-1).channelId
        )
        return
      }
      for (const message of due) {
        if (!current()) return
        const { title, body } = notificationText(message)
        await show(
          title,
          body,
          () => open(message.channelId),
          message.channelId
        )
      }
    })

    checks = task.catch(() => {})
    return task
  }
  return {
    permission,
    deliveryError,
    deliveryStatus,
    testStatus,
    testNotification,
    syncPermission,
    requestPermission,
    start,
    stop,
    check
  }
})
