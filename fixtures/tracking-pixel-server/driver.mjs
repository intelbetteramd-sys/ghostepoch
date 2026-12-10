import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { server } from './src/index.ts'

const deadline = setTimeout(() => {
  console.error('External fixture reload timeout')
  process.exit(2)
}, 15000)
let code = 0
try {
  if (!server.listening) await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}/pixel`
  let baseline
  const request = async () => {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(3000),
      headers: { cookie: 'tracking_id=ghostepoch-fixture', 'user-agent': 'ghostepoch-fixture' }
    })
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(response.status, 200)
    assert.equal(bytes.length, 68)
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    if (baseline) assert.deepEqual(bytes, baseline)
    else baseline = bytes
    return response.headers.get('content-type')
  }
  assert.equal(await request(), 'image/gif')
  await pause(250)
  const source = await readFile('src/pixel.ts', 'utf8')
  const changed = source.replace("'image/gif'", "'image/png'")
  assert.notEqual(changed, source)
  await writeFile('src/pixel.ts', changed)
  let current
  for (let i = 0; i < 100; i++) {
    await pause(75)
    current = await request()
    if (current === 'image/png') break
    assert.equal(current, 'image/gif')
    if (i === 20) await writeFile('src/pixel.ts', changed)
  }
  assert.equal(current, 'image/png', 'external app did not serve edited code')
  assert.equal(await request(), 'image/png')
  console.log('EXTERNAL HTTP PASS: real content-type reload observed')
} catch (error) {
  code = 2
  console.error(error.message)
} finally {
  clearTimeout(deadline)
  server.close()
  server.closeIdleConnections()
  process.stdout.write('', () => process.exit(code))
}
