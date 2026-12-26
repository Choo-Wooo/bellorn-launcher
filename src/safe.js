const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

function relative(name) {
  if (
    typeof name !== 'string' ||
    name
      .split('/')
      .some(
        (s) =>
          !s ||
          /[<>:"\\|?*\x00-\x1f]/.test(s) ||
          /[. ]$/.test(s) ||
          /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i.test(s),
      )
  )
    throw Error('안전하지 않은 파일 경로')
  return name
}
async function stat(file) {
  try {
    const s = await fs.lstat(file)
    if (s.isSymbolicLink()) throw Error('심볼릭 링크는 사용할 수 없습니다.')
    return s
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}
async function directory(dir, create = true) {
  const absolute = path.resolve(dir)
  let parent = path.parse(absolute).root
  for (const part of absolute.slice(parent.length).split(path.sep).filter(Boolean)) {
    parent = path.join(parent, part)
    let s = await stat(parent)
    if (!s && create) {
      await fs.mkdir(parent).catch((e) => {
        if (e.code !== 'EEXIST') throw e
      })
      s = await stat(parent)
    }
    if (!s) return false
    if (!s.isDirectory()) throw Error('폴더 경로 오류')
  }
  return true
}
async function target(root, name, create = false) {
  const file = path.join(root, relative(name))
  const exists = await directory(path.dirname(file), create)
  const info = exists ? await stat(file) : null
  if (info && !info.isFile()) throw Error('일반 파일만 지원합니다.')
  return { file, info }
}
async function write(root, name, data) {
  const { file } = await target(root, name, true)
  const tmp = file + '.' + randomUUID() + '.part'
  try {
    await fs.writeFile(tmp, data, { flag: 'wx', mode: 0o600 })
    await target(root, name)
    await fs.rename(tmp, file)
  } finally {
    await fs.rm(tmp, { force: true })
  }
}
module.exports = { relative, stat, directory, target, write }
