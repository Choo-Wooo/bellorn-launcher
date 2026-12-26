const os = require('node:os')
const fs = require('node:fs/promises')
const path = require('node:path')
const { target, directory } = require('./safe')
function mask(s) {
  return s
    .replaceAll(os.homedir(), '~')
    .replace(/([\\/](?:Users|home)[\\/])[^\\/\s]+/gi, '$1***')
    .replace(/\b(\d{1,3}\.\d{1,3})\.\d{1,3}\.\d{1,3}\b/g, '$1.*.*')
    .replace(/(?:[0-9a-f]{0,4}:){3,}[0-9a-f:]*/gi, '[IPv6]')
    .replace(
      /(?:bearer\b|authorization\b|token\b|password\b|secret\b|sessionid\b|api[_-]?key\b|--accessToken\b|xbl3\.0)[^\r\n]*/gi,
      '[비공개]',
    )
    .replace(/[a-zA-Z0-9_+=/-]{32,}/g, '[비공개]')
}
async function countFiles(dir) {
  let n = 0
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue
    if (entry.isFile()) n++
    if (entry.isDirectory()) n += await countFiles(path.join(dir, entry.name))
  }
  return n
}
async function diagnostics(version, pack, prism, events) {
  const lines = [
    'OS ' + os.platform() + ' ' + os.release() + ' ' + os.arch(),
    'Launcher ' + version,
    'Pack ' + (pack || '-'),
    'Prism ' + Boolean(prism.exe),
  ]
  try {
    const n = (await directory(prism.game, false)) ? await countFiles(prism.game) : 0
    lines.push('Files ' + n)
    const { file, info } = await target(prism.game, 'logs/latest.log')
    if (info) {
      const handle = await fs.open(file, 'r')
      try {
        const size = Math.min(info.size, 256 * 1024)
        const { buffer } = await handle.read(Buffer.alloc(size), 0, size, info.size - size)
        lines.push(...buffer.toString().trimEnd().split(/\r?\n/).slice(-80))
      } finally {
        await handle.close()
      }
    }
  } catch {
    lines.push('게임 로그를 읽을 수 없습니다.')
  }
  return mask([...lines, ...events.slice(-80)].join('\n'))
}
module.exports = { diagnostics, mask }
