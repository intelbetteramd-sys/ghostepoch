// Red/green check for GE-101. From the project root, install the locked
// example dependencies first. Pass the binary that is being checked.
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const bin = process.argv[2]
  ? resolve(process.argv[2])
  : join(root, process.platform === 'win32' ? 'ghostepoch.exe' : 'ghostepoch')
const example = join(root, 'example')
if (!existsSync(bin)) throw Error('Provide the path to a built Ghostepoch binary')
if (!existsSync(join(example, 'node_modules/hot-hook/package.json'))) {
  throw Error('Run npm ci --ignore-scripts --prefix example in the project root first')
}
const work = mkdtempSync(join(example, '.scenario-stdout case-'))
try {
  copyFileSync(join(example, 'package.json'), join(work, 'package.json'))
  cpSync(join(example, 'src'), join(work, 'src'), { recursive: true })
  const code = readFileSync(join(example, 'drive.mjs'), 'utf8')
  const before = "  assert.equal(await request('/version'), 'price=10')"
  if (!code.includes(before)) throw Error('Unexpected driver layout')
  const edited = code.replace(before, "  process.stdout.write('partial-log')\n" + before)
  writeFileSync(join(work, 'drive.mjs'), edited)
  const result = spawnSync(bin, ['run', '--probe', '/version', 'drive.mjs', '10'], {
    cwd: work,
    encoding: 'utf8',
    timeout: 25000,
    env: { ...process.env, PORT: '0', HOT_HOOK_WATCH: 'true' }
  })
  if (result.error) throw result.error
  const out = result.stdout
  process.stdout.write(out)
  process.stderr.write(result.stderr)
  // The app intentionally exercises the stock hot-hook bug. An observed
  // stale reply makes the CLI exit with 1. Exit 2 means the tool itself failed.
  const valid =
    result.status === 1 &&
    out.includes('partial-log') &&
    !out.includes('@ghostepoch {') &&
    !out.includes('UNKNOWN') &&
    (out.match(/STALE\s+#\d+ GET \/quote/g) || []).length === 3 &&
    (out.match(/IN FLIGHT\s+#\d+ GET \/slow/g) || []).length === 1 &&
    out.includes('dispose calls = 0')
  console.log('GE-101 ' + (valid ? 'PASS' : 'FAIL') + ' | CLI exit ' + result.status)
  if (!valid) process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 3 })
}
