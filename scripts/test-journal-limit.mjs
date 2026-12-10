// Real HTTP regressions for the rebuilt CLI's bounded observation journal.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  fixture,
  installDependencies,
  prepareServer,
  verifyUpstream
} from '../fixtures/axiom-cad/setup.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const legacyControl = process.argv.includes('--legacy-control')
const closedGuardOnly = process.argv.includes('--closed-guard-only')
const binaryArgument = process.argv.slice(2).find((arg) => !arg.startsWith('--'))
const bin = resolve(
  binaryArgument ??
    join(root, 'target/release', process.platform === 'win32' ? 'ghostepoch.exe' : 'ghostepoch')
)
const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'ghostepoch journal limit-')))
assert.equal(dirname(scratch), realpathSync.native(tmpdir()))
assert.ok(basename(scratch).startsWith('ghostepoch journal limit-'))
const baseEnv = { ...process.env, HOST: '127.0.0.1', PORT: '8080', HOT_HOOK_WATCH: 'true' }
let passed = 0
let unrelated

// Test-only transport instrumentation. It neither creates observer events nor
// imposes a size limit. Each trace precedes the actual syscall, so an abrupt
// target kill cannot hide an oversized requested write. sizeBefore + requested
// is an upper bound, including when a real write is partial.
const preload = `
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const channel = process.env.GHOSTEPOCH_CHANNEL
process.env.TEST_JOURNAL = channel
const trace = process.env.TEST_TRACE
const open = fs.openSync
const write = fs.writeSync
const close = fs.closeSync
let channelFd
let faulted = false
const save = (record) => {
  const fd = open(trace, 'a')
  try { write(fd, JSON.stringify(record) + '\\n') } finally { close(fd) }
}
fs.openSync = function (path, ...args) {
  const fd = open(path, ...args)
  if (path === channel && args[0] === 'a') channelFd = fd
  return fd
}
fs.closeSync = function (fd) {
  if (fd === channelFd) channelFd = undefined
  return close(fd)
}
fs.writeSync = function (fd, buffer, offset, length, position) {
  if (fd !== channelFd) return write(fd, buffer, offset, length, position)
  let record
  if (offset === 0) {
    try { record = JSON.parse(buffer.toString()) } catch {}
  }
  const requested = process.env.TEST_FAULT === 'partial' ? Math.min(length, 7) : length
  save({ sizeBefore: fs.fstatSync(fd).size, requested, offset,
    transport: record?.transport, sequence: record?.sequence, reason: record?.reason })
  if (!faulted && record?.transport === (process.env.TEST_FAULT_ON ?? 'event') && process.env.TEST_FAULT !== 'partial'
      && process.env.TEST_FAULT) {
    faulted = true
    if (process.env.TEST_FAULT === 'partial-throw') {
      write(fd, buffer, offset, Math.min(7, length), position)
    }
    save({ fault: process.env.TEST_FAULT, actualSize: fs.fstatSync(fd).size,
      transport: record.transport, sequence: record.sequence, reason: record.reason })
    if (process.env.TEST_FAULT === 'zero') return 0
    throw Error('Injected journal syscall failure')
  }
  return write(fd, buffer, offset, requested, position)
}
syncBuiltinESMExports()
`

