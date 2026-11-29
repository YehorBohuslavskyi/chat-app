import { defineBoot } from '#q-app'

export default defineBoot(() => {
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    navigator.serviceWorker
      .register(new URL('service-worker.js', document.baseURI))
      .catch(cause =>
        console.error('Sideby offline shell could not be registered', cause)
      )
  }
})
