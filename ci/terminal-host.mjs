// Requires the locked host tree. Only the PTY transport is simulated.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { ToolNotFoundError } from '@deepseek-ai/dsh-tools'
import { workspaceStore } from '../tests/support/workspace-store.ts'
import TerminalService from '../src/host/wsl-terminal-service.ts'
import { apply as mountBackend, Config } from '../src/host/wsl-terminal-backend.ts'
import { apply as mountTool } from '../src/host/wsl-terminal-tool.ts'
import { classifyTerminal, scriptedTurn } from '../acceptance/lib/l4-terminal.mjs'

// Exercise the pinned web preset's actual user-role time reminder and
// the request conversion used on the L4 OpenAI-compatible route.
test('the first S7 tool survives the host pre-step reminder on the wire', async () => {
  const { apply } = await import('./deps/node_modules/@deepseek-ai/dsh-time-context/lib/index.js')
  const { convertMessages } = await import('./deps/node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js')
  let preStep
  await apply({
    sessionProjections: { register: async spec => ({ stateOf: spec.init }) },
    fiber: { assertActive() {} },
    on(event, fn) { assert.equal(event, 'agent/pre-step'); preStep = fn },
  }, { timeZone: 'UTC' })
  const model = { provider: 'l3stub', input: ['text'], id: 'l3-stub', api: 'openai-completions' }
  const key = 'S7SEARCH_fixture'
  const user = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Search ' + key }] }
  const step = await preStep({ agent: {}, turn: 1, step: 1, signal: new AbortController().signal },
    async () => ({ kind: 'continue', messages: [user] }))
  const messages = convertMessages(model, { messages: step.messages.map(({ role, content }) => ({ role, content, timestamp: 0 })) }, {})
  assert.deepEqual(messages.map(m => m.role), ['user', 'user'])
  assert.match(messages.at(-1).content[0].text, /^<system-reminder>/)
  const tool = { id: 's7_g_fixture', function: { name: 'grep' } }
  const turn = scriptedTurn(key, [{ tool_calls: [tool] }, { content: 'done' }])
  assert.equal((await turn.reply({ messages, tools: [tool] })).tool_calls?.[0], tool)
  assert.equal(turn.state.queued, 1)
})

async function exercise(t, mode, scoped = false) {
  const cwd = '//wsl.localhost/Ubuntu/tmp/fixture'
  workspaceStore(t, { [cwd]: { username: 'root' } })
  const ctx = new Context()
  const agent = { id: 'fixture', session: { header: { cwd } }, ctx }
  let tool, starts = 0, stops = 0, writes = 0
  ctx.provide('agents', { get: () => mode === 'owner' ? undefined : agent })
  ctx.provide('tools', { register(value) { tool = value } })
  ctx.provide('workingDirectory', { get: session => session.header.cwd })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access' }) })
  ctx.provide('subprocess', {
    async spawnTerminal(spec) {
      starts++
      assert.equal(spec.env.DSH_WSL_USER, 'root')
      assert.equal(spec.env.DSH_WSL_PTY_BOUND, '1')
      const output = new PassThrough()
      const { promise: done, resolve } = Promise.withResolvers()
      const exit = () => { output.end(); resolve({ exitCode: 0, signal: null }) }
      if (mode === 'exit') setImmediate(exit)
      else if (mode !== 'timeout') setImmediate(() => output.write('dsh> '))
      return {
        output, done, pid: 42,
        async inspectForeground() { return { processGroupId: 42, inputWaiting: true } },
        async write() { writes++; output.write('result\r\ndsh> ') },
        async terminate() { stops++; exit() },
      }
    },
  })
  if (mode !== 'service') {
    const service = new TerminalService(ctx)
    if (!ctx.get('terminals')) ctx.provide('terminals', service)
    if (mode !== 'backend') mountBackend(ctx, Config({
      backendType: 'wsl', shellDialect: 'bash', shellPath: 'node', shellArgs: ['wsl-relay.js'],
      idleSilenceMs: 25, pollIntervalMs: 5, timeoutMs: mode === 'timeout' ? 80 : 3000,
    }))
  }
  if (mode !== 'tool') mountTool(ctx)
  const texts = []
  const actions = [{ action: 'open', cwd: '/tmp/fixture' }, { action: 'send', text: 'fixture' }, { action: 'close' }]
  const steps = actions.map(args => ({ tool_calls: [{
    id: 's7_' + args.action + '_fixture', function: { name: 'wsl_terminal', arguments: JSON.stringify(args) },
  }] }))
  const turn = scriptedTurn('S7TERM_fixture', [...steps, { content: 'done' }])
  const request = { messages: [{ role: 'user', content: 'S7TERM_fixture' }], tools: [{ function: { name: 'wsl_terminal' } }] }
  for (const action of actions) {
    const call = scoped ? (await turn.reply(request)).tool_calls?.[0] : undefined
    if (scoped && !call) break
    const args = scoped ? JSON.parse(call.function.arguments) : action
    if (scoped && args.action !== 'open') assert.ok(args.session)
    try {
      if (!tool) throw new ToolNotFoundError('wsl_terminal', [])
      texts.push((await tool.execute(args, { agent: mode === 'no-agent' ? undefined : agent })).text)
    } catch (error) {
      texts.push('Error: ' + error.message)
    }
    if (scoped) {
      request.messages.push({ role: 'tool', tool_call_id: call.id, content: texts.at(-1) })
      if (writes) turn.mark('S7TERM_fixture')
    }
  }
  if (scoped && mode !== 'healthy') assert.equal(turn.state.terminal.fault, 'terminal-open')
  return { results: texts.map(classifyTerminal), starts, stops, writes }
}