const driver = `
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer, get } from 'node:http'
import { setTimeout as pause } from 'node:timers/promises'
const mode = process.env.TEST_MODE
const budget = Number(process.env.TEST_BUDGET)
writeFileSync('child.pid', String(process.pid))
if (mode !== 'legacy') {
  assert.equal(process.env.GHOSTEPOCH_CHANNEL, undefined)
  assert.equal(process.env.GHOSTEPOCH_JOURNAL_LIMIT, undefined)
}
if (process.env.TEST_EXPECT_ARGS) {
  assert.deepEqual(process.argv.slice(2), JSON.parse(process.env.TEST_EXPECT_ARGS))
}
if (process.env.TEST_FAULT && process.env.TEST_FAULT !== 'partial') {
  process.on('uncaughtException', () => writeFileSync('caught-exception', 'caught'))
}
if (process.env.TEST_THROW_EXIT === 'true') {
  process.on('exit', () => { throw Error('Application exit hook threw') })
  setInterval(() => {}, 1000)
}
// Registered after the adapter's exit hook: normal completion includes END.
process.once('exit', () => {
  if (existsSync(process.env.TEST_JOURNAL)) copyFileSync(process.env.TEST_JOURNAL, 'normal-capture.events')
})
const deadline = setTimeout(() => {
  writeFileSync('deadline-fired', 'target did not stop in time')
  process.reallyExit(7)
}, 12000)
const expected = readFileSync('index.html')
let enterHeld
let releaseHeld
const heldEntered = new Promise((resolve) => (enterHeld = resolve))
const heldReleased = new Promise((resolve) => (releaseHeld = resolve))
const server = createServer({ maxHeaderSize: 131072 }, async (req, res) => {
  const handler = await import('./serve.mjs')
  if (req.url === '/held.html') {
    enterHeld()
    await heldReleased
  }
  handler.server.emit('request', req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const request = (path, header) => new Promise((resolve, reject) => {
  const req = get({ hostname: '127.0.0.1', port: server.address().port, path, agent: false }, (res) => {
    const chunks = []
    res.on('data', (chunk) => chunks.push(chunk))
    res.once('error', reject)
    res.once('end', () => {
      try {
        assert.equal(res.statusCode, 200)
        assert.deepEqual(Buffer.concat(chunks), expected)
        if (header) assert.equal(res.headers['cache-control'], header)
        resolve(res.headers['cache-control'])
      } catch (error) { reject(error) }
    })
  })
  req.once('error', reject)
  req.setTimeout(3000, () => req.destroy(Error('Test HTTP timeout')))
})
let verified = 0
const checked = async (path, header) => {
  const result = await request(path, header)
  writeFileSync('verified.tmp', JSON.stringify({ count: ++verified }))
  renameSync('verified.tmp', 'verified.json')
  return result
}
const reload = async () => {
  const previousServer = (await import('./serve.mjs')).server
  await pause(250)
  const source = readFileSync('serve.mjs', 'utf8')
  const changed = source.replace("'Cache-Control':'no-store'", "'Cache-Control':'no-cache'")
  assert.notEqual(changed, source)
  writeFileSync('serve.mjs', changed)
  let currentServer = previousServer
  // Waiting for loader identity consumes no HTTP observation budget. A single
  // subsequent real probe must prove the changed header over the network.
  for (let i = 0; i < 100; i++) {
    await pause(75)
    currentServer = (await import('./serve.mjs')).server
    if (currentServer !== previousServer) break
    if (i === 20) writeFileSync('serve.mjs', changed)
  }
  assert.notEqual(currentServer, previousServer, 'The watcher did not replace the real module')
  assert.equal(await checked('/index.html'), 'no-cache')
  writeFileSync('reloaded', 'actual new header observed over HTTP')
}
const finish = () => {
  clearTimeout(deadline)
  server.close()
  server.closeAllConnections()
  process.stdout.write('', () => process.exit(0))
}
try {
  await checked('/index.html', 'no-store')
  if (mode === 'legacy') {
    for (let i = 0; i < 40; i++) await checked('/', 'no-store')
    finish()
  } else if (mode.startsWith('boundary-') || mode.startsWith('wire-')) {
    await reload()
    await pause(20)
    const bytes = readFileSync(process.env.TEST_JOURNAL)
    const records = bytes.toString().trimEnd().split('\\n').map((line) => JSON.parse(line))
    const starts = records.filter((r) => r.payload?.event === 'start')
    const finishes = records.filter((r) => r.payload?.event === 'finish')
    assert.equal(starts.length, finishes.length)
    const start = structuredClone(starts.at(-1))
    const end = structuredClone(finishes.at(-1))
    const sequence = records.at(-1).sequence
    const id = Math.max(...starts.map((record) => record.payload.id)) + 1
    start.sequence = sequence + 1
    start.payload.id = id
    start.payload.path = '/x/../index.html'
    end.sequence = sequence + 2
    end.payload.id = id
    const wire = (record) => Buffer.byteLength(JSON.stringify(record) + '\\n')
    // Raw HTTP options.path preserves this valid dot-segment request target;
    // the upstream URL parser normalizes it and serves unchanged index.html.
    // Sizes come from real records, never injected into the observation channel.
    const targetWire = mode === 'wire-over' ? 65537 : 65536
    const padding = mode.startsWith('wire-') ? targetWire - wire(start)
      : budget - 128 - bytes.length - wire(start) - wire(end)
        + (mode === 'boundary-over' ? 1 : 0)
    assert.ok(padding > 0)
    if (mode.startsWith('wire-')) {
      assert.equal(wire(start) + padding, targetWire)
      writeFileSync('intended-wire-bytes', String(targetWire))
    }
    await checked('/' + 'x'.repeat(padding + 1) + '/../index.html', 'no-cache')
    finish()
  } else if (mode === 'large') {
    await checked('/' + 'x'.repeat(70000))
    finish()
  } else {
    let held
    if (mode === 'inflight' || mode === 'healthy') {
      held = checked('/held.html', 'no-store')
      held.catch(() => {})
      await heldEntered
      writeFileSync('held-entered', 'old request selected its module')
    }
    await reload()
    const count = mode === 'healthy' ? 3 : 200
    for (let i = 0; i < count; i++) await checked('/', 'no-cache')
    if (mode === 'healthy') {
      releaseHeld()
      await held
    }
    finish()
  }
} catch (error) {
  // Keep the owned target alive so the parent must handle the transport failure.
  // A bounded deadman exit prevents an orphan if the parent is itself broken.
  writeFileSync('driver-error.txt', error.message)
}
`

