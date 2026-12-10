/**
 * Chain probe: the client → route → dispatch chain (chain 8), driven through the mounted plugin.
 *
 * The plugin's `apply` is run against a context whose only service is a capturing `webServer`, so the
 * handler it registers is the shipped one and `dispatch` is the shipped one. What is stubbed is only
 * the host's HTTP server: requests enter as plain objects, exactly as the handler sees them.
 *
 * Usage: node probes/chain8-dispatch.mjs [distro]
 */
import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

const home = mkdtempSync(join(tmpdir(), 'dsh-boundary-home3-'))
process.env.DSH_HOME = home

const plugin = await import('../src/index.ts')
const ctx = new Context()
const routes = []
ctx.provide('webServer')
ctx.set('webServer', {
  register(route) {
    routes.push(route)
    return () => {}
  },
})
// Materialization reads preset sources; without the service it should be a no-op.
ctx.plugin({ name: 'dsh-wsl-workspace-dispatch-probe', inject: [], apply: (c, config) => plugin.apply(c, config) }, {})
await new Promise(r => setTimeout(r, 700))
say('route-registered', { count: routes.length, kind: routes[0]?.kind ?? null, path: routes[0]?.path ?? null })

const handler = routes[0]?.handler
if (handler === undefined) {
  say('dispatch', { skipped: true, reason: 'no handler registered' })
  process.exit(0)
}

function request(method, params, { type = 'application/json' } = {}) {
  const body = JSON.stringify({ method, params })
  return {
    method: 'POST',
    headers: { host: '127.0.0.1:3586', 'content-type': type },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(body) },
  }
}

async function call(id, method, params) {
  const seen = { status: null, body: null }
  const res = { writeHead(status) { seen.status = status }, end(text) { seen.body = text } }
  try {
    await handler(request(method, params), res)
  } catch (error) {
    say(id, { threw: String(error.message).slice(0, 90) })
    return
  }
  let parsed = null
  try { parsed = JSON.parse(seen.body ?? 'null') } catch { parsed = String(seen.body).slice(0, 60) }
  say(id, { status: seen.status, body: parsed })
}

await call('describe', 'describe', {})
await call('check-exists', 'check', { distro: DISTRO, path: '/tmp' })
await call('check-absent', 'check', { distro: DISTRO, path: '/tmp/dsh-boundary-absent-9c1f' })
await call('check-bad-distro', 'check', { distro: '../x', path: '/tmp' })
await call('check-bad-path', 'check', { distro: DISTRO, path: 'relative/path' })
await call('conn-check', 'wslConnectionCheck', { distro: DISTRO })
await call('list-dir', 'listDir', { distro: DISTRO, path: '/tmp' })
await call('unknown-method', 'nope', {})