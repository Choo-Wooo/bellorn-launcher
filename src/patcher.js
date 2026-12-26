const path = require('node:path')
const fs = require('node:fs/promises')
const { createReadStream, createWriteStream } = require('node:fs')
const { createHash, randomUUID } = require('node:crypto')
const { pipeline } = require('node:stream/promises')
const { Transform } = require('node:stream')
const { setTimeout: delay } = require('node:timers/promises')
const yauzl = require('yauzl')
const { directory, target, relative, write } = require('./safe')
const { index, managed, key, request } = require('./manifest')
const record = '.bellorn-managed.json'

async function matches(file, f, signal) {
  const hash = createHash('sha512')
  for await (const buf of createReadStream(file, { signal })) hash.update(buf)
  return hash.digest('hex') === f.sha512.toLowerCase()
}
// Always hash on disk. There is deliberately no mtime-only shortcut for repair.
async function planSync(root, manifest, { signal } = {}) {
  const { jobs, paths, preserved } = index(manifest)
  const plan = {
    jobs: [],
    remove: [],
    tracked: [],
    downloadBytes: 0,
    skippedBytes: 0,
    musicBytes: 0,
    count: 0,
    protectedCount: 0,
  }
  for (const job of jobs) {
    const needed = []
    for (const f of job.entries) {
      signal?.throwIfAborted()
      const { file, info } = await target(root, f.name)
      if (!f.keep) plan.tracked.push({ path: f.name, sha512: f.sha512 })
      if (f.keep && info) {
        plan.protectedCount++
        continue
      }
      plan.count++
      if (info?.size === f.size && (await matches(file, f, signal))) {
        plan.skippedBytes += f.size
        if (job.source.group === 'music') plan.musicBytes += f.size
      } else needed.push(f)
    }
    if (needed.length) {
      plan.jobs.push({ ...job, needed })
      plan.downloadBytes += job.source.size
    }
  }
  const previous = await target(root, record)
  if (previous.info) {
    const state = JSON.parse(await fs.readFile(previous.file, 'utf8'))
    for (const old of state.files) {
      const name = managed(old.path)
      if (paths.has(key(name)) || preserved(name)) continue
      const { file, info } = await target(root, name)
      // User replacements at an old managed path become unmanaged.
      if (info && (await matches(file, old, signal))) plan.remove.push(old)
    }
  }
  return plan
}
async function verified(stream, dest, f, signal, onChunk) {
  const hash = createHash('sha512')
  let n = 0
  const meter = new Transform({
    transform(buf, enc, cb) {
      n += buf.length
      if (n > f.size) return cb(Error('파일 크기 초과'))
      hash.update(buf)
      onChunk?.(n)
      cb(null, buf)
    },
  })
  await pipeline(stream, meter, createWriteStream(dest, { flags: 'wx' }), { signal })
  if (n !== f.size || hash.digest('hex') !== f.sha512.toLowerCase())
    throw Error('SHA-512 검증 실패 · ' + (f.path || f.filename))
}
async function download(part, f, signal, onChunk) {
  for (let attempt = 0; attempt <= 3; attempt++) {
    const timeout = new AbortController()
    const combined = AbortSignal.any([signal, timeout.signal])
    let timer
    function reset() {
      clearTimeout(timer)
      timer = setTimeout(() => timeout.abort(), 45000)
    }
    try {
      reset()
      const stream = await request(f.url, combined)
      await verified(stream, part, f, combined, (n) => {
        reset()
        onChunk(n)
      })
      return
    } catch (error) {
      clearTimeout(timer)
      await fs.rm(part, { force: true })
      signal.throwIfAborted()
      if (attempt === 3) throw error
      onChunk(0)
      await delay(300 * 2 ** attempt, null, { signal })
    } finally {
      clearTimeout(timer)
    }
  }
}
async function extract(archive, job, stage, signal) {
  const zip = await yauzl.openPromise(archive, { strictFileNames: true })
  const remaining = new Map(job.entries.map((f) => [f.path, f]))
  try {
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted()
      const type = (entry.externalFileAttributes >>> 16) & 0xf000
      const dir = entry.fileName.endsWith('/')
      relative(dir ? entry.fileName.slice(0, -1) : entry.fileName)
      if (type !== 0 && type !== (dir ? 0x4000 : 0x8000)) throw Error('ZIP 링크 또는 특수 파일 거부')
      if (dir) continue
      const f = remaining.get(entry.fileName)
      if (!f || entry.uncompressedSize !== f.size) throw Error('ZIP 항목 불일치')
      remaining.delete(f.path)
      // Never use ZIP names for writes, including verified but preserved entries.
      const tmp = f.tmp || path.join(stage, randomUUID() + '.part')
      await verified(await zip.openReadStreamPromise(entry), tmp, f, signal)
      if (!f.tmp) await fs.unlink(tmp)
    }
    if (remaining.size) throw Error('ZIP 항목 누락')
  } finally {
    if (zip.isOpen) zip.close()
  }
}

async function runSync(root, manifest, { signal: external, onProgress = () => {} } = {}) {
  const stop = new AbortController()
  const signal = external ? AbortSignal.any([external, stop.signal]) : stop.signal
  const plan = await planSync(root, manifest, { signal })
  signal.throwIfAborted()
  await directory(root)
  const stage = await fs.mkdtemp(path.join(root, '.bellorn-stage-'))
  const { jobs, downloadBytes: total } = plan
  let cursor = 0,
    done = 0,
    bytes = 0
  const start = Date.now()
  function report(name) {
    onProgress({
      name,
      bytes,
      total,
      done,
      files: jobs.length,
      speed: (bytes * 1000) / Math.max(1, Date.now() - start),
    })
  }
  async function worker() {
    while (cursor < jobs.length) {
      signal.throwIfAborted()
      const job = jobs[cursor++]
      const name = job.source.path || job.source.filename
      const temp = () => path.join(stage, randomUUID() + '.part')
      for (const f of job.needed) f.tmp = temp()
      const part = job.zip ? temp() : job.needed[0].tmp
      let seen = 0
      await download(part, job.source, signal, (n) => {
        bytes += n - seen
        seen = n
        report(name)
      })
      if (job.zip) await extract(part, job, stage, signal)
      done++
      report(name)
    }
  }
  try {
    // Wait for all streams to close before deleting the staging directory on Windows.
    const workers = Array.from({ length: Math.min(4, jobs.length) }, worker)
    try {
      await Promise.all(workers)
    } catch (e) {
      stop.abort()
      await Promise.allSettled(workers)
      throw e
    }
    signal.throwIfAborted()
    // Commit starts only after the entire batch passes verification.
    for (const job of jobs)
      for (const f of job.needed) {
        const { file, info } = await target(root, f.name, true)
        if (!f.keep || !info) await fs.rename(f.tmp, file)
      }
    for (const old of plan.remove) {
      const { file, info } = await target(root, old.path)
      if (info && (await matches(file, old))) await fs.unlink(file)
    }
    await write(root, record, JSON.stringify({ packVersion: manifest.packVersion, files: plan.tracked }))
    return plan
  } finally {
    await fs.rm(stage, { recursive: true, force: true })
  }
}
const repair = (root, manifest, opts) => runSync(root, manifest, opts)
module.exports = { planSync, runSync, repair }
