const semver = require('semver')
const { relative } = require('./safe')
const DEFAULT_URL = 'https://pub-a7aeb88e468a42c483d75830a03fa45c.r2.dev/manifest.json'
const protectedPaths = [
  'options.txt',
  'servers.dat',
  'config/plasmovoice/client.toml',
  'saves',
  'screenshots',
  'logs',
  'crash-reports',
]
const key = (s) => s.normalize('NFC').toLowerCase()
function url(value, local = true) {
  const u = new URL(value)
  if (
    u.username ||
    u.password ||
    !(
      u.protocol === 'https:' ||
      (local && u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
    )
  )
    throw Error('HTTPS 또는 로컬 HTTP 주소만 지원합니다.')
  return u
}
async function request(address, signal) {
  let current = url(address)
  for (let i = 0; i < 9; i++) {
    signal?.throwIfAborted()
    const res = await fetch(current, {
      redirect: 'manual',
      signal,
      headers: { 'accept-encoding': 'identity' },
    })
    if (res.status === 200) return res.body
    await res.body?.cancel()
    if (![301, 302, 303, 307, 308].includes(res.status) || !res.headers.has('location'))
      throw Error('다운로드 오류 HTTP ' + res.status)
    current = url(new URL(res.headers.get('location'), current), current.protocol === 'http:')
  }
  throw Error('리디렉션 한도 초과')
}
function endpoint(address) {
  const match = /^(\[[a-fA-F0-9:]+\]|[a-zA-Z0-9][a-zA-Z0-9.-]*)(?::([0-9]{1,5}))?$/.exec(address)
  if (!match || !address || typeof address !== 'string') throw Error('서버 주소 오류')
  const port = Number(match[2] || 25565)
  if (port < 1 || port > 65535) throw Error('서버 포트 오류')
  return { host: match[1].replace(/[[\]]/g, ''), port }
}
function managed(name) {
  if (/^\.bellorn-/i.test(relative(name))) throw Error('예약된 경로')
  return name
}
function index(m) {
  if (
    m.schemaVersion !== 1 ||
    m.minecraft !== '1.21.1' ||
    m.neoforge !== '21.1.251' ||
    m.java !== 21 ||
    !semver.valid(m.launcher?.minVersion) ||
    !semver.valid(m.launcher?.latestVersion) ||
    typeof m.packVersion !== 'string' ||
    typeof m.notice?.blockLaunch !== 'boolean' ||
    typeof m.notice.title !== 'string' ||
    typeof m.notice.body !== 'string' ||
    ![m.preservedUserPaths, m.files, m.bundles].every(Array.isArray)
  )
    throw Error('지원하지 않는 배포 정보입니다.')
  endpoint(m.server.address)
  url(m.launcher.downloadUrl, false)
  const keep = [...protectedPaths, ...m.preservedUserPaths.map(managed)].map(key)
  const preserved = (name) => keep.some((p) => key(name) === p || key(name).startsWith(p + '/'))
  const paths = new Set(),
    dirs = new Set()
  function check(f) {
    if (
      !Number.isSafeInteger(f.size) ||
      f.size < 0 ||
      typeof f.sha512 !== 'string' ||
      !/^[a-f0-9]{128}$/i.test(f.sha512)
    )
      throw Error('배포 파일 크기 또는 SHA-512 오류')
  }
  function register(f, prefix) {
    check(f)
    const name = managed(prefix + relative(f.path)),
      id = key(name)
    if (paths.has(id) || dirs.has(id)) throw Error('중복 파일 경로')
    paths.add(id)
    for (let pos = id.indexOf('/'); pos !== -1; pos = id.indexOf('/', pos + 1)) {
      const dir = id.slice(0, pos)
      if (paths.has(dir)) throw Error('파일 경로 충돌')
      dirs.add(dir)
    }
    return { ...f, name, keep: preserved(name) }
  }
  const jobs = []
  for (const f of m.files) {
    url(f.url)
    jobs.push({ source: f, entries: [register(f, '')] })
  }
  for (const b of m.bundles) {
    check(b)
    url(b.url)
    relative(b.filename)
    const prefix = b.extractTo === '.' ? '' : managed(b.extractTo) + '/'
    jobs.push({ source: b, zip: true, entries: b.entries.map((f) => register(f, prefix)) })
  }
  return { jobs, paths, preserved }
}
async function getManifest(address = DEFAULT_URL, signal) {
  const body = await request(
    address,
    AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]),
  )
  const chunks = []
  let n = 0
  for await (const c of body) {
    if ((n += c.length) > 32 * 1024 * 1024) throw Error('배포 정보 크기 초과')
    chunks.push(c)
  }
  const m = JSON.parse(Buffer.concat(chunks).toString())
  const { jobs } = index(m)
  if (url(address).protocol === 'https:') for (const job of jobs) url(job.source.url, false)
  return m
}
function gate(m, version) {
  return semver.lt(version, m.launcher.minVersion)
    ? 'upgrade'
    : m.notice.blockLaunch
      ? 'maintenance'
      : null
}
module.exports = { getManifest, index, key, managed, endpoint, url, request, DEFAULT_URL, gate }
