// Scoped to HTTP/1 responses completed directly by an ESM hot-hook module.
import { subscribe } from 'node:diagnostics_channel'
import { closeSync, openSync, writeSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getCallSites } from 'node:util'

const servers = new WeakMap()
let nextServer = 0
let requestId = 0
const channel = openSync(process.env.GHOSTEPOCH_CHANNEL, 'a')
// Keep the channel out of the environment inherited by other processes.
delete process.env.GHOSTEPOCH_CHANNEL
let sequence = 0
const record = (data) => {
  const bytes = Buffer.from(JSON.stringify(data) + '\n')
  let offset = 0
  while (offset < bytes.length) {
    const size = writeSync(channel, bytes, offset, bytes.length - offset)
    if (size === 0) throw Error('Ghostepoch observation channel stopped accepting data')
    offset += size
  }
}
record({ transport: 'ready', version: 1 })
const send = (payload) => record({ transport: 'event', sequence: ++sequence, payload })
process.once('exit', () => {
  record({ transport: 'end', sequence })
  closeSync(channel)
})

function frame(site, mapped) {
  try {
    const url = new URL(site.scriptName)
    const rev = url.searchParams.get('hot-hook')
    if (url.protocol !== 'file:' || !/^[0-9]+$/.test(rev ?? '')) return null
    url.searchParams.delete('hot-hook')
    // Do not conflate two imports that differ by another query or fragment.
    if (url.search || url.hash || !site.scriptId || !site.lineNumber) return null
    // A mapped frame can omit scriptId and the hot-hook query. Use it only
    // for the line, and only if the map refers to this exact source file.
    const sameSource = mapped?.scriptName === url.href && mapped?.lineNumber
    const line = sameSource ? mapped.lineNumber : site.lineNumber
    const generated = !sameSource && /\.[cm]?tsx?$/.test(url.pathname)
    return {
      file: relative(process.cwd(), fileURLToPath(url)).replaceAll('\\', '/'),
      revision: Number(rev),
      script: site.scriptId,
      line,
      generated,
      name: site.functionName || '<anonymous>'
    }
  } catch {
    return null
  }
}

subscribe('http.server.request.start', ({ request, response, server }) => {
  if (!servers.has(server)) servers.set(server, ++nextServer)
  const id = ++requestId
  send({
    event: 'start',
    id,
    server: servers.get(server),
    method: request.method,
    path: request.url.split('?')[0]
  })
  const end = response.end
  let writer = null
  let ended = false
  let finished = false
  const write = response.write
  let streamed = false
  response.write = function (...args) {
    streamed = true
    return Reflect.apply(write, this, args)
  }
  response.end = function (...args) {
    if (!ended) {
      ended = true
      const chunk = args[0]
      if (
        request.method !== 'HEAD' &&
        !streamed &&
        (typeof chunk === 'string' || ArrayBuffer.isView(chunk)) &&
        chunk.length > 0
      ) {
        writer = frame(
          getCallSites(2, { sourceMap: false })[1],
          getCallSites(2, { sourceMap: true })[1]
        )
      }
    }
    return Reflect.apply(end, this, args)
  }
  response.once('finish', () => {
    finished = true
    send({ event: 'finish', id, status: response.statusCode, writer })
  })
  response.once('close', () => {
    if (!finished) send({ event: 'abort', id })
  })
})
