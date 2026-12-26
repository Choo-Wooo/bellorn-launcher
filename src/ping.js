const net = require('node:net')
const { endpoint } = require('./manifest')
function varInt(n) {
  const bytes = []
  do {
    const b = n & 127
    n >>>= 7
    bytes.push(n ? b | 128 : b)
  } while (n)
  return Buffer.from(bytes)
}
function readVarInt(buffer, pos = 0) {
  let n = 0
  for (let i = 0; i < 5; i++) {
    if (pos === buffer.length) return null
    const b = buffer[pos++]
    n |= (b & 127) << (7 * i)
    if (!(b & 128)) return { n, pos }
  }
  throw Error('VarInt 형식 오류')
}
function string(s) {
  const b = Buffer.from(s)
  return Buffer.concat([varInt(b.length), b])
}
function packet(...fields) {
  const b = Buffer.concat(fields)
  return Buffer.concat([varInt(b.length), b])
}
function plain(v) {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map(plain).join('')
  return (v?.text || '') + (Array.isArray(v?.extra) ? plain(v.extra) : '')
}
async function pingServer(address, timeout = 3000) {
  const { host, port } = endpoint(address)
  const p = Buffer.alloc(2)
  p.writeUInt16BE(port)
  return new Promise((resolve) => {
    const start = performance.now()
    const socket = new net.Socket()
    let buffer = Buffer.alloc(0),
      finished = false
    function finish(error, data) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      socket.destroy()
      resolve({
        online: !error,
        playersOnline: data?.players?.online ?? 0,
        playersMax: data?.players?.max ?? 0,
        latencyMs: error ? null : Math.round(performance.now() - start),
        motd: plain(data?.description),
        error,
      })
    }
    const timer = setTimeout(() => finish('timeout'), timeout)
    socket.on('error', (e) => finish(e.code || 'network'))
    socket.on('close', () => finish('closed'))
    socket.on('data', (chunk) => {
      try {
        buffer = Buffer.concat([buffer, chunk])
        const len = readVarInt(buffer)
        if (!len) return
        if (len.n < 2 || len.n > 1024 * 1024) throw Error()
        if (buffer.length < len.pos + len.n) return
        const id = readVarInt(buffer, len.pos)
        const size = readVarInt(buffer, id.pos)
        if (id.n !== 0 || size.n + size.pos !== len.pos + len.n) throw Error()
        const data = JSON.parse(buffer.toString('utf8', size.pos, size.pos + size.n))
        data.description = plain(data.description)
        finish(null, data)
      } catch {
        finish('invalid response')
      }
    })
    socket.connect(port, host, () => {
      socket.write(packet(varInt(0), varInt(767), string(host), p, varInt(1)))
      socket.write(packet(varInt(0)))
    })
  })
}
module.exports = { pingServer, varInt, readVarInt, string, packet }
