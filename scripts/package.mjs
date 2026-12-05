import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve, relative } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'

const root = fileURLToPath(new URL('../', import.meta.url))
const ignored = new Set(['node_modules', '.git', '.quasar', 'build', 'dist', 'tmp', '.idea', '.vscode'])
const entries = []

async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (ignored.has(entry.name) || entry.isSymbolicLink()) continue
    const file = resolve(directory, entry.name)
    if (entry.isDirectory()) await collect(file)
    else if (!/\.(?:md|log|sqlite3?|db|zip|rar|tsbuildinfo)$/i.test(entry.name) &&
      !entry.name.includes('.temporary.') &&
      (!entry.name.startsWith('.env') || ['.env.example', '.env.test'].includes(entry.name))) {
      entries.push(file)
    }
  }
}

for (const name of ['backend', 'frontend', 'data_model', 'docs', 'scripts']) {
  await collect(resolve(root, name))
}
for (const name of ['package.json', 'package-lock.json', '.gitignore', 'README.txt', 'repo.txt']) {
  entries.push(resolve(root, name))
}
for (const name of ['docs/documentation.pdf', 'docs/documentation.html']) {
  if (!(await readFile(resolve(root, name))).length) throw new Error(`Missing ${name}`)
}
const screenshots = entries.filter(file => /docs[\\/]screenshots[\\/].*\.png$/.test(file))
if (screenshots.length < 5) throw new Error('Documentation requires at least five screenshots')
const repo = (await readFile(resolve(root, 'repo.txt'), 'utf8')).trim()
if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\/tree\/[\w./-]+)?$/.test(repo)) {
  throw new Error('repo.txt must contain the public GitHub repository URL')
}

const chunks = []
const central = []
let offset = 0
const now = new Date()
const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
for (const file of entries.sort()) {
  const name = Buffer.from('sideby/' + relative(root, file).replaceAll('\\', '/'))
  const data = await readFile(file)
  const compressed = deflateRawSync(data)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0x800, 6)
  local.writeUInt16LE(8, 8)
  local.writeUInt16LE(time, 10)
  local.writeUInt16LE(date, 12)
  local.writeUInt32LE(crc32(data), 14)
  local.writeUInt32LE(compressed.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(name.length, 26)
  const record = Buffer.alloc(46)
  record.writeUInt32LE(0x02014b50, 0)
  record.writeUInt16LE(20, 4)
  local.copy(record, 6, 4, 30)
  record.writeUInt32LE(offset, 42)
  chunks.push(local, name, compressed)
  central.push(record, name)
  offset += local.length + name.length + compressed.length
}
const directory = Buffer.concat(central)
const end = Buffer.alloc(22)
end.writeUInt32LE(0x06054b50, 0)
end.writeUInt16LE(entries.length, 8)
end.writeUInt16LE(entries.length, 10)
end.writeUInt32LE(directory.length, 12)
end.writeUInt32LE(offset, 16)
await mkdir(resolve(root, 'submission'), { recursive: true })
const target = resolve(root, 'submission/sideby-phase-2.zip')
await writeFile(target, Buffer.concat([...chunks, directory, end]))
console.log(`Created ${target} with ${entries.length} files and ${screenshots.length} screenshots`)
