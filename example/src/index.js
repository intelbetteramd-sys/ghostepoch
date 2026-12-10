// Adapted from hot-hook/examples/node_http_basic. See LICENSE.hot-hook.md.
import * as http from 'node:http'

export const server = http.createServer(async (request, response) => {
  try {
    const app = await import('./app.js')
    await app.default(request, response)
  } catch (error) {
    console.error(error.message)
    if (!response.headersSent) response.writeHead(500)
    if (!response.writableEnded) response.end('Load failed')
  }
})

server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () => {
  console.error('HTTP server at http://127.0.0.1:' + server.address().port)
})
