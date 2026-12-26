const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { mock, temp } = require('../test/mock')
;(async () => {
  const env = await mock()
  const user = await temp()
  await fs.writeFile(path.join(user, 'config.json'), JSON.stringify({ data: user }))
  const exe = 'dist/mac-arm64/Bellorn Chronicles Launcher.app/Contents/MacOS/Bellorn Chronicles Launcher'
  const proc = spawn(exe, ['--user-data-dir=' + user], {
    env: { ...process.env, BELLORN_MANIFEST_URL: env.base + '/manifest.json' },
    stdio: 'inherit',
  })
  const timer = setTimeout(() => proc.kill(), 7000)
  proc.on('exit', async (code, signal) => {
    clearTimeout(timer)
    console.log({ code, signal, hits: env.hits, tcp: env.status().length })
    env.close()
    await fs.rm(user, { recursive: true, force: true })
    process.exitCode = env.status().length && env.hits['/manifest.json'] ? 0 : 1
  })
})()
