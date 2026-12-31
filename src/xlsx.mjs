import { open } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createInflateRaw } from 'node:zlib'

// A small streaming reader: the government files unpack to over 500 MB, too big to load at once.
async function entries(path) {
  const file = await open(path)
  try {
    const { size } = await file.stat()
    const tail = Buffer.alloc(Math.min(size, 65558))
    await file.read(tail, 0, tail.length, size - tail.length)
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]))
    if (end < 0) throw new Error(`${path} is not a complete xlsx file.`)
    const directory = Buffer.alloc(tail.readUInt32LE(end + 12))
    await file.read(directory, 0, directory.length, tail.readUInt32LE(end + 16))
    const found = new Map()
    for (let at = 0; at + 46 <= directory.length && directory.readUInt32LE(at) === 0x02014b50; ) {
      const nameLength = directory.readUInt16LE(at + 28)
      const header = Buffer.alloc(30)
      const offset = directory.readUInt32LE(at + 42)
      await file.read(header, 0, 30, offset)
      const start = offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
      found.set(directory.toString('utf8', at + 46, at + 46 + nameLength), { start, size: directory.readUInt32LE(at + 20) })
      at += 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32)
    }
    return found
  } finally {
    await file.close()
  }
}

async function* pieces(path, entry, closing) {
  const source = createReadStream(path, { start: entry.start, end: entry.start + entry.size - 1, highWaterMark: 1 << 20 })
  const stream = source.pipe(createInflateRaw({ chunkSize: 1 << 20 }))
  source.on('error', (error) => stream.destroy(error))
  stream.setEncoding('utf8')
  let rest = ''
  for await (const chunk of stream) {
    rest += chunk
    const cut = rest.lastIndexOf(closing)
    if (cut < 0) continue
    yield rest.slice(0, cut + closing.length)
    rest = rest.slice(cut + closing.length)
  }
}

const plain = (text) => (text.includes('&') ? text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&') : text)
const column = (letters) => {
  let number = 0
  for (let index = 0; index < letters.length; index++) number = number * 26 + letters.charCodeAt(index) - 64
  return number - 1
}

/** Yield each row of the first sheet as an object holding only the wanted columns. */
export async function* readRows(path, wanted) {
  const files = await entries(path)
  const strings = []
  if (files.has('xl/sharedStrings.xml')) {
    for await (const part of pieces(path, files.get('xl/sharedStrings.xml'), '</si>')) {
      for (const [, item] of part.matchAll(/<si>([\s\S]*?)<\/si>/g)) strings.push(plain([...item.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((match) => match[1]).join('')))
    }
  }
  let names = null
  for await (const part of pieces(path, files.get('xl/worksheets/sheet1.xml'), '</row>')) {
    for (const row of part.split('</row>')) {
      if (!row.includes('<c ')) continue
      const result = {}
      const header = names === null
      if (header) names = []
      const cells = /<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>(?:<f>[^<]*<\/f>)?(?:<v>([^<]*)<\/v>|<is><t[^>]*>([^<]*)<\/t><\/is>)?<\/c>)/g
      for (let cell; (cell = cells.exec(row)); ) {
        const index = column(cell[1])
        if (!header && !names[index]) continue
        const value = cell[4] !== undefined ? plain(cell[4]) : cell[2].includes('t="s"') ? strings[cell[3]] : cell[3]
        if (header) names[index] = wanted.includes(value) ? value : null
        else result[names[index]] = value
      }
      if (header) {
        const missing = wanted.filter((name) => !names.includes(name))
        if (missing.length) throw new Error(`The file layout changed. Missing columns: ${missing.join(', ')}`)
      } else yield result
    }
  }
}
