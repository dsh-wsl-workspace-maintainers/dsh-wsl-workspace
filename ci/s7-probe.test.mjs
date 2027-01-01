import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

// In-process model HTTP handler and the real S7 script. The hosts, guest
// filesystem and browser are stand-ins. No TCP, subprocess terminal or WSL.
const scenario = String.raw`
  import http from 'node:http'
  import { registerHooks } from 'node:module'
  import { Readable } from 'node:stream'
  const mode = process.env.S7_FIXTURE
  if (mode === 'child') {
    const delay = globalThis.setTimeout
    globalThis.setTimeout = (fn, ms, ...args) => ms === 6000 ? setImmediate(fn) : delay(fn, ms, ...args)
  }
  let handler, counter = 0, ui = '', complete = false, issued = false
  http.createServer = fn => { handler = fn; return { listen() {} } }
  await import('./acceptance/lib/model-stub.mjs')
  const request = async (url, body) => {
    const stream = Readable.from([Buffer.from(JSON.stringify(body ?? {}))])
    let result
    await handler(Object.assign(stream, { method: body ? 'POST' : 'GET', url }), {
      writeHead() {}, end(value) { result = JSON.parse(value) },
    })
    return result
  }
  globalThis.fetch = async (url, options) => {
    const path = new URL(url).pathname
    if (path === '/') return { headers: { get: () => '' } }
    if (path === '/wsl-workspace/api') return { json: () => ({ ok: true }) }
    const res = await request(path, options?.body && JSON.parse(options.body))
    return { json: () => res }
  }
  const call = async data => (await request('/v1/chat/completions', data)).choices[0].message
  async function drive(prompt) {
    const messages = [{ role: 'system', content: 'fixture' }, { role: 'user', content: prompt }]
    const tools = ['glob', 'grep', 'wsl_terminal'].filter(n => n !== 'wsl_terminal' || mode !== 'missing').map(name => ({ function: { name } }))
    for (let i = 0; i < 5; i++) {
      if (mode === 'context' || mode === 'superseded') {
        const text = '<system-reminder>\nprivate reminder\n</system-reminder>'
        if (mode === 'superseded') messages.push({ role: 'user', content: 'a different request' })
        messages.push({ role: 'user', content: i === 0 ? [{ type: 'text', text }] : text })
      }
      const result = await call({ messages, tools })
      await call({ messages: [{ role: 'user', content: 'Generate the session title' }] })
      await call({ messages: [{ role: 'user', content: 'late S6' }, { role: 'tool', content: 'Error: private' }], tools })
      if (!result.tool_calls) { ui = result.content; return }
      const tool = result.tool_calls[0]
      const { action, session } = JSON.parse(tool.function.arguments)
      if (action === 'send' || action === 'close') {
        if (mode === 'service' || session !== '7') throw Error('unbound terminal action')
      }
      let content = 'alpha note.txt 中文-β.txt'
      if (action === 'open') content = mode === 'service' ? 'Error: no terminal service' : '[terminal 7 is open — send]'
      if (action === 'send') {
        issued = true
        content = mode === 'service' ? 'Error: no terminal service' : '[nothing was written for ~1200 ms]'
      }
      if (action === 'close') {
        complete = issued && mode !== 'service'
        content = mode === 'mismatch' ? '[terminal 8 closed]' : '[terminal 7 closed]'
      }
      messages.push(result, { role: 'tool', tool_call_id: mode === 'order' && action === 'open' ? 'wrong' : tool.id, content })
    }
  }
  globalThis.fixtures = {
    mode,
    sendPrompt: async (gui, prompt) => { ui = ''; void drive(prompt); return { ok: true } },
    connectCdp: async () => ({ evaluate: async () => ui, close() {} }),
    nonce: () => String(++counter).padStart(16, '0'),
    wsl: async cmd => {
      if (cmd.includes('/proc/$pid/environ')) {
        if (!cmd.includes('grep -Fzxq') || !cmd.includes('DSH_DRILL_TOKEN=0000000000000003')) throw Error('child check missing')
        return { code: mode === 'child' ? 1 : 0, text: issued ? '0000000000000003' : '' }
      }
      return { code: 0, text: '' }
    },
    readBytes: async file => {
      if (!complete || mode === 'nonce') throw Error('fixture private')
      return Buffer.from(file.includes('tty') ? (mode === 'tty' ? 'pipe' : '/dev/pts/7') : '0000000000000003')
    },
  }
  const sources = {
    '../lib/oracle.mjs': [
      'export const { nonce, wsl, readBytes } = globalThis.fixtures',
      'export const procToken = async () => ({ count: globalThis.fixtures.mode === "survivor" ? 1 : 0 })',
      'export function expect(ok, reading, message) { if (!ok) throw Object.assign(Error(message), { reading }) }',
      'export const emit = (id, value) => console.log(JSON.stringify({ id, ...value }))',
    ].join('\n'),
    '../lib/l4-gui.mjs': [
      'export const { connectCdp, sendPrompt } = globalThis.fixtures',
      'export const createAndSelectWorkspace = async () => ({ selected: true })',
      'export const waitForVariants = async () => {}',
      'export const dismissDialogs = async () => {}',
      'export const sleep = () => new Promise(resolve => setImmediate(resolve))',
    ].join('\n'),
  }
  registerHooks({ resolve(specifier, context, next) {
    if (Object.hasOwn(sources, specifier)) return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(sources[specifier]) }
    return next(specifier, context)
  } })
  await import('./acceptance/probes/p16-s7-tools.mjs')
`

for (const [fixture, stage] of Object.entries({
  ok: null, context: null, superseded: 'search', service: 'terminal-open', missing: 'tool-unavailable', order: 'call-order',
  nonce: 'terminal-marker', child: 'terminal-child', tty: 'terminal-pty', mismatch: 'terminal-close', survivor: 'terminal-survivors',
})) {
  test('S7 script and scoped model: ' + fixture, () => {
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', scenario], {
      encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 15000,
      env: { ...process.env, S7_FIXTURE: fixture, DSH_DRILL_HOST_URL: 'http://fixture.invalid',
        DSH_DRILL_STUB_URL: 'http://fixture.invalid', DSH_DRILL_HOME: '', DSH_L3_STUB_LOG: '' },
    })
    const row = JSON.parse(output)
    assert.equal(row.id, 'S7-TOOLS')
    assert.equal(row.ok, !stage)
    if (stage) {
      assert.equal(row.reading.stage, stage)
      if (fixture === 'superseded') {
        assert.equal(row.reading.timeout, true)
        assert.equal(row.reading.routing.matched, 0)
        assert.equal(row.reading.routing.queued, 3)
        assert.ok(row.reading.routing.unmatched > 0)
      }
      if (fixture === 'service') assert.deepEqual(row.reading.results, ['service-unavailable'])
    }
    else {
      if (fixture === 'context') {
        for (const [name, requests] of [['search', 3], ['terminal', 4]]) {
          const route = row.reading[name].routing
          assert.equal(route.matched, requests)
          assert.equal(route.withReminder, requests)
          assert.equal(route.queued, 0)
          assert.ok(route.titles > 0)
          assert.ok(route.unmatched > 0)
        }
      }
      assert.equal(row.reading.terminal.nonceLanded, true)
      assert.equal(row.reading.terminal.childObserved, true)
      assert.equal(row.reading.terminal.tokenSurvivorsAfterClose, 0)
      assert.ok(Number.isInteger(row.reading.terminal.elapsedMs.marker))
    }
    assert.doesNotMatch(output, /private|fixture|S7TERM|0000000000|pts\/|terminal 7/)
  })
}