function parsedTrace(work) {
  const path = join(work, 'trace.jsonl')
  assert.ok(existsSync(path), 'Target never loaded the actual observation adapter')
  return readFileSync(path, 'utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line))
}

function assertUnrelated(journals) {
  assert.equal(readFileSync(join(journals, 'unrelated.events'), 'utf8'), 'leave this file alone\n')
  assert.doesNotThrow(() => process.kill(unrelated.pid, 0), 'Unrelated process was terminated')
  assert.deepEqual(readdirSync(journals), ['unrelated.events'], 'Owned journal was not cleaned')
}

function invoke(
  name,
  {
    mode = 'healthy',
    budget,
    fault = '',
    faultOn = 'event',
    extra = [],
    legacy = false,
    throwExit = false
  } = {}
) {
  const work = join(scratch, name)
  prepareServer(work)
  copyFileSync(join(fixture, 'upstream/index.html'), join(work, 'held.html'))
  writeFileSync(join(work, 'preload.mjs'), preload)
  writeFileSync(join(work, 'driver.mjs'), driver)
  const journals = join(work, 'journals')
  mkdirSync(journals)
  writeFileSync(join(journals, 'unrelated.events'), 'leave this file alone\n')
  const env = {
    ...baseEnv,
    TMP: journals,
    TEMP: journals,
    TMPDIR: journals,
    NODE_OPTIONS: `--import=${pathToFileURL(join(work, 'preload.mjs')).href}`,
    NODE_COMPILE_CACHE: join(work, 'compile-cache'),
    TEST_MODE: mode,
    TEST_FAULT: fault,
    TEST_FAULT_ON: faultOn,
    TEST_THROW_EXIT: String(throwExit),
    TEST_BUDGET: String(budget ?? 67108864),
    TEST_TRACE: join(work, 'trace.jsonl'),
    TEST_EXPECT_ARGS: JSON.stringify(extra)
  }
  const args = ['run', '--probe', '/index.html']
  if (budget !== undefined) args.push('--journal-limit-bytes', String(budget))
  args.push('driver.mjs', ...extra)
  let command = bin
  let actualArgs = args
  let legacyJournal
  if (legacy) {
    // Optional manual counterexample; ordinary CI needs no Git history.
    const source = execFileSync(
      'git',
      ['show', '7103ce00740441b00d8bc657aa9609f899285cef:adapter/observe.mjs'],
      { cwd: root }
    )
    const old = join(work, 'legacy-adapter.mjs')
    writeFileSync(old, source)
    legacyJournal = join(journals, 'legacy.events')
    writeFileSync(legacyJournal, '', { flag: 'wx' })
    env.GHOSTEPOCH_CHANNEL = legacyJournal
    env.GHOSTEPOCH_JOURNAL_LIMIT = String(budget)
    command = process.execPath
    actualArgs = [
      '--enable-source-maps',
      '--import',
      pathToFileURL(old).href,
      '--import',
      'hot-hook/register',
      'driver.mjs'
    ]
  }
  const result = spawnSync(command, actualArgs, {
    cwd: work,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
    maxBuffer: 1024 * 1024
  })
  if (result.error) throw result.error
  assert.equal(result.signal, null)
  assert.ok(!existsSync(join(work, 'deadline-fired')), 'Target survived until its deadman deadline')
  assert.ok(existsSync(join(work, 'child.pid')), `${name}: target did not start: ${result.stderr}`)
  const pid = Number(readFileSync(join(work, 'child.pid'), 'utf8'))
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'Owned target was not reaped')
  if (legacyJournal) rmSync(legacyJournal)
  assertUnrelated(journals)
  return { ...result, work, trace: parsedTrace(work) }
}

