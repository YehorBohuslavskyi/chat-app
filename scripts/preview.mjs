import http from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = fileURLToPath(new URL('../frontend/dist/spa/', import.meta.url))
const backend = new URL(process.env.BACKEND_URL || 'http://localhost:3333')
if (backend.protocol !== 'http:') throw new Error('Local preview requires an HTTP backend URL')
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}

const server = http.createServer(async (request, response) => {
  if (/^\/(?:api|socket\.io)(?:\/|\?)/.test(request.url)) {
    const upstream = http.request(new URL(request.url, backend), {
      method: request.method,
      headers: { ...request.headers, host: backend.host },
    }, incoming => {
      response.writeHead(incoming.statusCode, incoming.headers)
      incoming.pipe(response)
    })
    upstream.on('error', () => {
      if (!response.headersSent) response.writeHead(502)
      response.end('Backend unavailable. Start it with npm run dev:back.')
    })
    request.pipe(upstream)
    return
  }
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return
  }
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
    const file = resolve(directory, '.' + (pathname === '/' ? '/index.html' : pathname))
    if (!file.startsWith(directory.endsWith(sep) ? directory : directory + sep)) {
      response.writeHead(403).end()
      return
    }
    const info = await stat(file)
    if (!info.isFile()) throw new Error('Not a file')
    response.writeHead(200, {
      'Content-Type': types[extname(file)] || 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    })
    if (request.method === 'HEAD') response.end()
    else createReadStream(file).pipe(response)
  } catch {
    response.writeHead(404).end('File not found. Run npm run build --prefix frontend first.')
  }
})

server.on('upgrade', (request, socket, head) => {
  if (!request.url.startsWith('/socket.io/')) return socket.destroy()
  const upstream = http.request(new URL(request.url, backend), {
    headers: { ...request.headers, host: backend.host },
  })
  upstream.on('upgrade', (response, remote, remoteHead) => {
    socket.write(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n`)
    for (let i = 0; i < response.rawHeaders.length; i += 2) {
      socket.write(`${response.rawHeaders[i]}: ${response.rawHeaders[i + 1]}\r\n`)
    }
    socket.write('\r\n')
    if (remoteHead.length) socket.write(remoteHead)
    if (head.length) remote.write(head)
    socket.pipe(remote).pipe(socket)
    remote.on('error', () => socket.destroy())
    socket.on('error', () => remote.destroy())
  })
  upstream.on('error', () => socket.destroy())
  upstream.end()
})

server.listen(Number(process.env.PREVIEW_PORT || 9000), 'localhost', () => {
  console.log(`Sideby PWA preview: http://localhost:${server.address().port}`)
})
