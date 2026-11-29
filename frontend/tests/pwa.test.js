import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import vm from 'node:vm'
import { buildPwa } from '../scripts/build-pwa.js'

test('PWA generation versions the shell and never intercepts private API traffic', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sideby-pwa-'))
  t.after(async () => {
    if (dirname(directory) !== tmpdir())
      throw new Error('Unexpected test directory')
    await rm(directory, { recursive: true, force: true })
  })
  await mkdir(join(directory, 'assets'))
  await writeFile(
    join(directory, 'index.html'),
    '<!doctype html><title>Sideby</title>'
  )
  await writeFile(join(directory, 'assets/app.js'), 'console.log("app")')
  await writeFile(join(directory, 'private.json'), '{"token":"never-cache"}')
  const files = await buildPwa(directory)
  assert.deepEqual(files, ['assets/app.js', 'index.html'])
  const first = await readFile(join(directory, 'service-worker.js'), 'utf8')
  await buildPwa(directory)
  assert.equal(
    await readFile(join(directory, 'service-worker.js'), 'utf8'),
    first
  )
  await writeFile(join(directory, 'assets/app.js'), 'console.log("updated")')
  await buildPwa(directory)
  assert.notEqual(
    await readFile(join(directory, 'service-worker.js'), 'utf8'),
    first
  )

  const handlers = {}
  const scope = 'https://sideby.example/'
  const cached = []
  const shell = { shell: true }
  const cache = {
    addAll: async urls => cached.push(...urls),
    match: async () => shell
  }
  vm.runInNewContext(first, {
    URL,
    self: {
      registration: { scope },
      addEventListener: (name, handler) => {
        handlers[name] = handler
      }
    },
    caches: { open: async () => cache },
    fetch: async () => {
      throw new Error('network offline')
    }
  })
  let installation
  handlers.install({
    waitUntil: promise => {
      installation = promise
    }
  })
  await installation
  assert.deepEqual(cached, [scope + 'assets/app.js', scope + 'index.html'])
  for (const path of [
    'api/v1/channels',
    'socket.io/?transport=polling',
    'private.json'
  ]) {
    handlers.fetch({
      request: { method: 'GET', url: scope + path, mode: 'navigate' },
      respondWith: () =>
        assert.fail('Private requests must pass through to the network')
    })
  }
  let offline
  handlers.fetch({
    request: { method: 'GET', url: scope, mode: 'navigate' },
    respondWith: promise => {
      offline = promise
    }
  })
  assert.equal(await offline, shell)
})

test('manifest provides installable icons with matching PNG dimensions', async () => {
  const manifest = JSON.parse(
    await readFile(new URL('../public/manifest.webmanifest', import.meta.url))
  )
  assert.equal(manifest.display, 'standalone')
  for (const size of [192, 512]) {
    const icon = manifest.icons.find(icon => icon.sizes === `${size}x${size}`)
    assert.ok(icon)
    const png = await readFile(
      new URL(`../public/${icon.src}`, import.meta.url)
    )
    assert.equal(png.readUInt32BE(16), size)
    assert.equal(png.readUInt32BE(20), size)
  }
})
