const fs = require('node:fs/promises')
const path = require('node:path')
const { app } = require('electron')
const { setTimeout: delay } = require('node:timers/promises')
const { mock, temp } = require('./mock')
const { ensureInstance } = require('../src/prism')
const { runSync } = require('../src/patcher')
const { createHash } = require('node:crypto')
const user = path.resolve('.local/electron-qa')
require('node:fs').mkdirSync(user, { recursive: true })
app.setPath('userData', user)
app.setPath('sessionData', user)
app.on('window-all-closed', () => {})
const output = path.resolve('../outputs/launcher/app-qa')
async function main() {
  await fs.mkdir(output, { recursive: true })
  const env = await mock(),
    root = await temp()
  const { m, file, slow } = env
  let win
  try {
    process.env.BELLORN_MANIFEST_URL = env.base + '/manifest.json'
    await fs.writeFile(
      path.join(user, 'config.json'),
      JSON.stringify({ exe: path.join(root, 'prismlauncher'), data: root }),
    )
    await fs.writeFile(path.join(root, 'prismlauncher'), '')
    await fs.writeFile(path.join(root, 'accounts.json'), '{"accounts":[{"type":"msa"}]}')
    const game = await ensureInstance(root, m)
    const music = m.files[0],
      hash = createHash('sha512'),
      sha1 = createHash('sha1'),
      chunk = Buffer.alloc(1048576)
    for (let i = 0; i < 471; i++) {
      hash.update(chunk)
      sha1.update(chunk)
    }
    Object.assign(music, {
      size: chunk.length * 471,
      sha512: hash.digest('hex'),
      sha1: sha1.digest('hex'),
    })
    const local = path.join(game, music.path)
    await fs.mkdir(path.dirname(local))
    await fs.writeFile(local, '')
    await fs.truncate(local, music.size)
    for (let i = 0; i < 37; i++)
      m.files.push(file('mods/fixture-' + i + '.jar', Buffer.from('demo ' + i)))
    await runSync(game, m)
    win = await require('../src/main').start()
    win.webContents.setBackgroundThrottling(false)
    const js = (script) => win.webContents.executeJavaScript(script)
    async function until(test) {
      const start = Date.now()
      while (!(await js(test))) {
        if (Date.now() - start > 30000) throw Error(test + ' ' + (await js('document.body.innerText')))
        await delay(70)
      }
    }
    async function shot(name) {
      await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))')
      await delay(name.startsWith('01') ? 650 : 140)
      const img = await win.webContents.capturePage()
      const dst = path.join(output, name + '.png')
      await fs.writeFile(dst, img.resize({ width: 1080, quality: 'best' }).toPNG())
      console.log(name, img.getSize(), await js('document.body.innerText'))
    }
    const ready =
      "document.querySelector('#play').innerText.includes('벨로른 접속') && document.querySelector('#server').classList.contains('online')"
    await until(ready)
    await shot('01-dashboard-ready')
    await js("document.querySelector('#settings').click()")
    await until("document.querySelector('dialog').open")
    await shot('03-settings-repair')
    m.packVersion = '0.20.1'
    for (const i of [1, 2, 3]) {
      const key = m.files[i].path
      m.files[i] = file(key, Buffer.alloc(4 * 1048576, i))
      slow.add('/' + key)
    }
    await js("document.querySelector('#close').click()")
    await js("document.querySelector('#reload').click()")
    await until("document.querySelector('#play').innerText.includes('업데이트 및 접속')")
    await js("document.querySelector('#settings').click()")
    await js("document.querySelector('#repair').click()")
    await until(
      "document.querySelector('progress').value>35 && document.querySelector('progress').value<70",
    )
    await shot('02-patching-progress')
    await until(ready)
    if (env.hits['/' + music.path]) throw Error('음악 재요청')
    win.setSize(960, 600)
    await js("document.querySelector('#settings').click()")
    await delay(350)
    console.log(
      'Minimum size',
      await js(
        "JSON.stringify([innerWidth,innerHeight,...[...document.querySelectorAll('body,dialog,main,.cards,footer')].map(x=>[x.localName,x.clientWidth,x.scrollWidth,x.clientHeight,x.scrollHeight])])",
      ),
    )
    await fs.writeFile(
      '.local/min.png',
      (await win.webContents.capturePage()).resize({ width: 960 }).toPNG(),
    )
  } finally {
    win?.destroy()
    env.close()
    await fs.rm(root, { recursive: true, force: true })
  }
}
main()
  .then(() => app.exit(0))
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
