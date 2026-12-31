import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

/** Read a small zip file, such as a Word document, into [{ name, data }]. */
export function readZip(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]))
  if (end < 0) throw new Error('This is not a Word document (.docx).')
  const files = []
  for (let at = buffer.readUInt32LE(end + 16), left = buffer.readUInt16LE(end + 10); left > 0; left--) {
    const [nameLength, extra, comment] = [28, 30, 32].map((offset) => buffer.readUInt16LE(at + offset))
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength)
    const local = buffer.readUInt32LE(at + 42)
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28)
    const packed = buffer.subarray(start, start + buffer.readUInt32LE(at + 20))
    if (!name.endsWith('/')) files.push({ name, data: buffer.readUInt16LE(at + 10) === 8 ? inflateRawSync(packed) : Buffer.from(packed) })
    at += 46 + nameLength + extra + comment
  }
  return files
}

export function writeZip(files) {
  const parts = []
  const directory = []
  let offset = 0
  for (const { name, data } of files) {
    const label = Buffer.from(name)
    const packed = deflateRawSync(data)
    const shared = Buffer.alloc(26)
    shared.writeUInt16LE(20, 0)
    shared.writeUInt16LE(0x0800, 2)
    shared.writeUInt16LE(8, 4)
    shared.writeUInt32LE(0x00210000, 6) // 1 January 1980, the zip format's empty date
    shared.writeUInt32LE(crc32(data), 10)
    shared.writeUInt32LE(packed.length, 14)
    shared.writeUInt32LE(data.length, 18)
    shared.writeUInt16LE(label.length, 22)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(offset, 10)
    parts.push(Buffer.from([0x50, 0x4b, 3, 4]), shared, label, packed)
    directory.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), shared, tail, label)
    offset += 30 + label.length + packed.length
  }
  const list = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, list, end])
}
