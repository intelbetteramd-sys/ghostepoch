import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const fixture = fileURLToPath(new URL('./', import.meta.url))
export const upstreamRevision = '817b75edfd330cb4346d941528928b7ef0c46eef'
export function verifyUpstream() {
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
}

export function prepareServer(work) {
  mkdirSync(work)
  copyFileSync(join(fixture, 'package.json'), join(work, 'package.json'))
  for (const file of ['LICENSE', 'index.html']) {
    copyFileSync(join(fixture, 'upstream', file), join(work, file))
  }
  const original = readFileSync(join(fixture, 'upstream/serve.mjs'), 'utf8')
  const listen = original.split('\n').filter((line) => line.startsWith('server.listen('))
  const signals = original.split('\n').filter((line) => line.startsWith('for (const signal of '))
  assert.equal(listen.length, 1)
  assert.equal(signals.length, 1)
  // Only delegate socket and process ownership; preserve the real handler.
  const adapted = original.replace(listen[0], 'export { server };').replace(signals[0], '')
  assert.equal(adapted.split('server.on(')[0], original.split('server.on(')[0])
  writeFileSync(join(work, 'serve.mjs'), adapted)
}

export function installDependencies(base, env) {
  for (const file of ['package.json', 'package-lock.json']) {
    copyFileSync(join(fixture, file), join(base, file))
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
  assert.equal(install.status, 0, `Axiom fixture npm ci failed: ${install.stderr}`)
}
