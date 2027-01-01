import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectCdp, waitForVariants } from '../acceptance/lib/l4-gui.mjs'
import { classifyTerminal, observeTerminal, scriptedTurn, waitTurn } from '../acceptance/lib/l4-terminal.mjs'

test('the S1 probe keeps environment, UI, launcher and cleanup failures distinct', t => {
  const dir = mkdtempSync(join(tmpdir(), 's1-probe-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const trace = join(dir, 'trace.json')
  const guest = 'a'.repeat(16)
  // Only the transport, browser and guest are stand-ins. Run the real probe and its assertions.
  const oracle = `
    export const nonce = () => '${guest}'
    export const wsl = async cmd => ({
      code: cmd.startsWith('rm ') && process.env.SCENARIO === 'cleanup' ? 1 : 0,
      text: cmd.startsWith('mkdir ') ? '1000\\n1:2' : '1:2',
    })
    export const readBytes = async () => {
      const path = process.env.SCENARIO === 'cwd' ? '/wrong' : '/tmp/dsh-l4-ws-${guest}'
      return Buffer.from(['${guest}', 'Ubuntu', '1000', path, path, '1:2', ''].join('\\n'))
    }
    export function expect(ok, reading, message) { if (!ok) throw Error(message) }
    export const emit = (id, value) => console.log(JSON.stringify({ id, ...value }))
  `
  const gui = `
    export const connectCdp = async () => ({ until: async () => process.env.SCENARIO !== 'ui', close() {} })
    export const dismissDialogs = async () => {}
    export const waitForVariants = async () => {}
    export const createAndSelectWorkspace = async () => ({ selected: true })
    export const sendPrompt = async () => ({ ok: true })
    export const sleep = async () => {}
  `
  const script = `
    import { registerHooks } from 'node:module'
    globalThis.fetch = async () => ({ json: async () => ({ ok: true, sessions: 1 }) })
    const sources = ${JSON.stringify({ '../lib/oracle.mjs': oracle, '../lib/l4-gui.mjs': gui })}
    registerHooks({ resolve(specifier, ctx, next) {
      if (Object.hasOwn(sources, specifier)) return {
        shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(sources[specifier]),
      }
      return next(specifier, ctx)
    } })
    await import('./acceptance/probes/p16-s1-normal.mjs')
  `
  for (const scenario of ['complete', 'cwd', 'ui', 'launchers', 'cleanup']) {
    writeFileSync(trace, JSON.stringify({ workspace: 'dsh-l4-ws-' + guest, count: scenario === 'launchers' ? 2 : 1, isolated: true }))
    const row = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8', stdio: 'pipe', windowsHide: true,
      env: { ...process.env, SCENARIO: scenario, DSH_DRILL_HOST_URL: 'fixture', DSH_DRILL_DISTRO: 'Ubuntu',
        DSH_DRILL_EXPECT_REALM: '1', DSH_DRILL_LAUNCHES: trace },
    }))
    assert.equal(row.id, 'S1-NORMAL')
    assert.equal(row.ok, scenario === 'complete')
    assert.equal(row.reading.nonceLanded, true)
    assert.equal(row.reading.distroMatches, true)
    assert.equal(row.reading.cwdMatches, scenario !== 'cwd')
    assert.equal(row.reading.uiSignal, scenario !== 'ui')
    assert.equal(row.reading.launchMatches, scenario !== 'launchers')
    assert.equal(row.reading.cleanup, scenario !== 'cleanup')
    assert.doesNotMatch(JSON.stringify(row), /\/tmp|wrong|Ubuntu|1000/)
  }
})

test('cold preset discovery must finish and produce at least one variant', async () => {
  for (const result of [false, { state: 'unavailable' }, { state: 'ok', produced: 0 }]) {
    await assert.rejects(waitForVariants({ until: async () => result }), /not ready/)
  }
  await waitForVariants({ until: async () => ({ state: 'ok', produced: 1 }) })
})

test('a stalled CDP call rejects at its deadline and closes the connection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let socket
  class FakeSocket extends EventTarget {
    static OPEN = 1
    readyState = 1
    constructor() {
      super()
      socket = this
      queueMicrotask(() => this.dispatchEvent(new Event('open')))
    }
    send() {}
    close() {
      this.readyState = 3
      this.dispatchEvent(new Event('close'))
    }
  }
  t.mock.method(globalThis, 'fetch', async () => ({ json: async () => [{ type: 'page', url: 'about:blank' }] }))
  const original = globalThis.WebSocket
  t.after(() => { globalThis.WebSocket = original })
  globalThis.WebSocket = FakeSocket
  const pending = connectCdp('http://fixture.invalid', 'http://fixture.invalid')
  await new Promise(resolve => setImmediate(resolve))
  const rejected = assert.rejects(pending, /CDP timeout: Page.enable/)
  t.mock.timers.tick(30_000)
  await rejected
  assert.equal(socket.readyState, 3)
})

