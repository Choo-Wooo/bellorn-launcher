const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { gzipSync } = require('node:zlib')
const { mock, temp, digest, zip, entry } = require('./mock')
const { planSync, runSync, repair } = require('../src/patcher')
const { getManifest, url, gate } = require('../src/manifest')
const { ensureInstance, hasMsaAccount, launchArgs } = require('../src/prism')
const { decode, updateServers } = require('../src/nbt')
const { pingServer, readVarInt } = require('../src/ping')
const { mask, diagnostics } = require('../src/diagnostics')

async function fixture(t) {
  const root = await temp(),
    env = await mock()
  t.after(async () => {
    env.close()
    await fs.rm(root, { recursive: true, force: true })
  })
  const game = path.join(root, 'instances/Bellorn/.minecraft')
  const at = (n) => path.join(game, n)
  const read = (n) => fs.readFile(at(n))
  const manifest = await getManifest(env.base + '/manifest.json')
  return { ...env, root, game, at, read, m: manifest }
}

test('첫 설치 · 302 리디렉션, 파일 3개와 ZIP의 모든 SHA-512 확인', async (t) => {
  const { m, hits, game, read } = await fixture(t)
  const plan = await planSync(game, m)
  assert.equal(plan.jobs.length, 4)
  assert.equal(
    plan.downloadBytes,
    [...m.files, ...m.bundles].reduce((sum, f) => sum + f.size, 0),
  )
  await runSync(game, m)
  for (const f of [...m.files, ...m.bundles[0].entries])
    assert.equal(digest(await read(f.path)), f.sha512)
  assert.equal(hits['/release/bundle'], 1)
  assert.equal(hits['/bundle'], 1)
  const after = await planSync(game, m)
  assert.equal(after.downloadBytes, 0)
  assert.equal(after.musicBytes, 8388608)
})

test('차분 · 변경 1개만 요청하고 음악 요청 0건', async (t) => {
  const { m, game, read, reset, hits, file } = await fixture(t)
  await runSync(game, m)
  reset()
  m.files[2] = file('mods/world.jar', Buffer.from('earth'))
  const plan = await runSync(game, m)
  assert.equal(plan.downloadBytes, 5)
  assert.equal(plan.skippedBytes >= 8388608, true)
  assert.equal(hits['/mods/chuchu-music-assets.jar'] || 0, 0)
  assert.deepEqual(hits, { '/release/mods/world.jar': 1, '/mods/world.jar': 1 })
  assert.equal(String(await read('mods/world.jar')), 'earth')
})

test('구버전 정리 · 보존 경로, 추가 모드 및 직접 교체한 모드 유지', async (t) => {
  const { m, game, read, at, file } = await fixture(t)
  await runSync(game, m)
  const paths = [
    'options.txt',
    'config/plasmovoice/client.toml',
    'mods/my.jar',
    'saves/world/level.dat',
    'mods/world.jar',
  ]
  for (const n of paths) {
    await fs.mkdir(path.dirname(at(n)), { recursive: true })
    await fs.writeFile(at(n), 'mine')
  }
  await fs.unlink(at('kubejs/assets/bellorn/map.txt'))
  m.files.splice(
    1,
    2,
    file('mods/chuchu-mounts-0.3.0.jar', Buffer.from('new')),
    file('options.txt', Buffer.from('default')),
  )
  await runSync(game, m)
  await assert.rejects(read('mods/chuchu-mounts-0.2.0.jar'), { code: 'ENOENT' })
  for (const n of paths) assert.equal(String(await read(n)), 'mine')
  assert.equal(String(await read('mods/chuchu-mounts-0.3.0.jar')), 'new')
})

test('복구 · 크기가 같은 변조 파일만 재다운로드', async (t) => {
  const { m, hits, game, at, read, reset } = await fixture(t)
  await runSync(game, m)
  reset()
  await fs.writeFile(at('mods/world.jar'), 'w0rld')
  await repair(game, m)
  assert.equal(String(await read('mods/world.jar')), 'world')
  assert.deepEqual(hits, { '/release/mods/world.jar': 1, '/mods/world.jar': 1 })
})

test('SHA-512 실패 · 3회 재시도 후 기존 파일 유지 및 임시 파일 정리', async (t) => {
  const { m, game, hits, at, read, reset, buffers } = await fixture(t)
  await runSync(game, m)
  reset()
  await fs.writeFile(at('mods/world.jar'), 'prior')
  buffers['/mods/world.jar'] = Buffer.from('wrong')
  await assert.rejects(runSync(game, m), /SHA-512/)
  assert.equal(hits['/mods/world.jar'], 4)
  assert.equal(String(await read('mods/world.jar')), 'prior')
  assert.ok(!(await fs.readdir(game)).some((p) => p.startsWith('.bellorn-stage')))
})

