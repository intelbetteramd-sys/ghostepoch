import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  fixture,
  installDependencies,
  prepareServer,
  upstreamRevision,
  verifyUpstream
} from '../fixtures/axiom-cad/setup.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const bin = resolve(
  process.argv[2] ??
    join(root, 'target/release', process.platform === 'win32' ? 'ghostepoch.exe' : 'ghostepoch')
)
console.log(
  `AxiomCAD integration / ${process.platform} ${process.arch} / Node ${process.versions.node}`
)
console.log(`Upstream ${upstreamRevision} / hot-hook 1.1.0`)
verifyUpstream()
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
  installDependencies(scratch, env)
  for (const observed of [false, true]) {
    const mode = observed ? 'observed' : 'node-only'
    const work = join(scratch, mode)
    prepareServer(work)
    copyFileSync(join(fixture, 'driver.mjs'), join(work, 'driver.mjs'))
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
