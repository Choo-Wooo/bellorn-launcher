const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs/promises')
const { createReadStream } = require('node:fs')
const { spawn } = require('node:child_process')
const { parser } = require('stream-json/parser.js')
const { target, write, directory } = require('./safe')
const { updateServers } = require('./nbt')
const { gate, endpoint } = require('./manifest')

async function detect(config = {}) {
  const home = os.homedir(),
    env = process.env,
    win = process.platform === 'win32'
  const suffix = 'Prism Launcher.app/Contents/MacOS/prismlauncher'
  const candidates = win
    ? [
        path.join(env.LOCALAPPDATA || home, 'Programs/PrismLauncher/prismlauncher.exe'),
        path.join(env.LOCALAPPDATA || home, 'PrismLauncher/prismlauncher.exe'),
        path.join(env.ProgramFiles || 'C:\\Program Files', 'PrismLauncher/prismlauncher.exe'),
        path.join(
          env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
          'PrismLauncher/prismlauncher.exe',
        ),
        path.join(home, 'scoop/apps/prismlauncher/current/prismlauncher.exe'),
      ]
    : ['/Applications/' + suffix, path.join(home, 'Applications', suffix)]
  let exe = ''
  for (const file of config.exe ? [config.exe] : candidates) {
    try {
      if ((await fs.stat(file)).isFile()) {
        exe = file
        break
      }
    } catch {}
  }
  const defaultData = win
    ? path.join(env.APPDATA || home, 'PrismLauncher')
    : path.join(home, 'Library/Application Support/PrismLauncher')
  let data = config.data || defaultData
  if (!config.data && win && exe) {
    const portableDir = path.dirname(exe)
    const hasDefault = await fs
      .stat(path.join(defaultData, 'accounts.json'))
      .then((s) => s.isFile())
      .catch(() => false)
    if (!hasDefault) {
      const hasPortable = await Promise.any([
        fs.stat(path.join(portableDir, 'accounts.json')).then((s) => s.isFile()),
        fs.stat(path.join(portableDir, 'prismlauncher.cfg')).then((s) => s.isFile()),
      ]).catch(() => false)
      if (hasPortable) data = portableDir
    }
  }
  return {
    exe,
    data,
    customData: !!config.data,
    msa: await hasMsaAccount(data),
    game: path.join(data, 'instances/Bellorn/.minecraft'),
  }
}
async function hasMsaAccount(data) {
  // Stream keys only. Never materialize account objects or token strings.
  try {
    const file = path.join(path.resolve(data), 'accounts.json')
    const info = await fs.lstat(file)
    if (info.isSymbolicLink() || !info.isFile() || info.size > 16 * 1024 * 1024) return false
    const stream = parser.asStream({ packStrings: false, streamKeys: false, packKeys: true })
    const source = createReadStream(file)
    source.on('error', (err) => stream.destroy(err)).pipe(stream)
    let depth = 0,
      key = '',
      accounts = false,
      match = false,
      value = '',
      found = false
    try {
      for await (const t of stream) {
        if (t.name === 'keyValue') key = t.value
        if (t.name === 'startArray' || t.name === 'startObject') {
          if (depth === 1) accounts = key === 'accounts' && t.name === 'startArray'
          depth++
          key = ''
        }
        if (t.name === 'startString') {
          match = accounts && depth === 3 && key === 'type'
          value = ''
        }
        if (t.name === 'stringChunk' && match) value = (value + t.value).slice(0, 8)
        if (t.name === 'endString') {
          if (match && value.toLowerCase() === 'msa') found = true
          match = false
          key = ''
        }
        if (t.name === 'endArray' || t.name === 'endObject') {
          depth--
          if (depth < 2) accounts = false
        }
      }
      return found
    } finally {
      source.destroy()
    }
  } catch {
    return false
  }
}
async function ensureInstance(data, m, ram = 6144) {
  if (!Number.isInteger(ram) || ram < 4096 || ram > 16384) throw Error('메모리 설정 오류')
  const instance = path.join(data, 'instances/Bellorn')
  const game = path.join(instance, '.minecraft')
  await directory(game)
  const cfg = await target(instance, 'instance.cfg')
  const lines = cfg.info ? (await fs.readFile(cfg.file, 'utf8')).split(/\r?\n/) : []
  const fields = {
    name: '벨로른 연대기',
    InstanceType: 'OneSix',
    OverrideMemory: true,
    MinMemAlloc: 4096,
    MaxMemAlloc: ram,
    iconKey: 'bellorn',
  }
  const rest = lines.filter(
    (line) => line && line.trim() !== '[General]' && !Object.hasOwn(fields, line.split('=')[0]),
  )
  await write(
    instance,
    'instance.cfg',
    ['[General]', ...Object.entries(fields).map(([k, v]) => k + '=' + v), ...rest, ''].join('\n'),
  )
  await write(
    instance,
    'mmc-pack.json',
    JSON.stringify(
      {
        formatVersion: 1,
        components: [
          { uid: 'net.minecraft', version: '1.21.1', important: true },
          { uid: 'net.neoforged', version: '21.1.251', important: true },
        ],
      },
      null,
      2,
    ),
  )
  await write(data, 'icons/bellorn.png', await fs.readFile(path.join(__dirname, '../build/icon.png')))
  const servers = await target(game, 'servers.dat')
  const original = servers.info ? await fs.readFile(servers.file) : null
  const updated = updateServers(original, m.server.address)
  if (!original?.equals(updated)) await write(game, 'servers.dat', updated)
  return game
}
function launchArgs(manifest, auto, version) {
  if (gate(manifest, version)) throw Error('지금은 실행할 수 없습니다.')
  endpoint(manifest.server.address)
  return ['--launch', 'Bellorn', ...(auto ? ['--server', manifest.server.address] : [])]
}
function openPrism({ exe, data, customData }, args = []) {
  if (!exe) throw Error('Prism Launcher를 찾지 못했습니다.')
  const child = spawn(exe, customData ? ['--dir', data, ...args] : args, {
    detached: true,
    stdio: 'ignore',
    shell: false,
  })
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
function launch(prism, m, auto, version) {
  if (!prism.msa) throw Error('Microsoft 계정 로그인이 필요합니다.')
  return openPrism(prism, launchArgs(m, auto, version))
}
module.exports = { detect, hasMsaAccount, ensureInstance, launchArgs, openPrism, launch }
