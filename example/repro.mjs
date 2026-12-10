// Pure Node reproduction. No Ghostepoch observer, Rust, or Inspector is required.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))

function prepare(dir, mode) {
  assert.match(dir, /^\.scenario-[\p{L}\d _-]+$/u)
  assert.deepEqual(readdirSync(dir), [])
  assert.ok(['stock', 'patched'].includes(mode))
  for (const file of ['package.json', 'drive.mjs']) copyFileSync(file, join(dir, file))
  cpSync('src', join(dir, 'src'), { recursive: true })
  const local = join(dir, 'node_modules', 'hot-hook')
  mkdirSync(join(dir, 'node_modules'))
  cpSync('node_modules/hot-hook', local, { recursive: true, dereference: true })
  const file = join(local, 'build/src/hot.js')
  const source = readFileSync(file, 'utf8')
  const key = 'this.#disposeCallbacks.set(new URL(url).pathname, callback);'
  assert.ok(source.includes(key), 'Expected hot-hook 1.1.0')
  if (mode === 'patched') {
    const fixed = source.replace(key, 'this.#disposeCallbacks.set(fileURLToPath(url), callback);')
    writeFileSync(file, "import { fileURLToPath } from 'node:url';\n" + fixed)
  }
}

if (process.argv[2] === '--prepare') {
  prepare(process.argv[3], process.argv[4])
} else {
  const dir = mkdtempSync('.scenario-with space-')
  for (const [mode, price] of [
    ['stock', '10'],
    ['patched', '15']
  ]) {
    if (mode === 'patched') mkdirSync(dir)
    try {
      prepare(dir, mode)
      console.log(mode, dir)
      const child = spawnSync(
        process.execPath,
        ['--import', 'hot-hook/register', 'drive.mjs', price],
        {
          cwd: dir,
          stdio: 'inherit',
          env: { ...process.env, PORT: '0', HOT_HOOK_WATCH: 'true' },
          timeout: 20000
        }
      )
      if (child.error) throw child.error
      assert.equal(child.status, 0)
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
