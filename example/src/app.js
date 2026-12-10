import { once } from 'node:events'

const price = 10

function quote(response) {
  if (response.writableEnded) return
  response.end('price=' + price)
}

process.on('shop:quote', quote)
await import.meta.hot.dispose(() => {
  process.off('shop:quote', quote)
  process.emit('shop:disposed')
})

export default async function handler(request, response) {
  if (request.url === '/quote') return process.emit('shop:quote', response)
  if (request.url === '/slow') {
    const resumed = once(process, 'shop:resume')
    process.emit('shop:blocked')
    await resumed
  } else if (request.url !== '/version') {
    response.writeHead(404)
    return response.end('Not found')
  }
  response.end('price=' + price)
}
