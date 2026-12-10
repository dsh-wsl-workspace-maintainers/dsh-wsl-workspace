/**
 * L3 through tools: the real host, the real `wsl-*` preset, the real tools — no model involved.
 *
 * The backroom test bridge's `dispatchTool` goes through the host's own `tools.execute`, so a call
 * here is the same path a model's tool call takes: preset → tool → WSL. This is the layer L1/L2 cannot
 * reach (they own the process seam but not the host).
 *
 * What is measured: a bash call inside the distribution, the persistent shell (state across calls),
 * stdin, cancellation, `terminal`, `grep`, and a tool the bridge refuses.
 *
 * Usage: node probes/L3-tools.mjs [--port=3586] [--cwd=<path>]
 */
import { existsSync, readFileSync } from 'node:fs'

const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.split('=').slice(1).join('=')
const PORT = arg('port') ?? '3586'
const KEY = arg('key') ?? process.env.DSH_BACKROOM_SESSION_KEY ?? (existsSync('D:\\Temp\\dsh-backroom-key.txt') ? readFileSync('D:\\Temp\\dsh-backroom-key.txt', 'utf8').trim() : '')
const BASE = `http://127.0.0.1:${PORT}`
const WSL_CWD = arg('cwd') ?? '\\\\wsl.localhost\\Ubuntu\\home\\ruler'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

async function post(path, body, timeoutMs = 130_000) {
  const response = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  try { return { status: response.status, body: JSON.parse(text) } } catch { return { status: response.status, body: text.slice(0, 300) } }
}

const bridge = (body, timeoutMs) => post(`/dsh-backroom/bridge?key=${encodeURIComponent(KEY)}`, body, timeoutMs)

// 0. Is the door even open?
const probe = await fetch(`${BASE}/dsh-backroom/probe`, { signal: AbortSignal.timeout(10_000) }).then(r => r.json()).catch(() => undefined)
if (probe === undefined) {
  say('host', { skipped: true, reason: `no host at ${BASE}` })
  process.exit(0)
}
say('host', { ok: true, bridge: probe.testBridge?.enabled === true })

// 1. Reuse an owned session when one exists (the bridge allows three creations an hour and the
//    ledger survives across runs), otherwise create one.
const ledger = await fetch(`${BASE}/dsh-backroom/sessions?key=${encodeURIComponent(KEY)}`, { signal: AbortSignal.timeout(10_000) }).then(r => r.json()).catch(() => undefined)
const owned = Array.isArray(ledger?.owned) ? ledger.owned : []
let created = owned.length > 0
  ? { status: 200, body: { ok: true, value: { sessionId: owned[0], preset: 'reused', cwd: null } } }
  : await bridge({ op: 'createSession', params: { cwd: WSL_CWD, preset: 'wsl-standard' } })
if (created.body?.ok !== true) {
  // The default roots may not include the UNC path; the process cwd is always allowed.
  created = await bridge({ op: 'createSession', params: { cwd: 'D:\\MyProject\\dsh-wsl-workspace', preset: 'wsl-standard' } })
  say('create-fallback', { reason: String(created.body?.error ?? '').slice(0, 80) })
}
const sessionId = created.body?.value?.sessionId
say('create', {
  status: created.status,
  ok: created.body?.ok === true,
  sessionId: sessionId ?? null,
  preset: created.body?.value?.preset ?? null,
  cwd: created.body?.value?.cwd ?? null,
})
if (sessionId === undefined) {
  say('host', { skipped: created.status === 429, reason: String(created.body?.error ?? created.body?.message ?? 'create failed').slice(0, 120) })
  process.exit(0)
}

const call = async (id, name, args, signalMs) => {
  const started = Date.now()
  const result = await bridge({ op: 'dispatchTool', params: { sessionId, calls: [{ id: 'c1', name, arguments: JSON.stringify(args) }], ...(signalMs === undefined ? {} : { signalMs }) } })
  const value = result.body?.value
  const results = Array.isArray(value?.results) ? value.results : []
  const first = results[0]
  return { ms: Date.now() - started, status: result.status, ok: result.body?.ok === true, id, text: typeof first?.content === 'string' ? first.content.slice(0, 200) : JSON.stringify(first ?? value ?? result.body).slice(0, 200) }
}

// 2. bash inside the distribution.
const pwd = await call('bash-pwd', 'bash', { command: 'pwd; uname -s', description: 'show the working directory and kernel name' })
say('bash-pwd', { ok: pwd.ok, text: pwd.text, ms: pwd.ms })

// 3. The persistent shell: an export from one call must be visible in the next.
await call('bash-export', 'bash', { command: 'export L3_MARK=l3-ok', description: 'export a marker for the next call' })
const echo = await call('bash-echo', 'bash', { command: 'echo "$L3_MARK"', description: 'read the marker back' })
say('bash-persistence', { ok: echo.ok, text: echo.text })

// 4. stdin through the tool.
const stdin = await call('bash-stdin', 'bash', { command: 'cat', stdin: 'hello-l3', description: 'echo stdin back' })
say('bash-stdin', { ok: stdin.ok, text: stdin.text })

// 5. Cancellation: a short signal against a long command.
const cancelled = await call('bash-cancel', 'bash', { command: 'sleep 30; echo never', description: 'a long command to cancel' }, 1_500)
say('bash-cancel', { ok: cancelled.ok, ms: cancelled.ms, text: cancelled.text })

// 6. A terminal on the host's PTY backend.
const terminal = await call('terminal-open', 'wsl_terminal', { action: 'open' })
say('terminal-open', { ok: terminal.ok, text: terminal.text })

// 7. grep through the WSL world.
const grep = await call('grep', 'grep', { pattern: 'root', path: '/etc/passwd' })
say('grep', { ok: grep.ok, text: grep.text })

// 8. A tool the bridge does not allow: the refusal is the reading.
const image = await call('read_image-refused', 'read_image', { file_path: '/tmp/x.png' })
say('read-image', { ok: image.ok, text: image.text })

// 9. Close what we opened.
const closed = owned.length > 0 ? { status: 200, body: { ok: true } } : await bridge({ op: 'closeSession', params: { sessionId } })
say('close', { status: closed.status, ok: closed.body?.ok === true })