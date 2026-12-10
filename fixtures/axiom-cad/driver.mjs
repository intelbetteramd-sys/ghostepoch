import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer, get } from 'node:http'
import { setTimeout as pause } from 'node:timers/promises'

const deadline = setTimeout(() => {
  console.error('AxiomCAD fixture timeout')
  process.exit(2)
}, 18000)
let largeFinished = false
let enterOld
let releaseOld
const oldEntered = new Promise((resolve) => (enterOld = resolve))
const oldReleased = new Promise((resolve) => (releaseOld = resolve))
// Test-only hot-hook integration: dispatch each request to the current module's
// real Node HTTP listener. Do not wrap end() or change the upstream handler.
const server = createServer(async (req, res) => {
  if (req.url === '/large.html') res.once('finish', () => (largeFinished = true))
  try {
    const handler = await import('./serve.mjs')
    // A request-local scheduling barrier makes overlap deterministic on every
    // OS. The module is selected before the edit; its real handler runs later.
    if (req.url === '/large.html') {
      enterOld()
      await oldReleased
    }
    handler.server.emit('request', req, res)
  } catch (error) {
    console.error(error.message)
    res.destroy(error)
  }
})
let slow
let slowRequest
let oldResponse
let code = 0
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const expected = await readFile('index.html')
  const request = async (path) => {
    const res = await fetch(origin + path, { signal: AbortSignal.timeout(3000) })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), expected)
    return res.headers.get('cache-control')
  }
  assert.equal(await request('/index.html'), 'no-store')
  oldResponse = new Promise((resolve, reject) => {
    slowRequest = get(`${origin}/large.html`, { agent: false }, (res) => {
      res.pause()
      resolve(res)
    })
    slowRequest.once('error', reject)
  })
  // Attach a rejection handler before awaiting the independent entry barrier.
  oldResponse.catch(() => {})
  await Promise.race([oldEntered, oldResponse.then(() => assert.fail('Old gate bypassed'))])
  await pause(250)
  assert.equal(largeFinished, false, 'Large response finished before the edit')
  const source = await readFile('serve.mjs', 'utf8')
  const changed = source.replace("'Cache-Control':'no-store'", "'Cache-Control':'no-cache'")
  assert.notEqual(changed, source)
  await writeFile('serve.mjs', changed)
  let current
  for (let i = 0; i < 100; i++) {
    await pause(75)
    current = await request('/index.html')
    if (current === 'no-cache') break
    assert.equal(current, 'no-store')
    if (i === 20) await writeFile('serve.mjs', changed)
  }
  assert.equal(current, 'no-cache', 'Actual HTTP header did not reload')
  for (let i = 0; i < 3; i++) {
    assert.equal(await request('/'), 'no-cache')
  }
  assert.equal(largeFinished, false, 'Large response finished before new-code requests')
  releaseOld()
  slow = await oldResponse
  assert.equal(slow.statusCode, 200)
  assert.equal(slow.headers['cache-control'], 'no-store')
  assert.equal(Number(slow.headers['content-length']), 1024 * 1024)
  const hash = createHash('sha256')
  let bytes = 0
  await new Promise((resolve, reject) => {
    slow.on('data', (chunk) => {
      bytes += chunk.length
      hash.update(chunk)
    })
    slow.once('error', reject)
    slow.once('end', resolve)
    slow.resume()
  })
  assert.equal(bytes, 1024 * 1024)
  assert.equal(
    hash.digest('hex'),
    createHash('sha256').update(Buffer.alloc(bytes, 65)).digest('hex')
  )
  // Client completion can precede the server's finish callback by one turn.
  for (let i = 0; !largeFinished && i < 20; i++) await pause(10)
  assert.equal(largeFinished, true)
  console.log('AXIOM HTTP PASS: header reload, 3 current bodies, gated old 1 MiB response intact')
} catch (error) {
  code = 2
  console.error(error.message)
} finally {
  clearTimeout(deadline)
  releaseOld()
  slow?.destroy()
  slowRequest?.destroy()
  server.close()
  server.closeAllConnections()
  process.stdout.write('', () => process.exit(code))
}
