import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { Agent, get } from 'node:http'
import { availableParallelism, cpus, release, tmpdir, totalmem, type } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import {
  fixture,
  installDependencies,
  prepareServer,
  upstreamRevision,
  verifyUpstream
} from '../fixtures/axiom-cad/setup.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
if (args.includes('--help')) {
  console.log(
    'node scripts/measure-overhead.mjs [binary] [--smoke] [--journal-limit-bytes N] [--output report.json]'
  )
  process.exit(0)
}
const bin = resolve(
  args[0] && !args[0].startsWith('--')
    ? args.shift()
    : join(root, 'target/release', process.platform === 'win32' ? 'ghostepoch.exe' : 'ghostepoch')
)
let smoke = false
let output
let journalLimitBytes
while (args.length) {
  const flag = args.shift()
  if (flag === '--smoke') smoke = true
  else if (flag === '--journal-limit-bytes') {
    const raw = args.shift()
    journalLimitBytes = Number(raw)
    assert.ok(
      /^[0-9]+$/.test(raw ?? '') &&
        Number.isSafeInteger(journalLimitBytes) &&
        journalLimitBytes >= 4096,
      'Expected 4096..9007199254740991 decimal journal bytes'
    )
  } else if (flag === '--output' && args[0] && !args[0].startsWith('--'))
    output = resolve(args.shift())
  else throw Error(`Invalid benchmark option: ${flag}`)
}
output ??= join(root, 'artifacts', `overhead-${Date.now()}.json`)
assert.ok(!existsSync(output), 'Refusing to overwrite an existing report')
const config = smoke
  ? { pairs: 1, warmupMs: 100, phaseMs: 150, sustainedMs: 500, concurrency: 2 }
  : { pairs: 5, warmupMs: 500, phaseMs: 2000, sustainedMs: 60000, concurrency: 16 }
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
verifyUpstream()
const version = spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true })
assert.equal(version.status, 0, 'Build the Ghostepoch binary before benchmarking')
const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'ghostepoch benchmark-')))
// Check the resolved deletion target is the owned direct child of physical TEMP.
assert.equal(dirname(scratch), realpathSync.native(tmpdir()))
assert.ok(basename(scratch).startsWith('ghostepoch benchmark-'))
const baseEnv = { ...process.env, HOST: '127.0.0.1', PORT: '8080', HOT_HOOK_WATCH: 'true' }
// Measure explicit child flags rather than inherited preload/coverage hooks.
delete baseEnv.NODE_OPTIONS
delete baseEnv.NODE_V8_COVERAGE
delete baseEnv.NODE_DISABLE_COMPILE_CACHE
const report = {
  schemaVersion: 1,
  generatedUtc: new Date().toISOString(),
  smoke,
  config,
  environment: {
    platform: process.platform,
    arch: process.arch,
    os: type(),
    release: release(),
    cpu: cpus()[0]?.model.trim(),
    logicalCpus: cpus().length,
    availableParallelism: availableParallelism(),
    memoryMiB: Math.round(totalmem() / 1024 / 1024),
    node: process.versions.node
  },
  target: {
    project: 'wieslawsoltes/AxiomCAD',
    upstreamRevision,
    hotHook: '1.1.0',
    component: 'development HTTP server with explicitly added hot-hook integration',
    bodyBytes: statSync(join(fixture, 'upstream/index.html')).size
  },
  engine: { version: version.stdout.trim(), binarySha256: sha(bin) },
  journalLimitBytes: journalLimitBytes ?? 'binary default',
  sourceSha256: Object.fromEntries(
    [
      'scripts/measure-overhead.mjs',
      'fixtures/axiom-cad/benchmark-server.mjs',
      'fixtures/axiom-cad/setup.mjs',
      'fixtures/axiom-cad/package-lock.json',
      'src/main.rs',
      'src/observe.rs',
      'src/transport.rs',
      'adapter/observe.mjs'
    ].map((file) => [file, sha(join(root, file))])
  ),
  runs: []
}

function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b)
  assert.ok(sorted.length)
  const at = (p) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]
  return { min: sorted[0], median: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted.at(-1) }
}

function withTimeout(promise, ms, message) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(message)), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