function successful(name, options) {
  const result = invoke(name, options)
  assert.equal(result.status, 0, `${name}: ${result.stdout}\n${result.stderr}`)
  assert.ok(!/^\s*(STALE|UNKNOWN)\s+/m.test(result.stdout))
  const bytes = readFileSync(join(result.work, 'normal-capture.events'))
  assert.ok(bytes.length <= (options.budget ?? 67108864))
  const records = bytes
    .toString()
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(records.at(-1).transport, 'end', 'Normal exit must retain its END marker')
  if (options.mode === 'boundary-fit' || options.mode === 'wire-fit') {
    if (options.mode === 'boundary-fit') {
      const dataBytes = result.trace.filter((r) => r.transport === 'end')[0].sizeBefore
      assert.equal(dataBytes, options.budget - 128, 'Boundary did not exactly fill ordinary budget')
    } else {
      const startSizes = records
        .filter((r) => r.payload?.event === 'start')
        .map((r) => Buffer.byteLength(JSON.stringify(r) + '\n'))
      assert.equal(
        Math.max(...startSizes),
        65536,
        'Largest real record must include exactly one newline'
      )
    }
    assert.match(
      result.stdout,
      /Summary\s+0 stale \/ 1 checked\s+\|\s+0 in flight\s+\|\s+0 incomplete/
    )
  } else {
    assert.match(
      result.stdout,
      /Summary\s+0 stale \/ 3 checked\s+\|\s+1 in flight\s+\|\s+0 incomplete/
    )
  }
  for (const record of result.trace) {
    if (record.requested !== undefined)
      assert.ok(record.sizeBefore + record.requested <= (options.budget ?? 67108864))
  }
  console.log(`PASS journal ${name}: normal completion, bounded bytes and cleanup`)
  passed++
}

