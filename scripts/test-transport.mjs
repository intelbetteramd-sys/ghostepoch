// Integration checks against the actual rebuilt CLI and embedded Node adapter.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const example = join(root, 'example')
const bin = resolve(
  process.argv[2] ??
    join(root, 'target/release', process.platform === 'win32' ? 'ghostepoch.exe' : 'ghostepoch')
)
const scratch = mkdtempSync(join(tmpdir(), 'ghostepoch-transport-test-'))
let passed = 0

function run(work, entry, extra = []) {
  const result = spawnSync(bin, ['run', '--probe', '/version', entry, ...extra], {
    cwd: work,
    timeout: 25000,
    env: {
      ...process.env,
      TMP: scratch,
      TEMP: scratch,
      TMPDIR: scratch,
      PORT: '0',
      HOT_HOOK_WATCH: 'true'
    }
  })
  if (result.error) throw result.error
  assert.equal(result.signal, null)
  // Every completed invocation must have released its channel, also on errors.
  assert.deepEqual(readdirSync(scratch), [], 'observation channel was not removed')
  return { ...result, out: result.stdout.toString('utf8'), err: result.stderr.toString('utf8') }
}

function check(name, action) {
  action()
  console.log('PASS ' + name)
  passed++
}

try {
  for (const [mode, price, exit, label] of [
    ['stock', '10', 1, 'STALE'],
    ['patched', '15', 0, 'CURRENT']
  ]) {
    const work = mkdtempSync(join(example, '.scenario-transport logs-'))
    try {
      const prepared = spawnSync(
        process.execPath,
        ['repro.mjs', '--prepare', basename(work), mode],
        { cwd: example, encoding: 'utf8' }
      )
      assert.equal(prepared.status, 0, prepared.stderr)
      const spoof = '@ghostepoch {"event":"finish","id":999,"status":200,"writer":null}\n'
      const fakeRecord = '{"transport":"end","sequence":999}\n'
      const marker = "  assert.equal(await request('/version'), 'price=10')"
      const driver = readFileSync(join(work, 'drive.mjs'), 'utf8')
      assert.ok(driver.includes(marker))
      writeFileSync(
        join(work, 'drive.mjs'),
        driver.replace(
          marker,
          [
            "  process.stdout.write('normal application log\\n')",
            `  process.stdout.write(${JSON.stringify(spoof + fakeRecord)})`,
            "  process.stderr.write('application stderr\\n')",
            "  process.stdout.write('split-')",
            '  await pause(5)',
            "  process.stdout.write('log\\n')",
            '  process.stdout.write(Buffer.from([0xff, 0, 0xfe, 10]))',
            "  process.stdout.write('partial-log')",
            marker
          ].join('\n')
        )
      )
      check(
        mode + ': partial, split, spoofed, binary and normal logs; real HTTP comparisons',
        () => {
          const result = run(work, 'drive.mjs', [price])
          assert.equal(result.status, exit, result.out + result.err)
          for (const log of [
            spoof,
            fakeRecord,
            'normal application log\n',
            'split-log\n',
            'partial-log'
          ])
            assert.ok(result.out.includes(log), log)
          assert.ok(result.err.includes('application stderr\n'))
          assert.ok(
            result.stdout.includes(Buffer.from([0xff, 0, 0xfe, 10])),
            'raw stdout bytes changed'
          )
          assert.equal(
            (result.out.match(new RegExp(label + '\\s+#\\d+ GET /quote', 'g')) ?? []).length,
            3
          )
          assert.equal((result.out.match(/IN FLIGHT\s+#\d+ GET \/slow/g) ?? []).length, 1)
          assert.ok(!result.out.includes('UNKNOWN'))
          assert.ok(!result.out.includes('"transport":"ready"'), 'private event escaped to stdout')
        }
      )
    } finally {
      rmSync(work, { recursive: true, force: true, maxRetries: 3 })
    }
  }

  const work = mkdtempSync(join(example, '.scenario-transport exit-'))
  try {
    copyFileSync(join(example, 'package.json'), join(work, 'package.json'))
    for (const [name, source, expected, message] of [
      [
        'normal exit without evidence',
        "console.log('normal log'); process.exit(0)",
        3,
        'incomplete'
      ],
      ['nonzero application exit', 'process.exit(7)', 2, 'Node exited'],
      ['abrupt channel loss', 'process.reallyExit(0)', 2, 'observation channel interrupted'],
      [
        'channel corruption',
        "import { openSync, writeSync, writeFileSync, readdirSync } from 'node:fs'; import { join } from 'node:path'; import { tmpdir } from 'node:os'; writeFileSync('child.pid', String(process.pid)); const path = readdirSync(tmpdir()).find(p => p.endsWith('.events')); writeSync(openSync(join(tmpdir(), path), 'a'), 'corrupt\\n'); setInterval(() => {}, 1000)",
        2,
        'invalid observation record'
      ]
    ]) {
      check(name, () => {
        writeFileSync(join(work, 'exit.mjs'), source)
        const result = run(work, 'exit.mjs')
        assert.equal(result.status, expected, result.out + result.err)
        assert.ok((result.out + result.err).includes(message), result.out + result.err)
        if (name === 'channel corruption') {
          const pid = Number(readFileSync(join(work, 'child.pid'), 'utf8'))
          assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'Node child was not reaped')
        }
      })
    }
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3 })
  }
  console.log(`Transport regression: ${passed} checks passed`)
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
