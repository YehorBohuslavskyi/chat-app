/* global self, caches */
// Caching and notification APIs:
// https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Caching
// https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/notificationclick_event
const cacheName = 'sideby-shell-__VERSION__'
const assets = /* __PRECACHE__ */ []
const assetUrls = new Set(
  assets.map(path => new URL(path, self.registration.scope).href)
)

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(cacheName).then(cache => cache.addAll([...assetUrls]))
  )
})
self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('sideby-shell-') && name !== cacheName)
          await caches.delete(name)
      }
      await self.clients.claim()
    })()
  )
})
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return
  const url = new URL(event.request.url)
  const scope = new URL(self.registration.scope)
  if (url.origin !== scope.origin) return
  // Explicitly exclude private endpoints, even for navigation requests.
  if (/\/(?:api|socket\.io)(?:\/|$)/.test(url.pathname)) return
  if (event.request.mode === 'navigate' && url.pathname === scope.pathname) {
    event.respondWith(
      fetch(event.request).catch(async () => {
        const cache = await caches.open(cacheName)
        return cache.match(new URL('index.html', scope).href)
      })
    )
  } else if (assetUrls.has(url.href)) {
    event.respondWith(
      caches
        .open(cacheName)
        .then(
          async cache =>
            (await cache.match(event.request)) || fetch(event.request)
        )
    )
  }
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(
    (async () => {
      const channelId = event.notification.data?.channelId
      const target = new URL('./', self.registration.scope)
      target.hash = channelId
        ? `/chat?channel=${encodeURIComponent(channelId)}`
        : '/chat'
      const windows = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true
      })
      const existing = windows.find(client =>
        client.url.startsWith(self.registration.scope)
      )
      if (existing) {
        await existing.navigate(target.href)
        await existing.focus()
      } else await self.clients.openWindow(target.href)
    })()
  )
})