function failed(name, options, expectedReason = 'limit') {
  const result = invoke(name, options)
  assert.equal(result.status, 2, `${name}: ${result.stdout}\n${result.stderr}`)
  assert.ok(
    !/Summary\s+\d+ stale/.test(result.stdout),
    'Failed evidence was presented as a completed comparison'
  )
  const budget = options.budget ?? 67108864
  for (const record of result.trace) {
    if (record.requested !== undefined) {
      assert.ok(
        record.sizeBefore + record.requested <= budget,
        `Oversized physical write: ${JSON.stringify(record)}`
      )
    }
  }
  if (options.fault && options.fault !== 'partial') {
    assert.match(result.stderr, /ghostepoch observer: cannot write observation channel/)
    if (!options.throwExit) {
      assert.ok(
        !existsSync(join(result.work, 'caught-exception')),
        'Application intercepted observer failure'
      )
    }
    const faultIndex = result.trace.findIndex((r) => r.fault === options.fault)
    assert.ok(faultIndex >= 0, 'Requested syscall fault never happened')
    const fault = result.trace[faultIndex]
    const target = options.faultOn ?? 'event'
    assert.equal(fault.transport, target)
    assert.ok(Number.isInteger(fault.actualSize) && fault.actualSize <= budget)
    assert.ok(
      !result.trace.slice(faultIndex + 1).some((r) => r.requested !== undefined),
      'Observer attempted further journal writes after the syscall failure'
    )
    const terminals = result.trace.filter(
      (r) => r.requested !== undefined && (r.transport === 'end' || r.transport === 'failure')
    )
    if (target === 'event')
      assert.deepEqual(terminals, [], 'Write failure appended a misleading terminal record')
    else {
      assert.equal(terminals.length, 1, 'Expected exactly one attempted target terminal record')
      assert.equal(terminals[0].transport, target)
      if (target === 'failure') assert.equal(terminals[0].reason, 'limit')
      if (target === 'end') {
        assert.match(result.stdout, /^\s*RELOADED\s+/m)
        assert.equal((result.stdout.match(/^\s*CURRENT\s+/gm) ?? []).length, 3)
        assert.equal((result.stdout.match(/^\s*IN FLIGHT\s+/gm) ?? []).length, 1)
      }
    }
  } else {
    assert.match(
      result.stderr,
      expectedReason === 'record'
        ? /observation record too large \(maximum 65536 bytes\)/
        : new RegExp(`observation journal limit reached \\(${budget} bytes\\)`)
    )
    const terminal = result.trace.find((r) => r.transport === 'failure')
    assert.ok(terminal, 'No actual terminal failure write occurred')
    assert.equal(terminal.reason, expectedReason)
    if (options.mode === 'wire-over') {
      assert.equal(readFileSync(join(result.work, 'intended-wire-bytes'), 'utf8'), '65537')
    }
    const priorEvents = result.trace.filter((r) => r.transport === 'event')
    assert.equal(terminal.sequence, priorEvents.at(-1)?.sequence ?? 0)
    assert.ok(
      !result.trace.some((r) => r.transport === 'end'),
      'Exhaustion produced a successful END'
    )
    const verified = JSON.parse(readFileSync(join(result.work, 'verified.json'), 'utf8')).count
    assert.ok(verified >= 1, 'No independently checked HTTP probe preceded exhaustion')
    if (options.mode === 'active' || options.mode === 'inflight') {
      assert.ok(
        existsSync(join(result.work, 'reloaded')),
        'Exhaustion preceded the real header reload'
      )
    }
    if (options.mode === 'inflight') assert.ok(existsSync(join(result.work, 'held-entered')))
  }
  console.log(`PASS journal ${name}: operational error, bounded writes, owned-child cleanup`)
  passed++
}

