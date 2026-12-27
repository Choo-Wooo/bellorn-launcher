const { app, BrowserWindow, ipcMain, shell, dialog, clipboard, session } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const prism = require('./prism')
const { getManifest, DEFAULT_URL, gate, url } = require('./manifest')
const { planSync, runSync, repair } = require('./patcher')
const { pingServer } = require('./ping')
const { diagnostics, mask } = require('./diagnostics')
const { write, directory } = require('./safe')
const { version } = require('../package.json')
const home = 'https://choo-wooo.github.io/bellorn-chronicles/'
const release = 'https://github.com/Choo-Wooo/bellorn-launcher/releases'
const links = {
  home,
  guide: home + 'guide.html',
  ost: home + 'ost.html',
  prism: 'https://prismlauncher.org/download/',
  release,
}
const defaults = { ram: 6144, auto: true, exe: '', data: '', url: DEFAULT_URL }
let active
async function start() {
  await app.whenReady()
  const user = app.getPath('userData')
  let config = { ...defaults }
  try {
    Object.assign(config, JSON.parse(await fs.readFile(path.join(user, 'config.json'), 'utf8')))
  } catch (e) {
    if (e.code !== 'ENOENT') dialog.showErrorBox('설정 오류', '기본 설정으로 시작합니다.')
  }
  const source = () => process.env.BELLORN_MANIFEST_URL || config.url
  const win = new BrowserWindow({
    width: 1080,
    height: 680,
    minWidth: 960,
    minHeight: 600,
    icon: path.join(__dirname, '../build/icon.png'),
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 19, y: 27 },
    ...(process.platform === 'win32'
      ? { titleBarOverlay: { color: '#101615', symbolColor: '#e5c38b', height: 62 } }
      : {}),
    backgroundColor: '#101615',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  session.defaultSession.setPermissionRequestHandler((web, perm, reply) => reply(false))
  const events = []
  let manifest,
    controller,
    closing = false
  const chosen = { exe: new Set(), data: new Set() }
  function log(msg) {
    events.push(new Date().toISOString() + ' ' + mask(msg))
    if (events.length > 80) events.shift()
  }
  async function scan() {
    const p = await prism.detect(config)
    const result = {
      version,
      windows: process.platform === 'win32',
      config: { ...config, url: source() },
      env: Boolean(process.env.BELLORN_MANIFEST_URL),
      exe: p.exe,
      data: p.data,
      msa: p.msa,
    }
    try {
      const m = await getManifest(source())
      manifest = m
      Object.assign(result, {
        pack: m.packVersion,
        notice: m.notice,
        gate: gate(m, version),
        ram: m.recommendedRamMb,
        tailscale: m.server.requireTailscale,
      })
      const plan = await planSync(p.game, m)
      Object.assign(result, {
        pending: plan.jobs.length + plan.remove.length,
        bytes: plan.downloadBytes,
        music: plan.musicBytes,
        count: plan.count,
      })
      log('배포 정보 확인 ' + m.packVersion)
    } catch (e) {
      result.error = mask(e.message)
      log(result.error)
    }
    return result
  }
  async function sync(play) {
    if (controller) throw Error('이미 작업 중입니다.')
    controller = new AbortController()
    const { signal } = controller
    try {
      const p = await prism.detect(config)
      if (!p.exe) throw Error('Prism 경로를 확인해 주세요.')
      if (play && !p.msa) {
        await prism.openPrism(p)
        return 'Prism에서 Microsoft 계정을 추가한 뒤 돌아오세요.'
      }
      const m = await getManifest(source(), signal)
      if (gate(m, version)) throw Error('점검 또는 접속기 업데이트 공지를 확인하세요.')
      await prism.ensureInstance(p.data, m, config.ram)
      let last = 0
      await (play ? runSync : repair)(p.game, m, {
        signal,
        onProgress: (data) => {
          if (!win.isDestroyed() && (Date.now() - last >= 80 || data.bytes === data.total)) {
            last = Date.now()
            win.webContents.send('bellorn:progress', data)
          }
        },
      })
      signal.throwIfAborted()
      log('검증 완료 ' + m.packVersion)
      if (!play) return '파일 무결성 검사 및 복구를 완료했습니다.'
      const current = await getManifest(source(), signal)
      if (
        current.packVersion !== m.packVersion ||
        current.server.address !== m.server.address ||
        JSON.stringify([current.files, current.bundles]) !== JSON.stringify([m.files, m.bundles])
      )
        throw Error('새 팩이 배포되었습니다. 다시 시도하세요.')
      await prism.launch(p, current, config.auto, version)
      return 'Prism Launcher에 실행을 요청했습니다.'
    } finally {
      controller = null
      if (closing) setImmediate(() => win.close())
    }
  }
  const handlers = {
    inspect: scan,
    ping: () => (manifest ? pingServer(manifest.server.address) : null),
    play: () => sync(true),
    repair: () => sync(false),
    cancel: () => controller?.abort(),
    open: async (name) => {
      if (!Object.hasOwn(links, name)) throw Error('허용되지 않은 링크')
      let address = links[name]
      if (name === 'release' && manifest) {
        const requested = manifest.launcher.downloadUrl
        // The repository's latest release carries the pack, not necessarily the launcher.
        if (requested === release + '/latest')
          address = release + '/tag/launcher-v' + manifest.launcher.latestVersion
        else if (requested.startsWith(release + '/tag/launcher-v')) address = requested
      }
      await shell.openExternal(url(address, false).href)
    },
    copy: async () => {
      clipboard.writeText(
        await diagnostics(version, manifest?.packVersion, await prism.detect(config), events),
      )
      return '개인정보를 가린 진단 로그를 복사했습니다.'
    },
    folder: async () => {
      const { game } = await prism.detect(config)
      if (!(await directory(game, false))) throw Error('설치 후 게임 폴더를 열 수 있습니다.')
      if (await shell.openPath(game)) throw Error('폴더를 열 수 없습니다.')
    },
    defaults: async () => {
      const { exe, data } = await prism.detect()
      return { exe, data }
    },
    choose: async (kind) => {
      if (!Object.hasOwn(chosen, kind)) throw Error('경로 구분 오류')
      const r = await dialog.showOpenDialog(win, {
        properties: [kind === 'exe' ? 'openFile' : 'openDirectory'],
      })
      if (r.canceled) return
      let file = r.filePaths[0]
      if (kind === 'exe') {
        if (file.endsWith('.app')) file = path.join(file, 'Contents/MacOS/prismlauncher')
        if (!/^prismlauncher(\.exe)?$/i.test(path.basename(file)) || !(await fs.stat(file)).isFile())
          throw Error('Prism Launcher 실행 파일을 선택하세요.')
      }
      chosen[kind].add(file)
      return file
    },
    save: async (draft) => {
      if (controller) throw Error('설치가 끝난 뒤 변경하세요.')
      for (const k of ['exe', 'data']) {
        if (draft[k] !== '' && draft[k] !== config[k] && !chosen[k].has(draft[k]))
          throw Error('선택한 경로가 아닙니다.')
      }
      if (!Number.isInteger(draft.ram) || draft.ram < 4096 || draft.ram > 16384)
        throw Error('메모리 범위 오류')
      const next = {
        exe: draft.exe,
        data: draft.data,
        auto: !!draft.auto,
        ram: draft.ram,
        url: process.env.BELLORN_MANIFEST_URL ? config.url : url(draft.url || DEFAULT_URL).href,
      }
      await write(user, 'config.json', JSON.stringify(next, null, 2))
      config = next
    },
  }
  for (const [name, fn] of Object.entries(handlers)) {
    ipcMain.handle('bellorn:' + name, async (e, ...args) => {
      if (e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame)
        throw Error('잘못된 요청')
      try {
        return await fn(...args)
      } catch (err) {
        const msg = err.name === 'AbortError' ? '작업을 취소했습니다.' : mask(err.message)
        log(msg)
        throw Error(msg)
      }
    })
  }
  win.on('close', (e) => {
    if (controller) {
      e.preventDefault()
      closing = true
      controller.abort()
    }
  })
  win.once('ready-to-show', () => win.show())
  await win.loadFile(path.join(__dirname, '../renderer/index.html'))
  return win
}
if (require.main === module) {
  if (!app.requestSingleInstanceLock()) app.quit()
  else {
    app.on('second-instance', () => {
      active?.restore()
      active?.focus()
    })
    app.on('window-all-closed', () => app.quit())
    start()
      .then((win) => {
        active = win
      })
      .catch((e) => {
        dialog.showErrorBox('시작 오류', mask(e.message))
        app.quit()
      })
  }
}
module.exports = { start }
