import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { check, validBranch, validHeader } from './check-conventions.mjs'

test('the CLI validates the actual PR range, not just its latest commit', () => {
  const work = mkdtempSync(join(tmpdir(), 'ghostepoch-policy-'))
  const script = fileURLToPath(new URL('./check-conventions.mjs', import.meta.url))
  const eventPath = join(work, 'event.json')
  const git = (...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim()
  try {
    git('init', '-q', '--initial-branch=fix/10-policy-test')
    const commit = (title) => {
      git(
        '-c',
        'user.name=PolicyTest',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-q',
        '--allow-empty',
        '--allow-empty-message',
        '--cleanup=verbatim',
        '-m',
        title
      )
      return git('rev-parse', 'HEAD')
    }
    const base = commit('feat: add baseline')
    const invalid = commit('quick tweak')
    const head = commit('fix: validate inputs')
    const event = {
      pull_request: {
        base: { sha: base },
        head: { sha: head, ref: 'fix/10-policy-test' },
        title: 'fix: validate inputs',
        user: { login: 'contributor' }
      }
    }
    const run = () => {
      writeFileSync(eventPath, JSON.stringify(event))
      return spawnSync(process.execPath, [script], {
        cwd: work,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: eventPath }
      })
    }
    const rejected = run()
    assert.equal(rejected.status, 1)
    assert.ok(rejected.stderr.includes('quick tweak'))
    event.pull_request.base.sha = invalid
    assert.equal(run().status, 0)
    event.pull_request.title = 'not a conventional title'
    assert.equal(run().status, 1)
    event.pull_request.head.sha = 'HEAD; echo untrusted-input'
    assert.ok(run().stderr.includes('Invalid commit range'))
    event.pull_request.base.sha = head
    event.pull_request.head.sha = commit('fix: preserve whitespace ')
    event.pull_request.title = 'fix: preserve raw headers'
    assert.equal(run().status, 1, 'Git pretty-printed subjects must not hide trailing whitespace')
    event.pull_request.head.sha = commit('')
    assert.equal(run().status, 1, 'An empty commit message must not disappear from the range')
    event.pull_request.head.sha = commit('\nfix: hide a leading blank line')
    assert.equal(run().status, 1, 'A leading blank line must not be normalized away')
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('commit headers accept scopes and breaking markers, reject malformed or multiline subjects', () => {
  for (const value of [
    'fix: reject missing events',
    'ci(deps): update actions',
    'feat(cli)!: change output',
    'refactor!: change event format'
  ])
    assert.ok(validHeader(value), value)
  for (const value of [
    'update stuff',
    'Fix: reject events',
    'fix(): reject events',
    'fix: ',
    'fix:no space',
    'fix: valid\nfix: hidden',
    'fix: trailing ',
    'fix: ' + 'x'.repeat(96)
  ])
    assert.ok(!validHeader(value), value)
})

test('working branches require a positive issue number and kebab-case; only bots get the exception', () => {
  for (const value of [
    'feat/2-probe-options',
    'fix/1-event-channel',
    'ci/10-quality-gates',
    'docs/10-conventions'
  ])
    assert.ok(validBranch(value), value)
  for (const value of [
    'main',
    'feat/probe-options',
    'ci/quality-gates',
    'feature/10-test',
    'fix/0-invalid-issue',
    'fix/01-leading-zero',
    'fix/-1-negative-issue',
    'fix/1.5-fractional-issue',
    'fix/10',
    'fix/10-',
    'fix/10-Uppercase',
    'fix/10-has_underscore',
    'fix/10-double--dash',
    'fix/10-nested/name',
    'fix/10-a\n'
  ])
    assert.ok(!validBranch(value), value)
  assert.ok(validBranch('dependabot/npm_and_yarn/tooling-123', 'dependabot[bot]'))
  assert.ok(!validBranch('dependabot/npm_and_yarn/tooling-123', 'maintainer'))
})

test('PRs validate every commit and title; a valid squash title does not hide bad commits', () => {
  const context = {
    branchName: 'ci/10-quality-gates',
    title: 'ci: add checks',
    subjects: ['ci: add checks'],
    isPullRequest: true
  }
  assert.deepEqual(check(context), [])
  assert.equal(check({ ...context, subjects: ['ci: add checks', 'oops'] }).length, 1)
  assert.equal(check({ ...context, title: 'oops' }).length, 1)
  assert.equal(check({ ...context, subjects: [] }).length, 1)
  assert.equal(check({ ...context, branchName: 'main' }).length, 1)
  assert.deepEqual(check({ branchName: 'main', subjects: ['ci: add checks'] }), [])
})
