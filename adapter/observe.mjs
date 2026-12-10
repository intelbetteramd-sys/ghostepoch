// Scoped to HTTP/1 responses completed directly by an ESM hot-hook module.
import { subscribe } from 'node:diagnostics_channel'
import { closeSync, openSync, writeSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getCallSites } from 'node:util'

const servers = new WeakMap()
let nextServer = 0
let requestId = 0
const channelPath = process.env.GHOSTEPOCH_CHANNEL
const configuredLimit = process.env.GHOSTEPOCH_JOURNAL_LIMIT
// Keep the channel out of the environment inherited by other processes.
delete process.env.GHOSTEPOCH_CHANNEL
delete process.env.GHOSTEPOCH_JOURNAL_LIMIT
const limit = Number(configuredLimit)
if (!/^[0-9]+$/.test(configuredLimit ?? '') || !Number.isSafeInteger(limit) || limit < 4096) {
  throw Error('Invalid Ghostepoch journal limit')
}
const channel = openSync(channelPath, 'a')
const terminate = process.exit.bind(process)
const reserve = 128
const maxRecord = 65536
let used = 0
let sequence = 0
let failed = false
let closed = false
const write = (bytes) => {
  let offset = 0
  while (offset < bytes.length) {
    const size = writeSync(channel, bytes, offset, bytes.length - offset)
    if (!Number.isInteger(size) || size <= 0 || size > bytes.length - offset) {
      throw Error('Invalid observation channel write')
    }
    offset += size
    used += size
  }
}
const writeFailed = () => {
  failed = true
  // An application may catch uncaughtException. If the private channel itself
  // cannot carry failure, force a non-success exit of this target process.
  try {
    writeSync(2, 'ghostepoch observer: cannot write observation channel\n')
  } catch {}
  // A throwing application exit hook can interrupt process.exit before its
  // final native exit. A second call skips those already-entered hooks.
  try {
    terminate(2)
  } finally {
    terminate(2)
  }
}
const fail = (reason) => {
  if (failed) return false
  failed = true
  const bytes = Buffer.from(JSON.stringify({ transport: 'failure', sequence, reason }) + '\n')
  try {
    if (bytes.length > reserve || bytes.length > limit - used) throw Error('No failure reserve')
    write(bytes)
  } catch {
    writeFailed()
  }
  return false
}
const record = (data, terminal = false) => {
  // An application exit hook can throw and resume the target after END. Its
  // own file may then reuse this descriptor; never write through a closed fd.
  if (closed) writeFailed()
  if (failed) return false
  const bytes = Buffer.from(JSON.stringify(data) + '\n')
  if (bytes.length > maxRecord) return fail('record')
  if (bytes.length > limit - used - (terminal ? 0 : reserve)) return fail('limit')
  try {
    write(bytes)
  } catch {
    writeFailed()
  }
  return true
}
const send = (payload) => {
  const next = sequence + 1
  if (record({ transport: 'event', sequence: next, payload })) sequence = next
}
process.once('exit', () => {
  if (!failed) record({ transport: 'end', sequence }, true)
  closed = true
  try {
    closeSync(channel)
  } catch {}
})
record({ transport: 'ready', version: 1 })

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
  if (failed) return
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
