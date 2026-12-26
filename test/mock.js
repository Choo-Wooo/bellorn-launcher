const fs = require('node:fs/promises')
const net = require('node:net')
const http = require('node:http')
const { once } = require('node:events')
const { createHash } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { ZipFile } = require('yazl')
const { packet, string, varInt } = require('../src/ping')
const digest = (b, alg = 'sha512') => createHash(alg).update(b).digest('hex')
const entry = (path, buf) => ({ path, size: buf.length, sha512: digest(buf) })
async function zip(files, mode = 0o100644) {
  const z = new ZipFile()
  for (const [name, b] of Object.entries(files)) z.addBuffer(b, name, { mode })
  z.end()
  const chunks = []
  for await (const c of z.outputStream) chunks.push(c)
  return Buffer.concat(chunks)
}
async function mock() {
  const hits = {},
    buffers = {},
    slow = new Set()
  let statusRequest = Buffer.alloc(0)
  const slp = net.createServer((socket) => {
    socket.on('error', () => {})
    let sent = false,
      bytes = Buffer.alloc(0)
    socket.on('data', (b) => {
      bytes = Buffer.concat([bytes, b])
      if (sent || bytes.length < bytes[0] + 3) return
      statusRequest = bytes
      sent = true
      const data = {
        version: { name: '1.21.1', protocol: 767 },
        players: { online: 12, max: 30 },
        description: { text: '벨로른', extra: [{ text: ' 연대기' }] },
      }
      const reply = packet(varInt(0), string(JSON.stringify(data)))
      socket.write(reply.subarray(0, 1))
      setTimeout(() => socket.end(reply.subarray(1)), 12)
    })
  })
  slp.listen(0, '127.0.0.1')
  await once(slp, 'listening')
  let inFlight = 0,
    peak = 0
  const httpd = http.createServer(async (req, res) => {
    const k = req.url
    hits[k] = (hits[k] || 0) + 1
    if (k === '/manifest.json') return res.end(JSON.stringify(m))
    if (k.startsWith('/release/')) return res.writeHead(302, { location: k.slice(8) }).end()
    const data = buffers[k]
    if (!data) return res.writeHead(404).end()
    if (slow.has(k)) {
      peak = Math.max(peak, ++inFlight)
      res.once('close', () => {
        inFlight--
      })
      for (let i = 0; i < data.length && !res.destroyed; i += 65536) {
        res.write(data.subarray(i, i + 65536))
        await delay(22)
      }
      res.end()
    } else res.end(data)
  })
  httpd.listen(0, '127.0.0.1')
  await once(httpd, 'listening')
  const base = 'http://127.0.0.1:' + httpd.address().port
  function file(name, data, group = 'mods') {
    buffers['/' + name] = data
    return {
      ...entry(name, data),
      url: base + '/release/' + name,
      group,
      required: true,
      immutable: true,
      sha1: digest(data, 'sha1'),
    }
  }
  const assets = {
    'kubejs/assets/bellorn/map.txt': Buffer.from('왕도'),
    'config/plasmovoice/client.toml': Buffer.from('volume=1'),
  }
  const archive = await zip(assets)
  buffers['/bundle'] = archive
  const m = {
    schemaVersion: 1,
    packVersion: '0.20.0',
    generatedAt: new Date().toISOString(),
    minecraft: '1.21.1',
    neoforge: '21.1.251',
    java: 21,
    recommendedRamMb: 6144,
    minRamMb: 4096,
    server: {
      name: '벨로른 연대기',
      address: '127.0.0.1:' + slp.address().port,
      voicePort: 24454,
      requireTailscale: true,
    },
    notice: {
      level: 'info',
      title: '왕도의 문이 열렸습니다',
      body: '벨로른 연대기에 오신 것을 환영합니다.\n모험을 떠나기 전, Tailscale 연결을 확인해 주세요.',
      blockLaunch: false,
    },
    launcher: {
      minVersion: '1.0.0',
      latestVersion: '1.0.0',
      downloadUrl: 'https://github.com/Choo-Wooo/bellorn-launcher/releases/latest',
    },
    files: [
      file('mods/chuchu-music-assets.jar', Buffer.alloc(8 * 1048576, 7), 'music'),
      file('mods/chuchu-mounts-0.2.0.jar', Buffer.from('mounts')),
      file('mods/world.jar', Buffer.from('world')),
    ],
    bundles: [
      {
        id: 'bellorn-assets',
        filename: 'bellorn-assets-' + digest(archive).slice(0, 12) + '.zip',
        url: base + '/release/bundle',
        size: archive.length,
        sha512: digest(archive),
        group: 'assets',
        extractTo: '.',
        entries: Object.entries(assets).map(([n, b]) => entry(n, b)),
      },
    ],
    preservedUserPaths: [
      'options.txt',
      'servers.dat',
      'config/plasmovoice/client.toml',
      'saves',
      'screenshots',
      'logs',
      'crash-reports',
    ],
  }
  return {
    m,
    hits,
    buffers,
    file,
    slow,
    base,
    assets,
    peak: () => peak,
    status: () => statusRequest,
    reset() {
      for (const k in hits) delete hits[k]
    },
    close() {
      httpd.closeAllConnections()
      httpd.close()
      slp.close()
    },
  }
}
async function temp() {
  await fs.mkdir('.local/tmp', { recursive: true })
  return fs.mkdtemp((await fs.realpath('.local/tmp')) + '/qa-')
}
module.exports = { mock, digest, zip, entry, temp }