async function closedChannelReuse() {
  const work = join(scratch, 'closed-channel-fd-reuse')
  mkdirSync(work)
  copyFileSync(join(fixture, 'package.json'), join(work, 'package.json'))
  const journals = join(work, 'journals')
  mkdirSync(journals)
  writeFileSync(join(journals, 'unrelated.events'), 'leave this file alone\n')
  const marker = 'APPLICATION-OWNED EXIT LOG\n'
  // No transport monkeypatch in this case. After END closes the journal, the
  // application's exit hook opens its own file, naturally reusing the freed fd.
  // A throwing hook and uncaughtException handler resume the event loop. Only
  // an external client can reliably trigger new HTTP activity in that state.
  writeFileSync(
    join(work, 'driver.mjs'),
    `
import { openSync, renameSync, writeFileSync, writeSync } from 'node:fs'
import { createServer } from 'node:http'
writeFileSync('child.pid', String(process.pid))
const server = createServer((req, res) => {
  res.end('application response')
  setTimeout(() => process.reallyExit(0), 25)
})
setTimeout(() => {
  writeFileSync('deadline-fired', 'resumed target did not stop')
  process.reallyExit(7)
}, 4000)
process.on('uncaughtException', (error) => {
  if (error.message !== 'Application exit hook threw') process.reallyExit(8)
  writeFileSync('resumed.tmp', JSON.stringify({ port: server.address().port }))
  renameSync('resumed.tmp', 'resumed.json')
})
process.once('exit', () => {
  const fd = openSync('application-owned.log', 'w')
  writeSync(fd, ${JSON.stringify(marker)})
  throw Error('Application exit hook threw')
})
server.listen(0, '127.0.0.1', () => setTimeout(() => process.exit(0), 50))
`
  )
  const child = spawn(bin, ['run', '--probe', '/index.html', 'driver.mjs'], {
    cwd: work,
    env: {
      ...baseEnv,
      TMP: journals,
      TEMP: journals,
      TMPDIR: journals,
      NODE_OPTIONS: '',
      NODE_COMPILE_CACHE: join(work, 'compile-cache')
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })
  let exit
  let spawnError
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (bytes) => {
    stdout += bytes
  })
  child.stderr.on('data', (bytes) => {
    stderr += bytes
  })
  const exited = new Promise((resolve) => {
    child.once('error', (error) => {
      spawnError = error
      resolve()
    })
    child.once('exit', (code, signal) => {
      exit = { code, signal }
    })
    child.once('close', resolve)
  })
  let req
  try {
    const began = performance.now()
    while (!existsSync(join(work, 'resumed.json'))) {
      if (spawnError) throw spawnError
      assert.equal(exit, undefined, `Target did not resume after its exit hook: ${stderr}`)
      assert.ok(performance.now() - began < 15000, 'Resumed target startup timed out')
      await pause(5)
    }
    const { port } = JSON.parse(readFileSync(join(work, 'resumed.json'), 'utf8'))
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
    const response = new Promise((resolve) => {
      req = get({ hostname: '127.0.0.1', port, path: '/after-exit', agent: false }, (res) => {
        res.resume()
        res.once('end', resolve)
        res.once('error', resolve)
      })
      req.once('error', resolve)
      req.setTimeout(3000, () => req.destroy(Error('Resumed target HTTP timeout')))
    })
    await response
    while (exit === undefined && !spawnError) {
      assert.ok(performance.now() - began < 15000, 'Resumed target was not terminated')
      await pause(10)
    }
    if (spawnError) throw spawnError
    await exited
    const applicationLog = readFileSync(join(work, 'application-owned.log'), 'utf8')
    assert.equal(applicationLog, marker, 'Closed observer fd corrupted an application-owned file')
    assert.deepEqual(exit, { code: 2, signal: null }, `${stdout}\n${stderr}`)
    assert.match(stderr, /ghostepoch observer: cannot write observation channel/)
    assert.ok(
      !/Summary\s+\d+ stale/.test(stdout),
      'Resumed target was presented as a completed comparison'
    )
    assert.ok(!existsSync(join(work, 'deadline-fired')), 'Guard relied on the deadman exit')
    const pid = Number(readFileSync(join(work, 'child.pid'), 'utf8'))
    assert.throws(
      () => process.kill(pid, 0),
      { code: 'ESRCH' },
      'Resumed owned target was not reaped'
    )
    assertUnrelated(journals)
    console.log(
      'PASS journal closed-channel-fd-reuse: application file intact, forced error and owned cleanup'
    )
    passed++
  } finally {
    req?.destroy()
    if (exit === undefined && !spawnError) {
      // The target has its own native deadman. Allow it to stop before killing
      // only this runner's CLI if a broken parent nevertheless remains alive.
      await Promise.race([exited, pause(6000)])
      if (exit === undefined) {
        child.kill()
        await exited
      }
    }
  }
}

