const fs = require('node:fs'),
  http = require('node:http'),
  path = require('node:path')
const base = '../outputs/launcher/pack-build/stage/'
const m = JSON.parse(fs.readFileSync(base + 'manifest.json'))
const patch = require('../src/patcher')
const assert = require('node:assert/strict')
fs.mkdirSync('.local/tmp', { recursive: true })
const root = fs.mkdtempSync('.local/tmp/contract-')
const bundle = m.bundles[0]
console.log(
  m.files.length,
  bundle.entries.length,
  m.files.filter((f) => f.group === 'music').map((f) => f.size),
)
const server = http.createServer((req, res) =>
  fs.createReadStream(path.join(base, bundle.filename)).pipe(res),
)
server.listen(0, '127.0.0.1', async () => {
  try {
    const full = await patch.planSync(root, m)
    m.files = []
    bundle.url = 'http://127.0.0.1:' + server.address().port + '/bundle'
    const installed = await patch.runSync(root, m)
    const next = await patch.planSync(root, m)
    assert.equal(installed.count, bundle.entries.length)
    assert.equal(next.downloadBytes, 0)
    console.log({
      initial: full.downloadBytes,
      verified: installed.count,
      protected: next.protectedCount,
      remaining: next.downloadBytes,
    })
  } finally {
    server.close()
    fs.rmSync(root, { recursive: true })
  }
})
