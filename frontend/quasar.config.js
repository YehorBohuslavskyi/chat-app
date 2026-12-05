import { defineConfig } from '#q-app'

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
    port: 9000,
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
  animations: []
}))
