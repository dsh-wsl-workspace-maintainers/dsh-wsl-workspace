import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { boot } from './plugin-host.mjs'

const host = '127.0.0.1'
const timeout = 20_000
function result(status, text, headers) {
  let envelope
  try { envelope = JSON.parse(text) } catch { /* malformed responses remain visible as text */ }
  return { status, text, envelope, headers }
}

// No roster on the dialog-only path, so the plugin cannot start generation.
export async function dialogRoute(path) {
  const { apply } = await import('../../lib/index.js')
  return boot(apply, {}, path).registrations
}

export async function listen({ handler, path }, { inspect, onError } = {}) {
  const server = createServer((req, res) => {
    req.on('error', () => {}) // an early rejection can reset a still-uploading client
    res.on('finish', () => req.resume())
    inspect?.(req)
    function fail(error) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
      if (!res.writableEnded) res.end('{"ok":false}')
      if (onError) onError(error)
      else console.error('handler failed', error)
    }
    try { Promise.resolve(handler(req, res)).catch(fail) } catch (error) { fail(error) }
  })
  server.listen(0, host)
  await once(server, 'listening')
  const { port, address } = server.address()
  async function post(body, options = {}) {
    const response = await fetch(`http://${host}:${port}${path}`, {
      method: options.method ?? 'POST', headers: options.headers,
      body: options.raw ?? JSON.stringify(body), signal: AbortSignal.timeout(timeout),
    })
    return result(response.status, await response.text(), response.headers)
  }

  // fetch drops custom Host headers and refuses certain OS-allocated ports.
  // Use node:http for the wire-level Host cells and the materializer's status.
  function postHost(authority, body) {
    const headers = { 'content-type': 'application/json' }
    if (authority !== undefined) headers.host = authority
    return new Promise((resolve, reject) => {
      const req = request({ host, port, path, method: 'POST', headers, timeout }, res => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { text += chunk })
        res.on('error', reject)
        res.on('end', () => resolve(result(res.statusCode, text, res.headers)))
      })
      req.on('timeout', () => req.destroy(new Error('host-probe timed out')))
      req.on('error', reject)
      req.end(JSON.stringify(body ?? {}))
    })
  }
  return { address, post, postHost, close: () => server.close() }
}