try {
  verifyUpstream()
  installDependencies(scratch, baseEnv)
  unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true
  })
  await new Promise((resolve, reject) => {
    unrelated.once('spawn', resolve)
    unrelated.once('error', reject)
  })
  if (legacyControl) {
    const result = invoke('legacy-control', { mode: 'legacy', budget: 4096, legacy: true })
    assert.equal(result.status, 0, result.stderr)
    const peak = Math.max(
      ...result.trace
        .filter((r) => r.requested !== undefined)
        .map((r) => r.sizeBefore + r.requested)
    )
    assert.ok(peak > 4096, 'The old adapter did not reproduce unbounded growth')
    assert.equal(JSON.parse(readFileSync(join(result.work, 'verified.json'), 'utf8')).count, 41)
    console.log(
      `Legacy adapter counterexample reproduced: 41 verified HTTP responses, ${peak} journal bytes > 4096`
    )
  } else if (closedGuardOnly) {
    await closedChannelReuse()
  } else {
    successful('default-success', { mode: 'healthy' })
    successful('custom-success', { mode: 'healthy', budget: 4096 })
    successful('max-safe-success', { mode: 'healthy', budget: 9007199254740991 })
    successful('application-arguments', {
      mode: 'healthy',
      extra: ['--journal-limit-bytes', '4096']
    })
    successful('exact-boundary', { mode: 'boundary-fit', budget: 16384 })
    failed('one-byte-over-boundary', { mode: 'boundary-over', budget: 16384 })
    successful('maximum-wire-record', { mode: 'wire-fit', budget: 262144 })
    failed('one-byte-over-wire-record', { mode: 'wire-over', budget: 262144 }, 'record')
    failed('active-http', { mode: 'active', budget: 8192 })
    failed('old-inflight', { mode: 'inflight', budget: 8192 })
    failed('partial-writes', { mode: 'active', budget: 8192, fault: 'partial' })
    failed('oversized-record', { mode: 'large', budget: 4096 }, 'record')
    for (const fault of ['throw', 'zero', 'partial-throw']) {
      failed(`write-${fault}`, { mode: 'active', budget: 4096, fault })
    }
    failed('write-failure-throwing-exit', {
      mode: 'active',
      budget: 4096,
      fault: 'throw',
      throwExit: true
    })
    failed('failure-notification-partial-throw', {
      mode: 'active',
      budget: 8192,
      fault: 'partial-throw',
      faultOn: 'failure',
      throwExit: true
    })
    failed('terminal-end-zero', { mode: 'healthy', budget: 4096, fault: 'zero', faultOn: 'end' })
    await closedChannelReuse()
    for (const invalid of ['0', '4095', '-1', '+4096', '1.5', '1e4', '9007199254740992', '4096x']) {
      const marker = join(scratch, 'must-not-launch.mjs')
      writeFileSync(marker, "throw Error('Target must not launch for invalid limit')\n")
      const result = spawnSync(
        bin,
        ['run', '--probe', '/index.html', '--journal-limit-bytes', invalid, marker],
        {
          env: baseEnv,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 10000
        }
      )
      assert.equal(result.status, 2, result.stderr)
      assert.match(result.stderr, /journal.limit|journal limit/i)
      assert.ok(!result.stderr.includes('Target must not launch'))
    }
    console.log('PASS journal invalid limit values: rejected before target launch')
    passed++
    console.log(`Journal limit regression: ${passed} checks passed`)
  }
} finally {
  if (unrelated && unrelated.exitCode === null) {
    unrelated.kill()
    await new Promise((resolve) => unrelated.once('exit', resolve))
  }
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
