import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const types = 'build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test'
const header = new RegExp(`^(${types})(\\([a-z][a-z0-9-]*\\))?!?: \\S.*$`)
const branch =
  /^(build|chore|ci|docs|feat|fix|perf|refactor|test)\/[1-9][0-9]*-[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

export function validHeader(value) {
  return (
    typeof value === 'string' &&
    value.length <= 100 &&
    !/[\r\n]/.test(value) &&
    value === value.trim() &&
    header.test(value)
  )
}

export function validBranch(value, author = '') {
  if (
    typeof value !== 'string' ||
    value.length > 100 ||
    value !== value.trim() ||
    /[\r\n]/.test(value)
  )
    return false
  if (author === 'dependabot[bot]' && /^dependabot\/[a-zA-Z0-9._/-]+$/.test(value)) return true
  return branch.test(value)
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

export function check({ branchName, title, subjects, author = '', isPullRequest = false }) {
  const errors = []
  if (!(branchName === 'main' && !isPullRequest) && !validBranch(branchName, author)) {
    errors.push(
      `Invalid branch name: ${JSON.stringify(branchName)}. Use type/issue-number-short-kebab-case.`
    )
  }
  if (isPullRequest && !validHeader(title))
    errors.push('PR title must be a Conventional Commit header, at most 100 characters.')
  if (subjects.length === 0) errors.push('No commits found to validate.')
  for (const subject of subjects) {
    if (!validHeader(subject)) errors.push(`Invalid commit header: ${JSON.stringify(subject)}`)
  }
  return errors
}

function main() {
  const event = process.env.GITHUB_EVENT_PATH
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
    : {}
  const pr = process.env.GITHUB_EVENT_NAME === 'pull_request' ? event.pull_request : null
  const branchName = pr?.head.ref ?? process.env.GITHUB_REF_NAME ?? git('branch', '--show-current')
  let commits = ['-1', 'HEAD']
  const base = pr?.base.sha ?? event.before
  const head = pr?.head.sha ?? git('rev-parse', 'HEAD')
  if (base && !/^0+$/.test(base)) {
    if (![base, head].every((value) => /^[a-f0-9]{40,64}$/.test(value)))
      throw Error('Invalid commit range in event payload')
    commits = [`${base}..${head}`]
  }
  // %s normalizes whitespace. Check raw first lines so malformed headers
  // cannot pass merely because Git prettified them for display.
  const messages = execFileSync('git', ['log', '-z', '--format=%B', ...commits], {
    encoding: 'utf8'
  }).split('\0')
  if (messages.at(-1) === '') messages.pop()
  const subjects = messages.map((message) => message.split('\n', 1)[0])
  const errors = check({
    branchName,
    title: pr?.title,
    subjects,
    author: pr?.user.login,
    isPullRequest: Boolean(pr)
  })
  if (errors.length) {
    for (const error of errors) console.error(error)
    console.error('See docs/CONVENTIONS.md.')
    process.exitCode = 1
  } else
    console.log(
      `Conventions PASS: ${subjects.length} commit(s), branch and ${pr ? 'PR title' : 'local/push context'}`
    )
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main()
