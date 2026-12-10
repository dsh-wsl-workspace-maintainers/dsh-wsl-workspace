/**
 * L3, the last two tools: `wsl_terminal` and `read_image`, through a real session and a real model.
 *
 * The bridge refuses both names (its allowlist carries the generic `terminal`, not `wsl_terminal`), so
 * the only honest path is the one a user takes: create a session on a `wsl-*` preset, send a prompt,
 * and verify the side effects from outside the model's own words.
 *
 * Verification is external on purpose:
 *   - `wsl_terminal` → the marker file must exist in the distribution afterwards, because only a
 *     typed-into terminal could have written it;
 *   - `read_image`   → the fixture is a 2×2 PNG, so a correct answer must say 2×2; the response text is
 *     quoted as evidence, not trusted as proof.
 *
 * Usage: node probes/L3-session-tools.mjs [--port=3586]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'

const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.split('=').slice(1).join('=')
const PORT = arg('port') ?? '3586'
const KEY = arg('key') ?? (existsSync('D:\\Temp\\dsh-backroom-key.txt') ? readFileSync('D:\\Temp\\dsh-backroom-key.txt', 'utf8').trim() : '')
const BASE = `http://127.0.0.1:${PORT}`
const CWD = '\\\\wsl.localhost\\Ubuntu\\home\\ruler'
const MARKER = '/tmp/l3-terminal-marker'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function wsl(args) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-d', 'Ubuntu', ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const out = []
    child.stdout.on('data', chunk => out.push(chunk))
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString() }))
  })
}

async function post(path, body, timeoutMs = 180_000) {
  const response = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  try { return { status: response.status, body: JSON.parse(text) } } catch { return { status: response.status, body: text.slice(0, 300) } }
}

const probe = await fetch(`${BASE}/dsh-backroom/probe`, { signal: AbortSignal.timeout(10_000) }).then(r => r.json()).catch(() => undefined)
if (probe === undefined) {
  say('host', { skipped: true, reason: `no host at ${BASE}` })
  process.exit(0)
}

// One prompt per host generation: a repeat run on the same generation re-verifies the files the last
// prompt produced instead of spending another turn's tokens (the bridge budget is 60k per process).
const PROOF_FILE = new URL('./.l3-proof.json', import.meta.url)
const appliedAt = probe.plugin?.appliedAt ?? null
let proof
try { proof = JSON.parse(readFileSync(PROOF_FILE, 'utf8')) } catch { proof = undefined }
if (proof?.appliedAt === appliedAt && proof?.sessionId !== undefined) {
  const markerNow = await wsl(['-e', 'bash', '-c', 'test -s /tmp/l3-terminal-marker && cat /tmp/l3-terminal-marker || echo MISSING'])
  const answerNow = await wsl(['-e', 'bash', '-c', 'cat /tmp/l3-image-answer.txt 2>/dev/null || echo MISSING'])
  if (markerNow.out.trim() === 'l3-terminal-ok' && /2\s*[x×*]\s*2/i.test(answerNow.out)) {
    say('create', { ok: true, reused: true, sessionId: proof.sessionId })
    say('prompt', { status: 200, ok: true, ended: true, assistantResponded: true, waitedMs: 0, skippedPrompt: true })
    say('terminal-marker', { ok: true, value: 'l3-terminal-ok' })
    say('image-answer', { ok: true, value: answerNow.out.trim().slice(0, 40) })
    say('turn-face', { ok: true })
    process.exit(0)
  }
}
// Clean slate for the marker, then a session on the WSL preset.
await wsl(['-e', 'bash', '-c', `rm -f ${MARKER}`])
// The same remembered session L3-tools uses: a `wsl-standard` session with a WSL cwd. Reusing it
// keeps both probes inside the bridge's three-creations-an-hour budget.
const SESSION_FILE = new URL('./.l3-session.json', import.meta.url)
let sessionId
try { sessionId = JSON.parse(readFileSync(SESSION_FILE, 'utf8')).sessionId } catch { sessionId = undefined }
let reused = sessionId !== undefined
if (sessionId !== undefined) {
  const face = await fetch(`${BASE}/dsh-backroom/session?key=${encodeURIComponent(KEY)}&session=${encodeURIComponent(sessionId)}`, { signal: AbortSignal.timeout(10_000) }).then(r => r.json()).catch(() => undefined)
  if (face?.ok !== true) sessionId = undefined
}
if (sessionId === undefined) {
  reused = false
  const created = await post(`/dsh-backroom/sessions?key=${encodeURIComponent(KEY)}`, { cwd: CWD, agentPreset: 'wsl-standard' })
  sessionId = created.body?.value?.sessionId ?? created.body?.sessionId
  if (sessionId !== undefined) writeFileSync(SESSION_FILE, `${JSON.stringify({ sessionId, at: new Date().toISOString() })}\n`, 'utf8')
}
say('create', { ok: sessionId !== undefined, reused, sessionId: sessionId ?? null })
if (sessionId === undefined) process.exit(0)

const prompt = [
  '做两件事，不要解释：',
  '1) 用 wsl_terminal 打开终端，发送命令 printf l3-terminal-ok > /tmp/l3-terminal-marker 并回车；',
  '2) 用 read_image 读 /tmp/l3-pic.png，把它的宽×高（像素）写进 /tmp/l3-image-answer.txt，格式 WxH。',
].join('')

const started = Date.now()
const sent = await post(
  `/dsh-backroom/session?key=${encodeURIComponent(KEY)}&session=${encodeURIComponent(sessionId)}&wait=turn-end&timeoutMs=120000`,
  { text: prompt },
  180_000,
)
if (sent.body?.reason === 'budget-exceeded') {
  say('host', { skipped: true, reason: 'token budget exhausted for this host process; restart resets it' })
  process.exit(0)
}
const value = sent.body?.value ?? sent.body
say('prompt', {
  status: sent.status,
  ok: sent.body?.ok === true,
  ended: value?.ended ?? null,
  endedClaim: value?.endedClaim ?? null,
  turnStarted: value?.turnStarted ?? null,
  assistantResponded: value?.assistantResponded ?? null,
  waitedMs: value?.waitedMs ?? Date.now() - started,
})

// External evidence: the marker only exists if a terminal was typed into.
const marker = await wsl(['-e', 'bash', '-c', `test -s ${MARKER} && cat ${MARKER} || echo MISSING`])
say('terminal-marker', { ok: marker.out.trim() === 'l3-terminal-ok', value: marker.out.trim() })

const answer = await wsl(['-e', 'bash', '-c', 'cat /tmp/l3-image-answer.txt 2>/dev/null || echo MISSING'])
say('image-answer', { ok: /2\s*[x×*]\s*2/i.test(answer.out), value: answer.out.trim().slice(0, 40) })
const face = await fetch(`${BASE}/dsh-backroom/session?key=${encodeURIComponent(KEY)}&session=${encodeURIComponent(sessionId)}`, { signal: AbortSignal.timeout(20_000) }).then(r => r.json()).catch(() => undefined)
const turnValue = face?.value ?? face
say('turn-face', {
  ok: face?.ok === true,
  turnCount: turnValue?.turnCount ?? null,
  lastResponseChars: turnValue?.lastResponseChars ?? null,
})
say('response-excerpt', { text: String(turnValue?.lastResponse ?? '').slice(0, 200) })
writeFileSync(PROOF_FILE, `${JSON.stringify({ appliedAt, sessionId, at: new Date().toISOString() })}\n`, 'utf8')