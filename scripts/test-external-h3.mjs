// An existing application's response helper is outside the direct-writer scope.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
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
const fixture = join(root, 'fixtures/tracking-pixel-server')
const bin = resolve(
  process.argv[2] ??
    join(root, 'target/release', process.platform === 'win32' ? 'ghostepoch.exe' : 'ghostepoch')
)
const hashes = {
  'src/index.ts': 'a8e98f1e63ffee09463d11b3db2f63bb0d942652f49aa2d7357ed5a338f636bc',
  'src/pixel.ts': '15ccf0a1623e41b8adf2a6eed870dca31381ef2354ff3e4069de062f052920e9',
  LICENSE: '844cfb6d6654fd135074a7bd81217209b7b2c4618f9510218608f4d1bbac4461'
}
for (const [file, hash] of Object.entries(hashes)) {
  const actual = createHash('sha256')
    .update(readFileSync(join(fixture, 'upstream', file)))
    .digest('hex')
  assert.equal(actual, hash, `Upstream fixture changed: ${file}`)
}

// Old hot-hook keys its module graph differently from watcher notifications
// when Windows TEMP uses an 8.3 alias or junction. Start from the physical path.
const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'ghostepoch external H3-')))
const journals = join(scratch, 'events')
mkdirSync(journals)
const env = {
  ...process.env,
  TMP: journals,
  TEMP: journals,
  TMPDIR: journals,
  NODE_COMPILE_CACHE: join(scratch, 'node-compile-cache'),
  HOT_HOOK_WATCH: 'true'
}
let passed = 0

function prepare(base, version, mode) {
  const work = join(base, mode)
  mkdirSync(work)
  cpSync(join(fixture, 'upstream/src'), join(work, 'src'), { recursive: true })
  copyFileSync(join(fixture, `hot-hook-${version}/package.json`), join(work, 'package.json'))
  copyFileSync(join(fixture, 'upstream/LICENSE'), join(work, 'LICENSE'))
  copyFileSync(join(fixture, 'driver.mjs'), join(work, 'driver.mjs'))
  const path = join(work, 'src/index.ts')
  const original = readFileSync(path, 'utf8')
  assert.ok(original.includes('const port = 7416'))
  assert.ok(original.includes('createServer(toNodeHandler(app)).listen(port, () => {'))
  const adapted = original
    .replace('const port = 7416', 'const port = 0')
    .replace(
      'createServer(toNodeHandler(app)).listen(port, () => {',
      "export const server = createServer(toNodeHandler(app)).listen(port, '127.0.0.1', () => {"
    )
  writeFileSync(path, adapted)
  return work
}

try {
  for (const version of ['0.4.0', '1.1.0']) {
    const base = join(scratch, `hot-hook-${version}`)
    mkdirSync(base)
    for (const file of ['package.json', 'package-lock.json']) {
      copyFileSync(join(fixture, `hot-hook-${version}`, file), join(base, file))
    }
    const flags = ['ci', '--ignore-scripts', '--no-audit', '--no-fund']
    const npm = process.env.npm_execpath
      ? [process.execPath, [process.env.npm_execpath, ...flags]]
      : process.platform === 'win32'
        ? ['cmd.exe', ['/D', '/C', 'npm.cmd', ...flags]]
        : ['npm', flags]
    const install = spawnSync(npm[0], npm[1], {
      cwd: base,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 120000
    })
    if (install.error) throw install.error
    assert.equal(install.status, 0, `External fixture npm ci failed: ${install.stderr}`)

    for (const observed of [false, true]) {
      const mode = observed ? 'observed' : 'node-only'
      const work = prepare(base, version, mode)
      const args = observed
        ? ['run', '--probe', '/pixel', 'driver.mjs']
        : ['--import', 'hot-hook/register', 'driver.mjs']
      const result = spawnSync(observed ? bin : process.execPath, args, {
        cwd: work,
        env,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 25000
      })
      if (result.error) throw result.error
      assert.equal(result.status, observed ? 3 : 0, `${version}/${mode}: ${result.stderr}`)
      assert.ok(result.stdout.includes('EXTERNAL HTTP PASS: real content-type reload observed'))
      assert.deepEqual(readdirSync(journals), [], 'Observation journal was not cleaned up')
      if (observed) {
        assert.ok(!/^\s*(STALE|CURRENT|BASELINE|RELOADED)\b/m.test(result.stdout))
        const unknown = result.stdout.match(
          /^\s*UNKNOWN\s+#\d+ GET \/pixel no direct hot-hook writer$/gm
        )
        assert.ok((unknown?.length ?? 0) >= 3, 'Expected explicit unsupported-writer results')
        assert.match(
          result.stdout,
          /Summary\s+0 stale \/ 0 checked\s+\|\s+0 in flight\s+\|\s+[1-9][0-9]* incomplete/
        )
      }
      // The app logs synthetic tracking metadata; keep raw logs out of reports.
      console.log(
        `PASS external H3 / hot-hook ${version} / ${mode}: HTTP reload${observed ? ', UNKNOWN, CLI 3' : ', exit 0'}`
      )
      passed++
    }
  }
  console.log(`External H3 regression: ${passed} checks passed`)
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
