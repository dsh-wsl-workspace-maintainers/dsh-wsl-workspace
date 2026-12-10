/**
 * Boundary probe: the dialog handler's request contract (B8 rows 5-8).
 *
 * The handler is a closure inside `index.ts`, so it cannot be imported. This probe lifts the shipped
 * text out of the file — the loopback helpers, `json`, `readBody`, and the handler arrow — strips the
 * annotations with Node's own stripper, and drives it with request/response doubles. `dispatch` is the
 * one stub, because it reaches the host's services; every check *before* it is the real one.
 *
 * Usage: node probes/route-handler.mjs
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))
const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

/** Text from `from` through the brace that closes the block it opens. */
function balanced(text, from) {
  const open = text.indexOf('{', from)
  if (open < 0) throw new Error('no block')
  let depth = 0
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return text.slice(from, i + 1)
    }
  }
  throw new Error('unbalanced')
}

function declaration(name) {
  const at = source.search(new RegExp(`(?:async )?function ${name}\\(`))
  if (at < 0) throw new Error(`missing ${name}`)
  return balanced(source, at)
}

const handlerAt = source.indexOf('handler: async (req, res) => {')
if (handlerAt < 0) {
  say('extract', { ok: false, reason: 'handler not found — the source moved' })
  process.exit(0)
}
const handlerText = balanced(source, handlerAt).replace(/^handler: /, '')

const tsSource = [
  `/const MAX_BODY_BYTES = ([^\n]+)/.exec(source)[1].replace('const ', '')`.length > 0 ? '' : '',
  /const MAX_BODY_BYTES = [^\n]+/.exec(source)[0],
  /const LOOPBACK_HOSTNAMES = [^\n]+/.exec(source)[0],
  declaration('hostNameOf'),
  declaration('isLoopback'),
  declaration('isLoopbackHost'),
  declaration('json'),
  declaration('readBody'),
  `const handler = ${handlerText};`,
  'globalThis.__probeHandler = handler;',
].join('\n')

let handler
try {
  const js = stripTypeScriptTypes(tsSource, { mode: 'strip' })
  new Function('dispatch', 'messageOf', js)(
    // The only stub: reaching the host's services is not this probe's business. It echoes the
    // envelope back so the probe can see that dispatch was reached at all.
    async (method, params) => ({ method, params }),
    (error) => (error instanceof Error ? error.message : String(error)),
  )
  handler = globalThis.__probeHandler
} catch (error) {
  say('extract', { ok: false, reason: String(error.message).slice(0, 160) })
  process.exit(0)
}

say('extract', { ok: true, handlerBytes: handlerText.length, sourceBytes: tsSource.length })

function request({ method = 'POST', host = '127.0.0.1:3586', remote = '127.0.0.1', type = 'application/json', body = '{}' } = {}) {
  return {
    method,
    headers: { host, 'content-type': type },
    socket: { remoteAddress: remote },
    async *[Symbol.asyncIterator]() { yield Buffer.from(body) },
  }
}

function response() {
  const seen = { status: null, body: null }
  return {
    seen,
    writeHead(status) { seen.status = status },
    end(text) { seen.body = text },
  }
}

const call = async (id, spec) => {
  const res = response()
  try {
    await handler(request(spec), res)
  } catch (error) {
    say(id, { threw: String(error.message).slice(0, 80) })
    return
  }
  let parsed = null
  try { parsed = JSON.parse(res.seen.body ?? 'null') } catch { parsed = String(res.seen.body).slice(0, 40) }
  say(id, { status: res.seen.status, body: parsed })
}

await call('get', { method: 'GET' })
await call('non-loopback-socket', { remote: '10.0.0.7' })
await call('host-header-rebinding', { host: 'evil.example.com' })
await call('ipv6-host', { host: '[::1]:3586' })
await call('wrong-content-type', { body: JSON.stringify({ method: 'wslConnectionCheck', params: {} }), type: 'text/plain' })
await call('params-not-object', { body: JSON.stringify({ method: 'wslConnectionCheck', params: [1, 2] }) })
await call('ok', { body: JSON.stringify({ method: 'wslConnectionCheck', params: { distro: 'Ubuntu' } }) })
await call('unknown-method', { body: JSON.stringify({ method: 'nope', params: {} }) })