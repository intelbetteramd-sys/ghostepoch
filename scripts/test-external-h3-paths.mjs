// Windows regression for mismatched loader/watcher paths through a temp alias.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

assert.equal(process.platform, 'win32', 'This regression requires Windows directory junctions')
const root = fileURLToPath(new URL('../', import.meta.url))
const bin = resolve(process.argv[2] ?? join(root, 'target/release/ghostepoch.exe'))
const base = mkdtempSync(join(realpathSync.native(tmpdir()), 'ghostepoch-h3-alias-'))
try {
  const physical = join(base, 'physical temp')
  const alias = join(base, 'aliased temp')
  mkdirSync(physical)
  symlinkSync(physical, alias, 'junction')
  const result = spawnSync(process.execPath, [join(root, 'scripts/test-external-h3.mjs'), bin], {
    cwd: root,
    env: { ...process.env, TMP: alias, TEMP: alias, TMPDIR: alias },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 360000
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `Aliased temp regression failed: ${result.stderr}`)
  assert.match(result.stdout, /External H3 regression: 4 checks passed/)
  console.log('PASS external H3: aliased Windows temp directory, all 4 cases')
} finally {
  // The junction and its destination are both within our disposable root.
  rmSync(base, { recursive: true, force: true, maxRetries: 3 })
}
