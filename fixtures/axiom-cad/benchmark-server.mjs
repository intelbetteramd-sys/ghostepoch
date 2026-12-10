import { renameSync, watch, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

// Test-only integration of the same upstream handler used by the HTTP fixture.
// File-based readiness/shutdown keeps control requests out of measured HTTP.
const control = process.env.GHOSTEPOCH_BENCH_CONTROL
const deadline = setTimeout(() => {
  console.error('Benchmark server deadline exceeded')
  process.exit(2)
}, 180000)
const server = createServer(async (req, res) => {
  try {
    const handler = await import('./serve.mjs')
    handler.server.emit('request', req, res)
  } catch (error) {
    console.error(error.message)
    res.destroy(error)
  }
})
const watcher = watch(control, (_, file) => {
  if (file !== 'stop') return
  watcher.close()
  clearTimeout(deadline)
  server.close(() => process.stdout.write('', () => process.exit(0)))
  server.closeIdleConnections()
})
server.listen(0, '127.0.0.1', () => {
  writeFileSync(
    join(control, 'ready.tmp'),
    JSON.stringify({
      port: server.address().port,
      node: process.versions.node,
      execPath: process.execPath
    })
  )
  renameSync(join(control, 'ready.tmp'), join(control, 'ready.json'))
})