function terminalScenario({ failed = false, signal = true, marked = true } = {}) {
  const terminal = {}, snapshots = []
  const call = action => ({ tool_calls: [{ id: 's7_' + action + '_fixture', function: { name: 'wsl_terminal' } }] })
  const texts = failed ? ['Error: startup timeout', 'Error: no terminal is open', 'Error: other']
    : ['[terminal 1 is open — send]', 'output', '[terminal 1 closed]']
  observeTerminal(terminal, call('open'), [], 110)
  observeTerminal(terminal, call('send'), texts.slice(0, 1), 120)
  observeTerminal(terminal, call('send'), texts.slice(0, 1), 125)
  let clock = 130
  const result = waitTurn({
    state: async () => ({ terminal, queued: 0, toolResults: 3 }),
    ui: async () => signal && clock >= 630 ? 'completed' : 'waiting',
    last: async () => texts, marker: async () => marked, finalText: 'completed', expectedTools: 3,
    sleep: async ms => { clock += ms }, now: () => clock, start: 100,
    progress: snapshot => snapshots.push(JSON.parse(snapshot)),
  })
  return { result, snapshots }
}

test('S7 separates open, readable, send, marker and UI, with no tool text in diagnostics', async () => {
  const { result, snapshots } = terminalScenario()
  const { reading } = await result
  assert.deepEqual(reading.elapsedMs, { open: 10, readable: 20, send: 20, marker: 30, ui: 530 })
  assert.deepEqual(snapshots.at(-1), reading.elapsedMs)
  assert.doesNotMatch(JSON.stringify(reading), /terminal 1|output/)
  assert.equal(classifyTerminal('PTY shell exited during startup'), 'startup-exit')
  const failed = await terminalScenario({ failed: true, marked: false }).result
  assert.deepEqual(failed.reading.results, ['startup-timeout', 'not-open', 'error'])
  assert.equal(failed.reading.elapsedMs.readable, null)
  assert.equal(failed.reading.elapsedMs.marker, null)
})

test('S7 timeout preserves an independently observed marker without claiming UI success', async () => {
  await assert.rejects(terminalScenario({ signal: false }).result, error => {
    assert.equal(error.message, 'turn timeout')
    assert.equal(error.reading.elapsedMs.marker, 30)
    assert.equal(error.reading.elapsedMs.ui, null)
    return true
  })
})

test('a lost UI connection cannot leak its error or turn the probe green', async () => {
  await assert.rejects(waitTurn({
    state: async () => ({ terminal: { open: 5 }, toolResults: 0, queued: 3 }),
    ui: async () => { throw Error('disconnected: private fixture') },
    expectedTools: 3, now: () => 10, start: 0,
  }), error => {
    assert.equal(error.message, 'turn observation failed')
    assert.equal(error.reading.elapsedMs.open, 5)
    assert.equal(error.reading.elapsedMs.ui, null)
    assert.doesNotMatch(JSON.stringify(error.reading), /fixture/)
    return true
  })
})

function turnFixture() {
  const key = 'S7TERM_fixture'
  const steps = ['open', 'send', 'close'].map(action => ({
    tool_calls: [{ id: 's7_' + action + '_fixture', function: { name: 'wsl_terminal', arguments: JSON.stringify({ action }) } }],
  }))
  steps.push({ content: 'done' })
  const request = {
    messages: [{ role: 'tool', content: 'previous' }, { role: 'user', content: [{ text: key }] }],
    tools: [{ function: { name: 'wsl_terminal' } }],
  }
  const add = (action, content) => request.messages.push({ role: 'tool', content, tool_call_id: 's7_' + action + '_fixture' })
  return { key, steps, add, request, turn: scriptedTurn(key, steps) }
}