test('다운로드 도중 취소 · 부분 설치 방지', async (t) => {
  const { m, game, slow } = await fixture(t)
  slow.add('/mods/chuchu-music-assets.jar')
  const cancel = new AbortController()
  await assert.rejects(
    runSync(game, m, {
      signal: cancel.signal,
      onProgress: (p) => {
        if (p.bytes > 10000) cancel.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual(await fs.readdir(game), [])
})

test('ZIP 슬립 · 실제 ZIP 내부 ../evil.txt 경로 거부', async (t) => {
  const { m, game, buffers } = await fixture(t)
  const b = await zip({ 'xx/evil.txt': Buffer.of(7) })
  for (let p = b.indexOf('xx/evil.txt'); p !== -1; p = b.indexOf('xx/evil.txt'))
    b.write('../evil.txt', p)
  buffers['/bundle'] = b
  Object.assign(m.bundles[0], {
    size: b.length,
    sha512: digest(b),
    entries: [entry('xx/evil.txt', Buffer.of(7))],
  })
  m.files = []
  await assert.rejects(runSync(game, m), /invalid relative path|안전하지/)
  await assert.rejects(fs.stat(path.join(game, '../evil.txt')), { code: 'ENOENT' })
})
test('ZIP 심볼릭 링크와 엔트리 해시 변조 거부', async (t) => {
  const { m, game, buffers } = await fixture(t)
  m.files = []
  m.bundles[0].entries[0].sha512 = 'a'.repeat(128)
  await assert.rejects(runSync(game, m), /SHA-512/)
  const b = await zip({ foo: Buffer.of(7) }, 0o120777)
  buffers['/bundle'] = b
  Object.assign(m.bundles[0], {
    size: b.length,
    sha512: digest(b),
    entries: [entry('foo', Buffer.of(7))],
  })
  await assert.rejects(runSync(game, m), /ZIP 링크/)
})

test('절대 경로, 역슬래시, 대소문자 충돌, 보존 경로 이탈 거부', async (t) => {
  const { m, game } = await fixture(t)
  for (const n of [
    '../evil',
    'c:/windows',
    'NUL',
    'a\\..\\x',
    '/tmp/out',
    'mods/file:ads',
    'MODS/WORLD.JAR',
    '.bellorn-managed.json',
  ]) {
    m.files[0].path = n
    await assert.rejects(planSync(game, m))
  }
  m.files = []
  m.preservedUserPaths.push('../secret')
  await assert.rejects(planSync(game, m))
  assert.throws(() => url('http://example.org/manifest'))
  assert.throws(() => url('file:///etc/passwd'))
})
test('기존 파일 시스템 링크 및 조작된 관리 기록의 이탈 차단', async (t) => {
  const { m, root, game, at } = await fixture(t)
  await fs.mkdir(game, { recursive: true })
  await fs.symlink(root, at('mods'), 'junction')
  await assert.rejects(planSync(game, m), /심볼릭/)
  await fs.unlink(at('mods'))
  await fs.writeFile(
    at('.bellorn-managed.json'),
    JSON.stringify({ files: [{ path: '../instance.cfg', sha512: 'a'.repeat(128) }] }),
  )
  await assert.rejects(runSync(game, m), /안전하지/)
})

test('Prism · 전용 인스턴스, 아이콘, 메모리 및 기존 gzip NBT 서버 보존', async (t) => {
  const { root, m, game, at, read } = await fixture(t)
  await fs.mkdir(path.join(root, 'instances/Other'), { recursive: true })
  const other = path.join(root, 'instances/Other/instance.cfg')
  await fs.writeFile(other, 'other')
  assert.equal(await ensureInstance(root, m), game)
  const original = await read('servers.dat')
  assert.equal(decode(original).fields[0].value.items.length, 1)
  await fs.writeFile(at('servers.dat'), gzipSync(updateServers(original, 'localhost:1234', '다른 서버')))
  m.server.address = 'play.example.org:25565'
  await ensureInstance(root, m, 8192)
  const cfg = String(await read('../instance.cfg'))
  for (const field of [
    'name=벨로른 연대기',
    'InstanceType=OneSix',
    'OverrideMemory=true',
    'MaxMemAlloc=8192',
    'iconKey=bellorn',
  ])
    assert.ok(cfg.includes(field))
  assert.deepEqual(
    JSON.parse(await read('../mmc-pack.json')).components.map((c) => [c.uid, c.version]),
    [
      ['net.minecraft', '1.21.1'],
      ['net.neoforged', '21.1.251'],
    ],
  )
  assert.ok((await fs.stat(path.join(root, 'icons/bellorn.png'))).size > 1000)
  const nbt = decode(await read('servers.dat'))
  assert.equal(nbt.gzip, true)
  assert.deepEqual(
    nbt.fields[0].value.items.map((i) => Object.fromEntries(i.value.map((f) => [f.key, f.value]))),
    [
      { name: '벨로른 연대기', ip: m.server.address },
      { name: '다른 서버', ip: 'localhost:1234' },
    ],
  )
  assert.equal(await fs.readFile(other, 'utf8'), 'other')
})
test('MSA · 계정 목록의 type만 판별하고 원본 보존', async (t) => {
  const { root } = await fixture(t)
  assert.equal(await hasMsaAccount(root), false)
  const f = path.join(root, 'accounts.json')
  for (const type of ['offline', 'msa', 'MSA']) {
    const content = JSON.stringify({
      accounts: [{ active: true, entitlement: { canPlayMinecraft: true }, tokens: { type: 'MSA', token: 'fake' }, type }],
      formatVersion: 3,
    })
    await fs.writeFile(f, content)
    assert.equal(await hasMsaAccount(root), type.toLowerCase() === 'msa')
    assert.equal(await fs.readFile(f, 'utf8'), content)
  }
})
test('실행 인자 및 점검·최소 버전 차단', async (t) => {
  const { m } = await fixture(t)
  assert.deepEqual(launchArgs(m, true, '1.0.0'), ['--launch', 'Bellorn', '--server', m.server.address])
  assert.deepEqual(launchArgs(m, false, '1.0.0'), ['--launch', 'Bellorn'])
  assert.equal(gate(m, '0.9.9'), 'upgrade')
  assert.throws(() => launchArgs(m, true, '0.9.9'))
  m.notice.blockLaunch = true
  assert.throws(() => launchArgs(m, true, '1.0.0'))
})
test('실제 TCP · 프로토콜 767 및 분할된 SLP 응답', async (t) => {
  const { m, status } = await fixture(t)
  const res = await pingServer(m.server.address)
  assert.equal(res.online, true)
  assert.equal(res.motd, '벨로른 연대기')
  assert.equal(res.playersOnline, 12)
  assert.equal(res.playersMax, 30)
  assert.ok(res.latencyMs >= 0)
  assert.equal(readVarInt(status(), 2).n, 767)
})
test('진단 · 경로, 토큰, IP 마스킹 및 최신 80줄', async (t) => {
  const { game, at } = await fixture(t)
  await fs.mkdir(at('logs'), { recursive: true })
  await fs.writeFile(
    at('logs/latest.log'),
    Array.from({ length: 101 }, (_, i) => 'line-' + i).join('\n'),
  )
  const report = await diagnostics('1', '2', { game, exe: 'ok' }, [
    '/Users/test/player 100.117.24.108 accessToken=notReal',
  ])
  assert.match(report, /Files 1/)
  assert.match(report, /line-100/)
  assert.doesNotMatch(report, /line-20\b|notReal|24\.108|test\/player/)
  assert.doesNotMatch(mask('C:\\Users\\Alice\\foo Bearer xxxxx'), /Alice|xxxxx/)
})

test('동시 다운로드 상한 · 느린 전송 9건 중 최대 4개', async (t) => {
  const { m, game, slow, file, peak } = await fixture(t)
  m.files = Array.from({ length: 9 }, (_, i) => file('mods/slow-' + i + '.jar', Buffer.alloc(262144, i)))
  m.bundles = []
  for (const f of m.files) slow.add('/' + f.path)
  await runSync(game, m)
  assert.equal(peak(), 4)
})
test('extractTo 하위 폴더 설치 및 상위 경로 거부', async (t) => {
  const { m, game, read } = await fixture(t)
  m.files = []
  m.bundles[0].extractTo = 'overrides'
  await runSync(game, m)
  assert.equal(String(await read('overrides/kubejs/assets/bellorn/map.txt')), '왕도')
  m.bundles[0].extractTo = '../outside'
  await assert.rejects(planSync(game, m), /안전하지/)
})
