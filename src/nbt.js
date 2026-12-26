// Java Edition servers.dat. Retain the original wire bytes of unknown fields.
const { gzipSync, gunzipSync } = require('node:zlib')
function int(n) {
  const b = Buffer.alloc(4)
  b.writeInt32BE(n)
  return b
}
function str(text) {
  const b = Buffer.from(text),
    len = Buffer.alloc(2)
  len.writeUInt16BE(b.length)
  return Buffer.concat([len, b])
}
const tag = (type, key, payload) => Buffer.concat([Buffer.from([type]), str(key), payload])
const stringTag = (key, value) => tag(8, key, str(value))
const compound = (fields) => Buffer.concat([...fields, Buffer.of(0)])
const list = (items) => tag(9, 'servers', Buffer.concat([Buffer.of(10), int(items.length), ...items]))
function decode(input) {
  const gzip = input[0] === 31 && input[1] === 139
  const buf = gzip ? gunzipSync(input, { maxOutputLength: 32 * 1024 * 1024 }) : input
  let pos = 0,
    budget = 500000
  function take(n) {
    if (n < 0 || pos + n > buf.length) throw Error('servers.dat 길이 오류')
    const b = buf.subarray(pos, pos + n)
    pos += n
    return b
  }
  const byte = () => take(1)[0]
  const readString = () => take(take(2).readUInt16BE()).toString()
  const count = () => take(4).readInt32BE()
  function payload(type, depth) {
    if (depth > 64 || --budget < 0) throw Error('servers.dat 한도 초과')
    if (type >= 1 && type <= 6) return take([0, 1, 2, 4, 8, 4, 8][type])
    if (type === 8) return readString()
    if (type === 7 || type === 11 || type === 12) return take(count() * { 7: 1, 11: 4, 12: 8 }[type])
    if (type === 9) {
      const element = byte(),
        n = count(),
        items = []
      if (n < 0) throw Error('NBT 목록 오류')
      for (let i = 0; i < n; i++) {
        const start = pos,
          value = payload(element, depth + 1)
        items.push({ value, raw: buf.subarray(start, pos) })
      }
      return { element, items }
    }
    if (type === 10) {
      const fields = []
      while (true) {
        const start = pos,
          t = byte()
        if (!t) return fields
        const key = readString(),
          value = payload(t, depth + 1)
        fields.push({ type: t, key, value, raw: buf.subarray(start, pos) })
      }
    }
    throw Error('NBT 태그 오류')
  }
  if (byte() !== 10) throw Error('NBT 루트 오류')
  const name = readString(),
    fields = payload(10, 0)
  if (pos !== buf.length) throw Error('NBT 끝 오류')
  return { name, fields, gzip }
}
function updateServers(input, address, name = '벨로른 연대기') {
  const root = input ? decode(input) : { name: '', fields: [] }
  const servers = root.fields.find((f) => f.key === 'servers')
  if (servers && (servers.type !== 9 || (servers.value.items.length && servers.value.element !== 10)))
    throw Error('서버 목록 형식 오류')
  let found = false
  const items = (servers?.value.items || []).map(({ value, raw }) => {
    if (!value.some((f) => f.key === 'name' && f.value === name)) return raw
    found = true
    return compound([...value.filter((f) => f.key !== 'ip').map((f) => f.raw), stringTag('ip', address)])
  })
  if (!found) items.push(compound([stringTag('name', name), stringTag('ip', address)]))
  const out = tag(
    10,
    root.name,
    compound([...root.fields.filter((f) => f !== servers).map((f) => f.raw), list(items)]),
  )
  return root.gzip ? gzipSync(out) : out
}
module.exports = { decode, updateServers }