test('late sessions and title requests cannot steal or overwrite S7 calls, and close waits for the right marker', async () => {
  const { turn, request, add, key, steps } = turnFixture()
  const late = { messages: [{ role: 'user', content: 'other' }, { role: 'tool', content: 'Error: private' }] }
  await turn.reply(late)
  await turn.reply(request, true)
  assert.equal(turn.state.queued, 4)
  assert.equal(await turn.reply(request), steps[0])
  add('open', '[terminal 1 is open — send]')
  assert.equal(await turn.reply(request), steps[1])
  assert.deepEqual(JSON.parse(steps[1].tool_calls[0].function.arguments), { action: 'send', session: '1' })
  add('send', '[nothing was written for ~1200 ms]')
  let closing = false
  const close = turn.reply(request).then(step => { closing = true; return step })
  turn.mark('previous')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(closing, false)
  turn.mark(key)
  assert.equal(await close, steps[2])
  assert.deepEqual(JSON.parse(steps[2].tool_calls[0].function.arguments), { action: 'close', session: '1' })
  add('close', '[terminal 1 closed]')
  assert.equal(await turn.reply(request), steps[3])
  await turn.reply(late)
  assert.deepEqual(turn.state.texts.map(classifyTerminal), ['response', 'inferred-idle', 'closed'])
  assert.equal(turn.state.queued, 0)
  assert.doesNotMatch(JSON.stringify(turn.state.terminal), /fixture|private|terminal 1/)
})

test('a stale or quoted key cannot select a script through reminders', async () => {
  const { request, turn, key, steps } = turnFixture()
  const reminder = '<system-reminder>\nfixture\n</system-reminder>'
  for (const content of ['new prompt', key + '2', 'prefix' + key, reminder + ' more', [{ type: 'image' }],
    [{ type: 'text', text: reminder }, { type: 'text', text: 'new prompt' }]]) {
    const messages = [...request.messages, { role: 'user', content }, { role: 'user', content: reminder }]
    assert.equal((await turn.reply({ ...request, messages })).tool_calls, undefined)
  }
  const quoted = [{ role: 'user', content: '<system-reminder>\n' + key + '\n</system-reminder>' }]
  assert.equal((await turn.reply({ ...request, messages: quoted })).tool_calls, undefined)
  assert.equal(turn.state.queued, 4)
  assert.equal(await turn.reply(request), steps[0])
})

test('wrong, duplicate and unavailable calls fail closed, without leaking a model request', async () => {
  for (const mode of ['wrong', 'duplicate', 'unavailable']) {
    const { request, turn, add } = turnFixture()
    await turn.reply(request)
    if (mode !== 'duplicate') add(mode === 'wrong' ? 'other' : 'open', 'private fixture')
    if (mode === 'unavailable') request.tools = []
    assert.equal((await turn.reply(request)).tool_calls, undefined)
    await assert.rejects(waitTurn({ state: async () => turn.state }), error => {
      assert.equal(error.reading.fault, mode === 'unavailable' ? 'tool-unavailable' : 'call-order')
      assert.doesNotMatch(JSON.stringify(error.reading), /private|fixture/)
      return true
    })
  }
})

test('a missing command marker cannot deadlock close and never supplies a successful reading', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { request, add, turn, steps } = turnFixture()
  await turn.reply(request)
  add('open', '[terminal 1 is open — send]')
  await turn.reply(request)
  add('send', 'no marker')
  const closing = turn.reply(request)
  t.mock.timers.tick(6000)
  assert.equal(await closing, steps[2])
  assert.equal(turn.state.queued, 1)
  const result = await terminalScenario({ marked: false }).result
  assert.equal(result.reading.elapsedMs.marker, null)
})

test('failed or ambiguous open never authorizes an implicit second PTY', async () => {
  for (const text of ['Error: startup timeout', 'private', '[terminal 1 is open]\n[terminal 2 is open]']) {
    const { turn, request, add } = turnFixture()
    await turn.reply(request)
    add('open', text)
    assert.equal((await turn.reply(request)).tool_calls, undefined)
    assert.equal(turn.state.terminal.fault, 'terminal-open')
    assert.equal(turn.state.terminal.send, undefined)
    assert.equal(turn.state.queued, 3)
  }
})

test('a rewritten open receipt cannot redirect close to a different session', async () => {
  const { turn, request, add } = turnFixture()
  await turn.reply(request)
  add('open', '[terminal 1 is open]')
  await turn.reply(request)
  request.messages.at(-1).content = '[terminal 2 is open]'
  add('send', 'ok')
  assert.equal((await turn.reply(request)).tool_calls, undefined)
  assert.equal(turn.state.terminal.fault, 'call-order')
})
