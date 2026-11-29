import { defineConfig } from '#q-app'

// Permit only the configured API/socket origins in the browser's CSP.
// https://quasar.dev/quasar-cli-vite/quasar-config-file/#htmlvariables
const connectSources = [
  ...new Set(
    [process.env.SIDEBY_API_BASE_URL, process.env.SIDEBY_SOCKET_URL].flatMap(
      value => {
        if (!value || value.startsWith('/')) return []
        const url = new URL(value)
        if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol))
          throw new Error(
            'Sideby API and socket URLs must use HTTP(S) or WS(S).'
          )
        return [url.origin, url.origin.replace(/^http/, 'ws')]
      }
    )
  )
].join(' ')

export default defineConfig(() => ({
  htmlVariables: { connectSources },
  boot: ['pinia', 'pwa'],
  css: ['app.scss'],
  extras: ['roboto-font', 'material-icons'],
  build: {
    vueRouterMode: 'hash',
    defineEnv: {
      API_BASE_URL: process.env.SIDEBY_API_BASE_URL || '/api/v1',
      SOCKET_URL: process.env.SIDEBY_SOCKET_URL || '',
      WORKSPACE_MODE: process.env.SIDEBY_WORKSPACE_MODE || 'api'
    }
  },
  devServer: {
    open: false,
    proxy: {
      '/api': { target: 'http://localhost:3333', changeOrigin: true },
      '/socket.io': {
        target: 'http://localhost:3333',
        ws: true,
        changeOrigin: true
      }
    }
  },
  framework: {
    plugins: ['AppVisibility']
  },
  animations: [],
  ssr: {
    prodPort: 3000,
    middlewares: ['render']
  },
  pwa: {
    workboxMode: 'GenerateSW'
  },
  capacitor: {
    hideSplashscreen: true
  },
  electron: {
    preloadScripts: ['electron-preload'],
    inspectPort: 5858,
    bundler: 'packager',
    builder: {
      appId: 'frontend'
    }
  },
  bex: {
    extraScripts: []
  }
}))
