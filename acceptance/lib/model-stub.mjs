/**
 * Deterministic OpenAI-compatible model stub for L4 GUI E2E.
 * It never calls an external LLM; it returns a FIFO of scripted assistant
 * messages configured by the probe over POST /__queue.
 *
 * Usage: node acceptance/lib/model-stub.mjs --port=4455
 */
import http from 'node:http'
import { appendFileSync } from 'node:fs'

const LOGFILE = process.env.DSH_L3_STUB_LOG

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const PORT = Number(arg('port') ?? 4455)
let queue = []
let perTurn = null
let perTurnToolBaseline = null
let lastScripted = { role: 'assistant', content: 'STUB_FALLBACK' }
let lastToolTexts = []
const seen = []

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

function completion(message, stream) {
  const id = `chatcmpl-stub-${seen.length}`
  const created = Math.floor(Date.now() / 1000)
  if (!stream) {
    return {
      id, object: 'chat.completion', created, model: 'l3-stub',
      choices: [{ index: 0, finish_reason: message.tool_calls?.length ? 'tool_calls' : 'stop', message }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }
  }
  const chunks = []
  const delta = { role: 'assistant', content: message.content ?? null }
  if (message.tool_calls?.length) delta.tool_calls = message.tool_calls.map((tc, index) => ({
    index, id: tc.id, type: 'function', function: tc.function,
  }))
  chunks.push({ id, object: 'chat.completion.chunk', created, model: 'l3-stub', choices: [{ index: 0, delta, finish_reason: null }] })
  chunks.push({ id, object: 'chat.completion.chunk', created, model: 'l3-stub', choices: [{ index: 0, delta: {}, finish_reason: message.tool_calls?.length ? 'tool_calls' : 'stop' }] })
  return chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
}

const server = http.createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const body = Buffer.concat(chunks).toString('utf8')
  let json = {}
  try { json = JSON.parse(body || '{}') } catch { /* ignore */ }

  if (req.method === 'POST' && req.url === '/__queue') {
    queue = Array.isArray(json.messages) ? [...json.messages] : []
    perTurn = Array.isArray(json.perTurn) && json.perTurn.length >= 2 ? [...json.perTurn] : null
    perTurnToolBaseline = null
    lastScripted = perTurn ? perTurn[perTurn.length - 1]
      : (queue[queue.length - 1] ?? { role: 'assistant', content: 'STUB_FALLBACK' })
    lastToolTexts = []
    seen.length = 0
    sendJson(res, 200, { ok: true, queued: queue.length })
    return
  }
  if (req.method === 'GET' && req.url === '/__state') {
    sendJson(res, 200, { queued: queue.length, seen: seen.map(s => s.model ?? s.messages?.length), toolResults: lastToolTexts.length })
    return
  }
  if (req.method === 'GET' && req.url === '/__last_tool') {
    sendJson(res, 200, { texts: lastToolTexts })
    return
  }
  if (req.method === 'POST' && (req.url === '/v1/chat/completions' || req.url === '/chat/completions')) {
    const stream = Boolean(json.stream)
    seen.push({ url: req.url, stream, messages: json.messages })
    lastToolTexts = (json.messages ?? []).filter(m => m.role === 'tool').map(m => String(m.content ?? ''))
    const n = json.messages?.length ?? 0
    const isTitle = n <= 2 || (json.messages ?? []).some(m =>
      typeof m.content === 'string' && m.content.includes('Generate the session title'))
    const toolCount = (json.messages ?? []).filter(m => m.role === 'tool').length
    if (perTurn && perTurnToolBaseline === null) perTurnToolBaseline = toolCount
    const advanced = perTurn !== null && toolCount > perTurnToolBaseline
    if (advanced) perTurnToolBaseline = toolCount
    const message = isTitle ? { role: 'assistant', content: 'L4 session' }
      : perTurn ? (advanced ? perTurn[perTurn.length - 1] : perTurn[0])
      : (queue.shift() ?? lastScripted)
    if (LOGFILE) {
      appendFileSync(LOGFILE, JSON.stringify({ at: Date.now(), stream, n: json.messages?.length,
        lastUser: json.messages?.filter(m => m.role === 'user').slice(-1)[0]?.content,
        assistantToolNames: message?.tool_calls?.map(t => t.function?.name),
        assistantToolArgs: message?.tool_calls?.map(t => t.function?.arguments),
        toolMessages: (json.messages ?? []).filter(m => m.role === 'tool').map(m => String(m.content).slice(0, 500)),
        assistantContent: message?.content }) + '\n')
    }
    if (!message) {
      sendJson(res, 200, completion({ role: 'assistant', content: 'STUB_QUEUE_EMPTY' }, false))
      return
    }
    const payload = completion(message, stream)
    if (stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.end(payload)
    } else {
      sendJson(res, 200, payload)
    }
    return
  }
  sendJson(res, 404, { error: 'not found' })
})

server.listen(PORT, '127.0.0.1', () => process.stdout.write(`STUB_READY=http://127.0.0.1:${PORT}\n`))
