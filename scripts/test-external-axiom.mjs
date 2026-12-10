import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const fixture = join(root, 'fixtures/axiom-cad')
const bin = resolve(
  process.argv[2] ??
    join(root, 'target/release', process.platform === 'win32' ? 'ghostepoch.exe' : 'ghostepoch')
)
console.log(
  `AxiomCAD integration / ${process.platform} ${process.arch} / Node ${process.versions.node}`
)
console.log('Upstream 817b75edfd330cb4346d941528928b7ef0c46eef / hot-hook 1.1.0')
for (const [file, hash] of Object.entries({
  'serve.mjs': '45924220def768afc9e73be6dc0356fa02138ab0a374eb2a0677556c6155218b',
  'index.html': '289213cff05b67995a56a56557bbe33ca05efb8256c5a413c2a045f5515a74aa',
  LICENSE: '4bda6b852000c8561f953baa19785337d6114f51d7d17ffab669ab1b90d4e932'
})) {
  assert.equal(
    createHash('sha256')
      .update(readFileSync(join(fixture, 'upstream', file)))
      .digest('hex'),
    hash,
    `Upstream fixture changed: ${file}`
  )
}
const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'ghostepoch external Axiom-')))
const journals = join(scratch, 'events')
mkdirSync(journals)
const env = {
  ...process.env,
  TMP: journals,
  TEMP: journals,
  TMPDIR: journals,
  NODE_COMPILE_CACHE: join(scratch, 'node-compile-cache'),
  HOT_HOOK_WATCH: 'true',
  HOST: '127.0.0.1',
  PORT: '8080'
}
try {
  for (const file of ['package.json', 'package-lock.json']) {
    copyFileSync(join(fixture, file), join(scratch, file))
  }
  const flags = ['ci', '--ignore-scripts', '--no-audit', '--no-fund']
  const npm = process.env.npm_execpath
    ? [process.execPath, [process.env.npm_execpath, ...flags]]
    : process.platform === 'win32'
      ? ['cmd.exe', ['/D', '/C', 'npm.cmd', ...flags]]
      : ['npm', flags]
  const install = spawnSync(npm[0], npm[1], {
    cwd: scratch,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000
  })
  if (install.error) throw install.error
  assert.equal(install.status, 0, `Axiom fixture npm ci failed: ${install.stderr}`)
  for (const observed of [false, true]) {
    const mode = observed ? 'observed' : 'node-only'
    const work = join(scratch, mode)
    mkdirSync(work)
    for (const file of ['package.json', 'driver.mjs']) {
      copyFileSync(join(fixture, file), join(work, file))
    }
    copyFileSync(join(fixture, 'upstream/LICENSE'), join(work, 'LICENSE'))
    const original = readFileSync(join(fixture, 'upstream/serve.mjs'), 'utf8')
    const listen = original.split('\n').filter((line) => line.startsWith('server.listen('))
    const signals = original.split('\n').filter((line) => line.startsWith('for (const signal of '))
    assert.equal(listen.length, 1)
    assert.equal(signals.length, 1)
    // Keep every byte of the request handler; only delegate process/socket
    // ownership to the dev driver so hot replacement does not rebind the port.
    const adapted = original.replace(listen[0], 'export { server };').replace(signals[0], '')
    assert.equal(adapted.split('server.on(')[0], original.split('server.on(')[0])
    writeFileSync(join(work, 'serve.mjs'), adapted)
    copyFileSync(join(fixture, 'upstream/index.html'), join(work, 'index.html'))
    writeFileSync(join(work, 'large.html'), Buffer.alloc(1024 * 1024, 65))
    const result = spawnSync(
      observed ? bin : process.execPath,
      observed
        ? ['run', '--probe', '/index.html', 'driver.mjs']
        : ['--import', 'hot-hook/register', 'driver.mjs'],
      { cwd: work, env, encoding: 'utf8', windowsHide: true, timeout: 25000 }
    )
    if (result.error) throw result.error
    assert.equal(result.status, 0, `${mode}: ${result.stdout}\n${result.stderr}`)
    assert.ok(result.stdout.includes('AXIOM HTTP PASS:'))
    assert.deepEqual(readdirSync(journals), [], 'Observation journal was not cleaned up')
    if (observed) {
      assert.match(result.stdout, /^\s*BASELINE\s+.*serve\.mjs:30 /m)
      assert.match(result.stdout, /^\s*RELOADED\s+.*serve\.mjs:30 /m)
      assert.equal(
        (result.stdout.match(/^\s*CURRENT\s+#\d+ GET \/\s+g\d+\s+serve\.mjs:30 /gm) ?? []).length,
        3
      )
      assert.equal(
        (
          result.stdout.match(
            /^\s*IN FLIGHT\s+#\d+ GET \/large\.html\s+began on g0, finished on g0 after reload$/gm
          ) ?? []
        ).length,
        1
      )
      assert.ok(!/^\s*(STALE|UNKNOWN)\s+/m.test(result.stdout))
      assert.match(
        result.stdout,
        /Summary\s+0 stale \/ 3 checked\s+\|\s+1 in flight\s+\|\s+0 incomplete/
      )
    }
    console.log(
      `PASS external AxiomCAD / ${mode}: HTTP reload, intact gated old 1 MiB response, exit 0`
    )
    if (observed)
      for (const line of result.stdout.split(/\r?\n/)) {
        // Publish actual observer output without hot-hook's absolute paths.
        if (/^\s*(BASELINE|RELOADED|CURRENT|IN FLIGHT|Summary)\s+/.test(line)) console.log(line)
      }
  }
  console.log('External AxiomCAD regression: 2 checks passed')
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