for (const [mode, first] of Object.entries({
  'no-agent': 'owner-unavailable', tool: 'tool-unavailable', service: 'service-unavailable', owner: 'owner-unavailable',
  backend: 'backend-unavailable', timeout: 'startup-timeout', exit: 'startup-exit',
})) {
  test('S7 fault through the installed terminal stack: ' + mode, async t => {
    const { results, starts, stops, writes } = await exercise(t, mode)
    const startup = mode === 'timeout' || mode === 'exit'
    assert.deepEqual(results, [first, first, startup || mode === 'owner' || mode === 'backend' ? 'not-open' : first])
    assert.equal(starts, startup ? 2 : 0) // send with no current terminal attempts its own spawn
    assert.equal(stops, starts)
    assert.equal(writes, 0)
  })

  test('the scoped S7 stops after the first failed open: ' + mode, async t => {
    const { results, starts, stops, writes } = await exercise(t, mode, true)
    assert.deepEqual(results, [first])
    assert.equal(starts, mode === 'timeout' || mode === 'exit' ? 1 : 0)
    assert.equal(stops, starts)
    assert.equal(writes, 0)
  })
}

test('S7 open, send and close share one live owner and one PTY', async t => {
  const { results, starts, stops, writes } = await exercise(t, 'healthy')
  assert.equal(results[0], 'response')
  assert.ok(['response', 'inferred-idle'].includes(results[1]))
  assert.equal(results[2], 'closed')
  assert.deepEqual([starts, writes, stops], [1, 1, 1])
})

test('the scoped script keeps the real terminal ID through send and close', async t => {
  const { results, starts, stops, writes } = await exercise(t, 'healthy', true)
  assert.equal(results[0], 'response')
  assert.ok(['response', 'inferred-idle'].includes(results[1]))
  assert.equal(results[2], 'closed')
  assert.deepEqual([starts, writes, stops], [1, 1, 1])
})

test('a failed Windows session probe can still publish a searchable preset without the S7 terminal', () => {
  // Only the disposable subprocess sees a Windows platform and fake services.
  // The real plugin generates the preset. Neither spawn path starts a program.
  const script = `
    import { mkdtempSync, rmSync } from 'node:fs'
    import { tmpdir } from 'node:os'
    import { join } from 'node:path'
    import { createRequire } from 'node:module'
    import { scriptedTurn } from './acceptance/lib/l4-terminal.mjs'
    const home = mkdtempSync(join(tmpdir(), 's7-preset-'))
    process.env.DSH_HOME = home
    process.env.DSH_WSL_DISTRO = 'Fixture'
    delete process.env.DSH_WSL_PTY_SHELL
    const { apply } = createRequire(import.meta.url)('./lib/index.js')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const { promise, resolve } = Promise.withResolvers()
    const content = ['tool-bash', 'tool-fs', 'tool-fs-search'].map(id =>
      '- id: ' + id + '\\n  name: "@deepseek-ai/dsh-' + id + '"').join('\\n')
    let starts = 0
    const services = {
      webServer: { register: () => () => {} },
      agentPresets: {
        list: async () => [{ id: 'standard', name: 'Standard', order: 1 }],
        readDocument: async () => ({ agentPreset: 'standard', content, name: 'Standard' }),
        register: async preset => { resolve(preset); return async () => {} },
      },
      subprocess: {
        spawnTerminal: async () => ({ terminate: async () => {} }),
        spawn() { starts++; throw Error('simulated cold start') },
      },
    }
    const cleanups = []
    try {
      apply({
        get: name => services[name],
        effect(fn) { cleanups.push(fn()); return () => {} },
      }, { route: '/wsl-workspace/api' })
      const preset = await promise
      const rows = preset.plugins.find(row => row.id === 'wsl-world').config.map(row => row.id)
      const turn = scriptedTurn('S7TERM_test', [
        { tool_calls: [{ id: 's7_open_test', function: { name: 'wsl_terminal' } }] }, { content: 'done' },
      ])
      const reply = await turn.reply({
        messages: [{ role: 'user', content: 'S7TERM_test' }],
        tools: rows.includes('terminal-door') ? [{ function: { name: 'wsl_terminal' } }] : [],
      })
      console.log('S7_VERDICT=' + JSON.stringify({
        failedProbe: starts > 0, fallback: rows.includes('tool-bash'), search: rows.includes('search-wsl'),
        terminal: rows.includes('terminal-door'), fault: turn.state.terminal.fault, issued: !!reply.tool_calls,
      }))
    } finally {
      for (const dispose of cleanups) if (typeof dispose === 'function') await dispose()
      rmSync(home, { recursive: true, force: true })
    }
  `
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 15_000,
  })
  const verdict = /^S7_VERDICT=(.+)$/m.exec(output)
  assert.ok(verdict)
  assert.deepEqual(JSON.parse(verdict[1]), {
    failedProbe: true, fallback: true, search: true, terminal: false, fault: 'tool-unavailable', issued: false,
  })
})
