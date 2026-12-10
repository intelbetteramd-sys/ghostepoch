// HTTP client + test oracle. The observer never sees the expected price or the test case.

import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { server } from './src/index.js'

const deadline = setTimeout(() => {
  console.error('Timed out waiting for real hot reload')
  process.exit(2)
}, 15000)
try {
  if (!server.listening) await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  async function request(path) {
    const res = await fetch(base + path, { signal: AbortSignal.timeout(10000) })
    const body = await res.text()
    assert.equal(res.status, 200, path + ': ' + body)
    return body
  }
  const prices = process.argv.slice(2).map(Number)
  assert.equal(prices.length, 1)
  let disposals = 0
  process.on('shop:disposed', () => {
    disposals++
  })
  assert.equal(await request('/version'), 'price=10')
  assert.equal(await request('/quote'), 'price=10')
  const blocked = once(process, 'shop:blocked')
  const pending = request('/slow')
  pending.catch(() => {})
  await blocked

  const source = await readFile('src/app.js', 'utf8')
  const changed = source.replace('const price = 10', 'const price = 15')
  assert.notEqual(changed, source)
  // A real edit on disk. Only hot-hook chooses when to reload and call dispose.
  await writeFile('src/app.js', changed)
  let current
  for (let i = 0; i < 100; i++) {
    await pause(45)
    current = await request('/version')
    if (current === 'price=15') break
    assert.equal(current, 'price=10')
    if (i === 20) await writeFile('src/app.js', changed) // watcher still starting
  }
  assert.equal(current, 'price=15', 'hot-hook failed to serve the edited module')
  const quotes = []
  for (let i = 0; i < 3; i++) quotes.push(await request('/quote'))
  process.emit('shop:resume')
  const slow = await pending
  assert.equal(slow, 'price=10')
  console.log(
    '  HTTP client   /version ' + current + '   /quote ' + quotes.join(', ') + '   /slow ' + slow
  )
  console.log('  Cleanup       dispose calls = ' + disposals)
  assert.deepEqual(quotes, Array(3).fill('price=' + prices[0]))
  assert.equal(disposals, prices[0] === 15 ? 1 : 0)
  await new Promise((resolve) => {
    server.close(resolve)
    server.closeIdleConnections()
  })
  clearTimeout(deadline)
  process.exitCode = 0
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
} finally {
  // hot-hook's watcher is persistent. Flush the test client's last log before leaving.
  process.stdout.write('', () => process.exit(process.exitCode ?? 2))
}
