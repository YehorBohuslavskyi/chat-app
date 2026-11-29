import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, relative, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Native service worker APIs: https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API
// Only the built, public application shell is cached. API responses and tokens
// never enter Cache Storage. No additional build-time dependency is needed.
export async function buildPwa(directory) {
  const files = []
  async function visit(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = resolve(folder, entry.name)
      if (entry.isDirectory()) await visit(path)
      else if (
        /\.(?:html|js|css|png|svg|ico|woff2?|ttf|webmanifest)$/.test(
          entry.name
        ) &&
        entry.name !== 'service-worker.js'
      )
        files.push(relative(directory, path).replaceAll('\\', '/'))
    }
  }
  await visit(directory)
  if (!files.includes('index.html'))
    throw new Error(
      'Build the Quasar SPA before generating its service worker.'
    )
  files.sort()
  const hash = createHash('sha256')
  const template = await readFile(
    new URL('./service-worker.template.js', import.meta.url),
    'utf8'
  )
  hash.update(template)
  for (const file of files) {
    hash.update(file)
    hash.update(await readFile(resolve(directory, file)))
  }
  const source = template
    .replace('__VERSION__', hash.digest('hex').slice(0, 16))
    .replace('/* __PRECACHE__ */ []', JSON.stringify(files))
  await writeFile(resolve(directory, 'service-worker.js'), source)
  return files
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const directory = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../dist/spa'
  )
  const files = await buildPwa(directory)
  console.log(
    `PWA: generated service-worker.js for ${files.length} public shell assets`
  )
}