async function run(mode, pair, sustained) {
  const observed = mode === 'observed'
  const name = `${sustained ? 'sustained' : pair}-${mode}`
  const owned = join(scratch, name)
  mkdirSync(owned)
  const work = join(owned, 'app')
  prepareServer(work)
  const control = join(owned, 'control')
  const journals = join(owned, 'events')
  mkdirSync(control)
  mkdirSync(journals)
  copyFileSync(join(fixture, 'benchmark-server.mjs'), join(work, 'benchmark-server.mjs'))
  const env = {
    ...baseEnv,
    TMP: journals,
    TEMP: journals,
    TMPDIR: journals,
    NODE_COMPILE_CACHE: join(owned, 'compile-cache'),
    GHOSTEPOCH_BENCH_CONTROL: control
  }
  const logs = ['stdout', 'stderr'].map((name) => join(owned, `${name}.txt`))
  const fds = logs.map((file) => openSync(file, 'w'))
  const began = performance.now()
  const child = spawn(
    observed ? bin : process.execPath,
    observed
      ? [
          'run',
          '--probe',
          '/index.html',
          ...(journalLimitBytes === undefined
            ? []
            : ['--journal-limit-bytes', String(journalLimitBytes)]),
          'benchmark-server.mjs'
        ]
      : ['--import', 'hot-hook/register', 'benchmark-server.mjs'],
    { cwd: work, env, stdio: ['ignore', ...fds], windowsHide: true }
  )
  for (const fd of fds) closeSync(fd)
  let exit
  let spawnError
  const exited = new Promise((resolve) => {
    child.once('error', (error) => {
      spawnError = error
      resolve()
    })
    child.once('exit', (code, signal) => {
      exit = { code, signal }
      resolve()
    })
  })
  const agent = new Agent({ keepAlive: true, maxSockets: config.concurrency })
  const expected = readFileSync(join(work, 'index.html'))
  let port
  let requests = 0
  let afterReload = 0
  let reloaded = false
  let journal
  let idleDeadline
  const alive = () => {
    if (spawnError) throw spawnError
    assert.equal(exit, undefined, `Benchmark target exited early: ${JSON.stringify(exit)}`)
  }
  const request = (path, header) =>
    new Promise((resolve, reject) => {
      const started = performance.now()
      const req = get({ hostname: '127.0.0.1', port, path, agent }, (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.once('error', reject)
        res.once('end', () => {
          const ms = performance.now() - started
          try {
            assert.equal(res.statusCode, 200)
            assert.equal(res.headers['content-type'], 'text/html; charset=utf-8')
            assert.deepEqual(Buffer.concat(chunks), expected)
            if (header) assert.equal(res.headers['cache-control'], header)
            requests++
            if (reloaded && path === '/') afterReload++
            resolve({ ms, cacheControl: res.headers['cache-control'] })
          } catch (error) {
            reject(error)
          }
        })
      })
      req.once('error', reject)
      req.setTimeout(10000, () => req.destroy(Error('Benchmark HTTP timeout')))
    })
  const snapshot = async () => {
    if (!observed) return { bytes: 0, sequence: null }
    for (let i = 0; i < 200; i++) {
      alive()
      const files = readdirSync(journals)
      assert.equal(files.length, 1)
      journal ??= join(journals, files[0])
      const bytes = statSync(journal).size
      assert.ok(bytes < 512 * 1024 * 1024, 'Benchmark journal safety limit (512 MiB) exceeded')
      const tail = Buffer.alloc(Math.min(bytes, 4096))
      const fd = openSync(journal, 'r')
      try {
        readSync(fd, tail, 0, tail.length, bytes - tail.length)
      } finally {
        closeSync(fd)
      }
      const lines = tail.toString().split('\n')
      const last = lines.at(-1) === '' ? JSON.parse(lines.at(-2)) : null
      if (last?.transport === 'event' && last.sequence === 2 * requests)
        return { bytes, sequence: last.sequence }
      await pause(10)
    }
    throw Error('Journal did not record every completed HTTP request')
  }
  const phase = async (label, durationMs) => {
    const before = await snapshot()
    const stdoutBefore = statSync(logs[0]).size
    const start = performance.now()
    const latencies = []
    const workers = Array.from({ length: config.concurrency }, async () => {
      do {
        const { ms } = await request('/', reloaded ? 'no-cache' : 'no-store')
        latencies.push(ms)
        assert.ok(latencies.length < 2000000, 'Benchmark sample safety limit exceeded')
      } while (performance.now() - start < durationMs)
    })
    await Promise.all(workers)
    const elapsedMs = performance.now() - start
    const after = await snapshot()
    return {
      label,
      requests: latencies.length,
      elapsedMs,
      requestsPerSecond: (latencies.length * 1000) / elapsedMs,
      latencyMs: distribution(latencies),
      journalBytes: after.bytes - before.bytes,
      journalBytesPerRequest: observed ? (after.bytes - before.bytes) / latencies.length : null,
      stdoutBytesAtBoundary: statSync(logs[0]).size - stdoutBefore
    }
  }
  try {
    while (!existsSync(join(control, 'ready.json'))) {
      alive()
      assert.ok(performance.now() - began < 20000, 'Benchmark startup timeout')
      await pause(5)
    }
    const ready = JSON.parse(readFileSync(join(control, 'ready.json'), 'utf8'))
    port = ready.port
    assert.equal(
      ready.node,
      process.versions.node,
      'Both targets and client must use the same Node'
    )
    const physicalNode = realpathSync.native(ready.execPath)
    const clientNode = realpathSync.native(process.execPath)
    assert.equal(
      process.platform === 'win32' ? physicalNode.toLowerCase() : physicalNode,
      process.platform === 'win32' ? clientNode.toLowerCase() : clientNode,
      'Ghostepoch resolved a different Node executable on PATH'
    )
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
    await request('/index.html', 'no-store')
    const startupMs = performance.now() - began
    const phases = []
    if (!sustained) {
      await phase('warmup-stable', config.warmupMs)
      phases.push(await phase('stable', config.phaseMs))
    }
    await pause(250)
    const source = readFileSync(join(work, 'serve.mjs'), 'utf8')
    const changed = source.replace("'Cache-Control':'no-store'", "'Cache-Control':'no-cache'")
    assert.notEqual(changed, source)
    writeFileSync(join(work, 'serve.mjs'), changed)
    let current
    for (let i = 0; i < 100; i++) {
      await pause(75)
      current = (await request('/index.html')).cacheControl
      if (current === 'no-cache') break
      assert.equal(current, 'no-store')
      if (i === 20) writeFileSync(join(work, 'serve.mjs'), changed)
    }
    assert.equal(current, 'no-cache', 'Actual HTTP header did not reload')
    reloaded = true
    await phase('warmup-reloaded', config.warmupMs)
    // Sample file size periodically, outside the per-request path, to stop at
    // an explicit disk cap rather than silently truncating valid observations.
    let capError
    idleDeadline = setInterval(() => {
      try {
        alive()
        if (journal && statSync(journal).size >= 512 * 1024 * 1024) {
          throw Error('Benchmark journal safety limit (512 MiB) exceeded')
        }
      } catch (error) {
        capError = error
        agent.destroy()
      }
    }, 1000)
    phases.push(
      await phase(
        sustained ? 'sustained-reloaded' : 'reloaded',
        sustained ? config.sustainedMs : config.phaseMs
      )
    )
    if (capError) throw capError
    clearInterval(idleDeadline)
    const finalJournal = await snapshot()
    agent.destroy()
    const stop = performance.now()
    writeFileSync(join(control, 'stop'), '')
    await withTimeout(exited, 20000, 'Benchmark shutdown timeout')
    assert.deepEqual(exit, { code: 0, signal: null }, `Target failed: ${JSON.stringify(exit)}`)
    const shutdownMs = performance.now() - stop
    assert.deepEqual(readdirSync(journals), [], 'Journal was not cleaned after normal exit')
    const stdout = readFileSync(logs[0], 'utf8')
    if (observed) {
      assert.match(stdout, /^\s*BASELINE\s+.*serve\.mjs:30 /m)
      assert.match(stdout, /^\s*RELOADED\s+.*serve\.mjs:30 /m)
      assert.ok(!/^\s*(STALE|UNKNOWN)\s+/m.test(stdout))
      const summary = stdout.match(
        /Summary\s+0 stale \/ (\d+) checked\s+\|\s+0 in flight\s+\|\s+0 incomplete/
      )
      assert.equal(
        Number(summary?.[1]),
        afterReload,
        'CLI did not compare every post-reload route request'
      )
      assert.equal((stdout.match(/^\s*CURRENT\s+/gm) ?? []).length, afterReload)
    }
    console.log(
      `PASS benchmark ${name}: ${requests} verified HTTP responses, normal exit and cleanup`
    )
    return {
      mode,
      pair,
      sustained,
      startupMs,
      phases,
      totalHttpRequests: requests,
      observedCurrent: observed ? afterReload : null,
      finalJournalBytesBeforeShutdown: finalJournal.bytes,
      journalEventsBeforeShutdown: finalJournal.sequence,
      shutdownMs,
      stdoutBytes: statSync(logs[0]).size,
      stderrBytes: statSync(logs[1]).size,
      exitCode: exit.code
    }
  } finally {
    clearInterval(idleDeadline)
    agent.destroy()
    if (!exit && !spawnError) {
      writeFileSync(join(control, 'stop'), '')
      await withTimeout(exited, 5000, 'Benchmark recovery timeout').catch(() => {})
      if (!exit) {
        child.kill()
        await exited
      }
    }
  }
}

try {
  installDependencies(scratch, baseEnv)
  for (let pair = 1; pair <= config.pairs; pair++) {
    for (const mode of pair % 2 ? ['node-only', 'observed'] : ['observed', 'node-only']) {
      report.runs.push(await run(mode, pair, false))
    }
  }
  for (const mode of ['observed', 'node-only']) report.runs.push(await run(mode, null, true))
  report.summary = Object.fromEntries(
    ['node-only', 'observed'].map((mode) => {
      const samples = report.runs.filter((run) => run.mode === mode && !run.sustained)
      return [
        mode,
        {
          startupMs: distribution(samples.map((run) => run.startupMs)),
          phases: Object.fromEntries(
            ['stable', 'reloaded'].map((label) => [
              label,
              {
                requestsPerSecond: distribution(
                  samples.map((run) => run.phases.find((p) => p.label === label).requestsPerSecond)
                ),
                latencyP95Ms: distribution(
                  samples.map((run) => run.phases.find((p) => p.label === label).latencyMs.p95)
                )
              }
            ])
          )
        }
      ]
    })
  )
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' })
  console.log(
    `Benchmark ${smoke ? 'smoke' : 'full'} PASS: ${report.runs.length} runs; report saved`
  )
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
