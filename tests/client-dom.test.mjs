/**
 * G2 — the client's interaction states, rendered (issue #101).
 *
 * Mounts the shipped bundle (lib/client.js) with real React in jsdom: injected-face tests missed
 * #49, #52 and #99, whose defects existed only in what the component drew. A stale committed bundle
 * is intentional; verify-lib-sync keeps it equal to src/. Covers healthy/failure/browse states,
 * delayed responses, busy cancellation, help/Retry, distribution switching and host menu mirrors.
 * jsdom/react are devDependencies; the bundle still takes React from the host's loader.
 */
import nodeTest from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const test = Object.assign((name, optionsOrFn, fn) => {
  const options = typeof optionsOrFn === 'function' ? {} : optionsOrFn
  const run = typeof optionsOrFn === 'function' ? optionsOrFn : fn
  return nodeTest(name, { ...options, timeout: Math.min(options.timeout ?? 10_000, 3_000) }, run)
}, nodeTest)

// Resolution is CJS on purpose: it keeps this file runnable from a checkout whose `node_modules`
// has not been reified (the maintainer machine), because `NODE_PATH` is honoured by `require` and
// not by `import`. In CI the same specifiers resolve from the ordinary `npm ci` tree.
const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  pretendToBeVisual: true,
  url: 'http://localhost/',
})
globalThis.window = dom.window
globalThis.document = dom.window.document
// Node ships its own `navigator` (a getter, and not configurable on every release). React does not
// need it, so a refusal here is not a failure — the DOM's document is what the renderer reads.
try {
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
} catch { /* keep the runtime's own navigator */ }
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Node = dom.window.Node
globalThis.Event = dom.window.Event
globalThis.MouseEvent = dom.window.MouseEvent
globalThis.KeyboardEvent = dom.window.KeyboardEvent
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const React = require('react')
const ReactDOMClient = require('react-dom/client')
const { createRoot } = ReactDOMClient
const jsxRuntime = require('react/jsx-runtime')
// Platform-module stubs preserve the shipped components' observable contracts.
const primitives = {
  Tooltip: ({ label, children }) => React.cloneElement(children, { 'data-tooltip': label }),
  IconRightUpOutlineRegular: () => React.createElement('svg', { 'data-icon': 'right-up' }),
  Toast: ({ text, tone, onDone }) => React.createElement('div', {
    className: 'host-toast', 'data-tone': tone, onClick: () => onDone(),
  }, String(text)),
}
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const loadModule = specifier => {
  if (specifier === 'react') return React
  if (specifier === 'react/jsx-runtime') return jsxRuntime
  if (specifier === 'react-dom/client') return ReactDOMClient
  if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitives
  throw new Error(`unexpected require(${specifier})`)
}

/**
 * Mount the shipped client over a scripted host. Every dialog route can succeed or refuse; function
 * answers receive call params so one distribution can fail while another succeeds. Module state
 * (session storage and notices) is reset per mount, and callers must dispose every root.
 */
function mount(scenario, { wide = true } = {}) {
  const calls = []
  const requests = []
  // The plugin keeps two pieces of module state — the per-session opt-out list
  // (in session storage) and the notice on screen. Both outlive one test's root,
  // so a mount that inherited them would not be describing a fresh page.
  try {
    dom.window.sessionStorage.clear()
  } catch { /* no storage in this engine: the in-memory fallback is per-process */ }
  /** The params of one host call, for an answer that depends on them. */
  const paramsOf = init => (JSON.parse(init.body).params ?? {})
  globalThis.fetch = async (_url, init) => {
    const { method } = JSON.parse(init.body)
    calls.push(method)
    requests.push({ method, params: paramsOf(init) })
    // Function answers receive params; a refusal exercises the host's error envelope.
    const raw = scenario[method]
    const answer = typeof raw === 'function' ? raw(paramsOf(init)) : raw
    if (answer === 'refuse') {
      return { ok: true, status: 200, json: async () => ({ ok: false, error: `${method} refused by the host` }) }
    }
    if (answer && answer.then !== undefined) return answer
    return { ok: true, status: 200, json: async () => ({ ok: true, value: answer ?? [] }) }
  }

  let component
  let face
  let dictionaries = {}
  /** Contributions by seat, for the exits' tests. */
  const seats = new Map()
  /** The agent-preset swaps the plugin asked the host for, in order. */
  const selectCalls = []
  /** The sessions list store the plugin reads; a test mutates it and calls `notifyList`. */
  const listState = scenario.listState ?? { ids: [], byId: {} }
  let listListener = null
  const services = {
    sessions: {
      list: {
        getSnapshot: () => listState,
        subscribe: fn => { listListener = fn; return () => { listListener = null } },
      },
    },
    workspaces: scenario.workspaces ?? { create: async () => ({ workspaceId: 'w1' }), startSession: () => {} },
    'remote.agentPresets': {
      list: async () => ({
        ok: true,
        value: {
          presets: scenario.presets === 'none'
            ? [{ id: 'standard', isDefault: true }]
            : [{ id: 'standard', isDefault: true }, { id: 'wsl-standard' }, { id: 'wsl-code' }],
        },
      }),
      // A preset locks once its session has output; the exit must surface that refusal.
      select: async (sessionId, agentPreset) => {
        selectCalls.push({ sessionId, agentPreset })
        if (scenario.selectRefuses === true) return { ok: false, error: { message: 'agent-preset-locked' } }
        return { ok: true }
      },
    },
    uiWorkspace: { startSession: () => {} },
  }
  const ctx = {
    get: key => services[key],
    // Real disposers, collected: the runtime ties an effect and a slot
    // contribution to the plugin's fiber, so a test that leaves them mounted
    // would run several instances of the mirrors over one document at once —
    // which no page does.
    effects: [],
    effect: fn => { const disposer = fn(); if (typeof disposer === 'function') ctx.effects.push(disposer); return () => {} },
    inject: (deps, callback) => { if (deps.every(dep => services[dep] !== undefined)) callback(ctx) },
    locale: {
      register: (_namespace, dictionary) => { dictionaries = dictionary; return () => {} },
      bind: () => key => dictionaries.zh?.[key] ?? key,
    },
    slots: {
      inject: (_name, fn) => { const disposer = fn(); if (typeof disposer === 'function') ctx.effects.push(disposer); },
      register: (config, Component) => {
        const injected = config.inject === undefined ? {} : config.inject()
        seats.set(config.name, { config, Component, injected })
        // The footer remains the default dialog; seat-only contributions have no inject face.
        if (config.name === 'sidebar.footer.action') { face = injected; component = Component }
        return () => {}
      },
    },
  }

  let plugin
  dom.window.__ModuleLoader__ = { load: mod => { plugin = mod.factory(loadModule) } }
  // The DOM's timers, not the host's: the bundle arms a 60-second roster refresh and the process
  // must be allowed to exit.
  const setInterval = dom.window.setInterval
  dom.window.setInterval = () => 1
  dom.window.clearInterval = () => {}
  try {
    new Function('window', 'document', 'require', source)(dom.window, globalThis.document, loadModule)
    plugin.apply(ctx)
  } finally {
    dom.window.setInterval = setInterval
  }

  // Each mount owns a fresh root; unmount() removes its document mirrors before the next test.
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const act = React.act
  const interact = async (scope, selector, change) => {
    const element = scope.querySelector(selector)
    assert.ok(element !== null, `nothing matches ${selector} — rendered: ${scope.innerHTML.slice(0, 400)}`)
    await act(async () => { change(element) })
    await act(flush)
    return element
  }
  const click = (scope, selector) => interact(scope, selector, element => {
    element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
  return {
    container, root, face, calls, requests, act, seats, selectCalls, listState,
    zh: () => dictionaries.zh ?? {},
    /** Fire the session-list subscription the way a store change would. */
    notifyList: () => { listListener?.() },
    /** Render a contributed seat with its inject face merged over the host's owner share. */
    async renderSeat(name, props, within = document.body) {
      const seat = seats.get(name)
      assert.ok(seat !== undefined, `nothing was contributed to ${name}`)
      const seatContainer = document.createElement('div')
      within.appendChild(seatContainer)
      const seatRoot = createRoot(seatContainer)
      await act(async () => { seatRoot.render(React.createElement(seat.Component, { ...seat.injected, ...props })) })
      await act(flush)
      return {
        container: seatContainer,
        click: selector => click(seatContainer, selector),
        dispose() { seatRoot.unmount(); seatContainer.remove() },
      }
    },
    async render() {
      await act(async () => { root.render(React.createElement(component, { wide, ...face })) })
      await act(flush)
    },
    click: selector => click(container, selector),
    /** Choose a value in a `<select>` the way a user does: set it, then let React see the change. */
    select: (selector, value) => interact(container, selector, element => {
      element.value = value
      element.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    }),
    /** Use the native setter so React observes text input rather than only the DOM value. */
    input: (selector, value) => interact(container, selector, element => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(element, value)
      element.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    }),
    async escape() {
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }))
      })
      await act(flush)
    },
    // Root first, then effect/seat disposers, so mirrors cannot trim the next test's menus.
    async unmount() {
      await act(async () => { root.unmount() })
      for (const disposer of ctx.effects.splice(0).reverse()) disposer()
    },
    forceDispose() {
      container.remove()
      for (const disposer of ctx.effects.splice(0).reverse()) disposer()
    },
  }
}

/** The default scenario: a healthy install with one distribution and one directory. */
function healthy(overrides = {}) {
  return {
    variantStatus: { state: 'ok', produced: 6, sources: 6, failed: [], truncated: 0, generation: 1, at: 1 },
    listDistros: ['Ubuntu-24.04'],
    listDir: { path: '/', parent: null, entries: [{ name: 'home', kind: 'directory' }] },
    describe: { version: '0.7.8', releases: [] },
    wslConnectionCheck: ({ distro, username }) => ({ status: 'connected', distro, ...(username ? { username } : {}) }),
    ...overrides,
  }
}

/** Open the dialog and let the open pass settle. */
async function open(client) {
  await client.render()
  await client.click('.dww-action')
}

/** Mount, optionally open, and always tear down one real React tree. */
async function withClient(scenario, run, { wide = true, opened = true } = {}) {
  const client = mount(scenario, { wide })
  let failed = false
  try {
    if (opened) await open(client)
    else await client.render()
    return await run(client)
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (failed) client.forceDispose()
    else await client.unmount()
  }
}

const query = (client, selector) => client.container.querySelector(selector)
const text = (client, selector) => query(client, selector)?.textContent ?? ''
const options = client => [...client.container.querySelectorAll('.dww-select option')].map(option => option.textContent)

/** Hold one HTTP response so a test can settle it after the selected target changes. */
function deferredReply() {
  let settle
  const promise = new Promise(resolve => { settle = resolve })
  return {
    promise,
    release(value) { settle({ ok: true, status: 200, json: async () => ({ ok: true, value }) }) },
  }
}

const connectionCalls = client => client.requests.filter(request => request.method === 'wslConnectionCheck')
const connectionState = client => client.container.querySelector('.dww-connection-chip')?.getAttribute('data-state')


/**
 * Arm one debounce timer without waiting for it. The dialog delays a username check by 300 ms; the timer
 * is captured here, fired inside `act`, and the delay itself is asserted, so what the test proves is
 * unchanged (nothing is sent before the timer fires, the check runs when it does) and the wall clock is
 * not spent twice in real time.
 */
async function armDebounce (client, type) {
  const real = globalThis.setTimeout
  const pending = []
  globalThis.setTimeout = (fn, ms, ...args) => (ms >= 300 ? (pending.push({ ms, fn: () => fn(...args) }), 0) : real(fn, ms, ...args))
  try {
    await type()
    return {
      pending,
      async fire () { await client.act(() => { for (const timer of pending.splice(0)) timer.fn() }) },
      restore () { globalThis.setTimeout = real },
    }
  } catch (error) {
    globalThis.setTimeout = real
    throw error
  }
}

// One mounted dialog, four states it must tell apart: a pending selection, a failure (three readable
// reasons) with its Check, a switched target whose late answer must not win, and a reopen that does not
// inherit the earlier green. Four separate mounts re-rendered the same plugin tree per phase.
test('WSL connection states through one mounted dialog: pending, failed, switched, reopened', { timeout: 20_000 }, async () => {
  const distributions = deferredReply()
  const checks = []
  const scenario = healthy({
    listDistros: distributions.promise,
    wslConnectionCheck: params => {
      const reply = deferredReply()
      checks.push({ params, reply })
      return reply.promise
    },
  })
  await withClient(scenario, async client => {
    assert.equal(connectionCalls(client).length, 0, 'there is no target to check while the distribution list is pending')
    assert.notEqual(connectionState(client), 'connected')
    distributions.release(['Ubuntu-24.04', 'Debian'])
    await client.act(flush)
    assert.deepEqual(connectionCalls(client).map(call => call.params), [{ distro: 'Ubuntu-24.04' }])
    assert.equal(connectionState(client), 'checking', 'pending command execution is never a success')
    await client.click('.dww-connection-chip')
    assert.match(text(client, '.dww-connection-status'), /检查/)
    assert.equal(client.container.querySelectorAll('[download]').length, 0, 'the connection panel does not download account overlays')
    assert.ok(!client.calls.some(name => /^headlessAuth/.test(name)), 'WSL connectivity does not query the DeepSeek account')
    checks.at(-1).reply.release({ status: 'connected', distro: 'Ubuntu-24.04' })
    await client.act(flush)
    assert.equal(connectionState(client), 'connected')
    assert.match(text(client, '.dww-connection-status'), /WSL/)
    assert.equal(connectionCalls(client).length, 1, 'opening the panel does not perform a second check')

    await client.escape()
    assert.equal(query(client, '.dww-card'), null)
    scenario.wslConnectionCheck = { status: 'failed', reason: 'connection-failed', distro: 'Ubuntu-24.04' }
    const reopened = connectionCalls(client).length
    await client.click('.dww-action')
    assert.equal(connectionCalls(client).length, reopened + 1, 'reopening checks again instead of retaining the earlier green')
    assert.equal(connectionState(client), 'failed', 'the new open uses its own answer')
    await client.click('.dww-connection-chip')

    for (const reason of ['timeout', 'unavailable', 'connection-failed']) {
      scenario.wslConnectionCheck = { status: 'failed', reason, distro: 'Ubuntu-24.04' }
      const before = connectionCalls(client).length
      await client.click('.dww-connection-check')
      assert.equal(connectionCalls(client).length, before + 1, `Check must contact the host again (${reason})`)
      assert.equal(connectionState(client), 'failed', reason)
      const status = text(client, '.dww-connection-status').trim()
      assert.notEqual(status, '', `${reason} must carry a sentence`)
      assert.doesNotMatch(status, /connection\.status\./, 'a translation key is not a failure message')
      if (reason === 'timeout') assert.match(status, /超时/)
      if (reason === 'unavailable') assert.match(status, /不可用|无法|未安装|不可访问/)
    }
    scenario.wslConnectionCheck = { status: 'connected', distro: 'Ubuntu-24.04' }
    await client.click('.dww-connection-check')
    assert.equal(connectionState(client), 'connected', 'a successful retry replaces the failure')

    const first = deferredReply()
    const second = deferredReply()
    scenario.wslConnectionCheck = params => (params.distro === 'Debian' ? second.promise : first.promise)
    await client.click('.dww-connection-check')
    await client.select('.dww-select', 'Debian')
    assert.notEqual(connectionState(client), 'connected', 'the previous target cannot supply a green state')
    assert.equal(connectionCalls(client).at(-1).params.distro, 'Debian')
    first.release({ status: 'connected', distro: 'Ubuntu-24.04' })
    await client.act(flush)
    assert.equal(connectionState(client), 'checking', 'a late result for Ubuntu cannot mark Debian as connected')
    second.release({ status: 'failed', reason: 'connection-failed', distro: 'Debian' })
    await client.act(flush)
    assert.equal(connectionState(client), 'failed')
  })
})

test('editing the Linux user retires a green WSL result and ignores the prior user response', { timeout: 10_000 }, async () => {
  const alice = deferredReply()
  const bob = deferredReply()
  await withClient(healthy({ wslConnectionCheck: ({ distro, username }) => (
    username === 'alice' ? alice.promise : username === 'bob' ? bob.promise : { status: 'connected', distro }
  ) }), async client => {
    assert.equal(connectionState(client), 'connected')
    const aliceTimer = await armDebounce(client, () => client.input('#dww-username', 'alice'))
    try {
      assert.equal(aliceTimer.pending.length, 1, 'typing a user arms one debounce timer')
      assert.ok(aliceTimer.pending[0].ms >= 300, 'the username check is delayed, not immediate')
      assert.equal(connectionState(client), 'checking', 'typing a different user immediately retires the default user result')
      assert.equal(connectionCalls(client).length, 1, 'nothing is sent before the timer fires')
      await aliceTimer.fire()
    } finally { aliceTimer.restore() }
    await client.act(flush)
    assert.equal(connectionCalls(client).at(-1).params.username, 'alice')

    const bobTimer = await armDebounce(client, () => client.input('#dww-username', 'bob'))
    try {
      assert.equal(bobTimer.pending.length, 1)
      assert.equal(connectionCalls(client).at(-1).params.username, 'alice', 'Bob is not sent before his timer fires')
      await bobTimer.fire()
    } finally { bobTimer.restore() }
    await client.act(flush)
    assert.equal(connectionCalls(client).at(-1).params.username, 'bob')

    alice.release({ status: 'connected', distro: 'Ubuntu-24.04', username: 'alice' })
    await client.act(flush)
    assert.equal(connectionState(client), 'checking', 'Alice cannot turn Bob green')
    bob.release({ status: 'connected', distro: 'Ubuntu-24.04', username: 'bob' })
    await client.act(flush)
    assert.equal(connectionState(client), 'connected')
  })
})

test('a healthy install opens the dialog and draws no error row at all', { timeout: 10_000 }, async () => {
  // #99: the row rendered on every healthy open because `undefined !== null`. The assertion is on
  // absence *and* on the surrounding state, so a component that fails to open cannot pass it.
  await withClient(healthy(), async client => {
    assert.ok(query(client, '.dww-card') !== null, 'the dialog must open')
    assert.ok(query(client, '.dww-error') === null,
      `an error row was drawn on a healthy install: ${query(client, '.dww-error')?.outerHTML ?? ''}`)
    assert.ok(query(client, '.dww-retry') === null, 'no retry control without a failure')
    assert.deepEqual(options(client), ['Ubuntu-24.04'], 'the distribution list is what the host answered')
    assert.equal(client.container.querySelectorAll('.dww-dir-row').length, 1, 'the directory tree filled')
  })
})

test('a failed browse on one distribution is retired by a successful one on another', async () => {
  // Stale-message regression: a successful browse must retire the failure it replaces.
  await withClient(healthy({
    listDistros: ['Ubuntu-22.04', 'Ubuntu-24.04'],
    listDir: params => (params.distro === 'Ubuntu-24.04'
      ? 'refuse'
      : { path: params.path, parent: null, entries: [{ name: 'home', kind: 'directory' }] }),
  }), async client => {
    assert.ok(query(client, '.dww-error') === null, 'the healthy open draws no row')
    await client.select('.dww-select', 'Ubuntu-24.04')
    const strip = query(client, '.dww-error')
    assert.ok(strip !== null, 'the refused listing must draw a row')
    assert.match(strip.textContent ?? '', new RegExp(client.zh()['error.loadDir'].slice(0, 6)),
      `the row must name the browse failure, got: ${strip.textContent}`)
    await client.select('.dww-select', 'Ubuntu-22.04')
    assert.ok(query(client, '.dww-error') === null,
      'a successful browse must retire the browse failure it replaces')
    assert.ok(client.container.querySelectorAll('.dww-dir-row').length >= 1, 'and the listing is what loaded')
  })
})

test('the trigger stays in the tree while the dialog is open, out of the tab order', { timeout: 10_000 }, async () => {
  // #98: aria-modal removes the trigger from the tab order, not from the document.
  await withClient(healthy(), async client => {
    const trigger = query(client, '.dww-action')
    assert.ok(trigger !== null, 'the trigger must remain mounted')
    assert.equal(trigger.getAttribute('aria-hidden'), 'true')
    assert.equal(trigger.getAttribute('tabindex'), '-1')
    assert.match(trigger.textContent, /WSL工作区/, 'the wide form carries the label')
  })
})

const presetFailure = {
  state: 'partial', produced: 5, sources: 6, generation: 2, at: 1, truncated: 0,
  failed: [{ id: 'wsl-code', source: 'modes/code/agent-preset.yaml', reason: "Cannot find module 'js-yaml'" }],
}
// @risk S-CLIENT/empty-error rep=empty:text role=negative
test('a preset failure names the variant and the host\'s own reason', { timeout: 10_000 }, async () => {
  // #52: the rendered row must carry the host's variant, reason and count, not a generic sentence.
  await withClient(healthy({ variantStatus: presetFailure, presets: 'none' }), async client => {
    const strip = query(client, '.dww-error')
    assert.ok(strip !== null, 'a generation failure must draw a row')
    const rendered = strip.textContent ?? ''
    assert.match(rendered, /wsl-code/, `the row must name the variant, got: ${rendered}`)
    assert.match(rendered, /Cannot find module 'js-yaml'/, `the row must carry the host's reason, got: ${rendered}`)
    assert.match(rendered, /5\/6/, `the row must carry the host's own count, got: ${rendered}`)
    assert.ok(query(client, '.dww-retry') !== null, 'a failure offers Retry')
  })
})

const failureCases = [
  {
    name: 'a refused distro list', scenario: healthy({ listDistros: 'refuse' }), key: 'error.loadDistros',
    length: 8, extra: client => {
      assert.ok(query(client, '.dww-card') !== null, 'the dialog stays open')
      assert.ok(query(client, '#dww-path') !== null, 'the form is still there')
    },
  },
  {
    name: 'a directory that cannot be listed', scenario: healthy({ listDir: 'refuse' }), key: 'error.loadDir',
    length: 6, extra: (client, strip) => assert.doesNotMatch(
      strip.textContent ?? '', new RegExp(client.zh()['error.loadDistros'].slice(0, 6)),
      'the distro failure is a different fact and must not be reported for a browse',
    ),
  },
]
for (const failure of failureCases) {
  test(`${failure.name} is reported in words and leaves the form usable`, { timeout: 10_000 }, async () => {
    await withClient(failure.scenario, async client => {
      const strip = query(client, '.dww-error')
      assert.ok(strip !== null, 'a host refusal must draw a row')
      assert.match(strip.textContent ?? '', new RegExp(client.zh()[failure.key].slice(0, failure.length)),
        `the row must carry the host-facing sentence, got: ${strip.textContent}`)
      failure.extra(client, strip)
    })
  })
}

test('Escape closes an idle dialog and is ignored while a create is in flight', { timeout: 10_000 }, async () => {
  // A busy dialog must not be dismissible: the host call would still create a workspace.
  const pending = deferredReply()
  await withClient(healthy({ check: () => pending.promise }), async client => {
    await client.escape()
    assert.equal(query(client, '.dww-card'), null, 'Escape closes an idle dialog')
    await client.click('.dww-action')
    await client.click('.dww-btn--primary')
    assert.equal(query(client, '.dww-btn--primary').disabled, true, 'the create is in flight')
    await client.escape()
    assert.ok(query(client, '.dww-card') !== null, 'Escape must not close a busy dialog')
    pending.release({ exists: true, isDirectory: true })
  })
})

test('the help panel opens over the form and closing it restores the same message', { timeout: 10_000 }, async () => {
  // Help replaces the body; closing it must restore the same error, not a cleared one.
  await withClient(healthy({ listDistros: 'refuse' }), async client => {
    const before = text(client, '.dww-error')
    await client.click('.dww-help-btn')
    assert.equal(query(client, '.dww-error'), null, 'the panel replaces the body')
    assert.match(client.container.textContent ?? '', /0\.7\.8/, 'the panel names the build it is describing')
    await client.click('.dww-help-btn')
    assert.equal(text(client, '.dww-error'), before,
      'closing the panel must return the same message, not a cleared one')
  })
})

// @risk S-CLIENT/retry rep=event:retry role=assert
test('Retry re-runs the open pass instead of only clearing the message', { timeout: 10_000 }, async () => {
  // #44 §6 / #52: Retry must re-run the open pass, not merely clear the message.
  const scenario = healthy({ listDistros: 'refuse' })
  await withClient(scenario, async client => {
    assert.ok(query(client, '.dww-error') !== null, 'the first pass failed')
    const firstPass = client.calls.filter(name => name === 'listDistros').length
    scenario.listDistros = ['Ubuntu-24.04']
    await client.click('.dww-retry')
    const secondPass = client.calls.filter(name => name === 'listDistros').length
    assert.equal(secondPass, firstPass + 1, 'Retry must ask the host again')
    assert.equal(query(client, '.dww-error'), null, 'the retried pass succeeded, so the row must be gone')
    assert.deepEqual(options(client), ['Ubuntu-24.04'], 'and the values it fetched must be on screen')
  })
})

// @risk S-CLIENT/rail rep=shape:rail role=assert
test('the rail form renders the control a collapsed sidebar actually shows', { timeout: 10_000 }, async () => {
  // #96: the rail must expose both its visible letter and an accessible name.
  await withClient(healthy(), async client => {
    const rail = query(client, '.dww-action--rail')
    assert.ok(rail !== null, 'the collapsed form must render the rail class')
    assert.equal((rail.textContent ?? '').trim(), 'W', `the rail draws the letter and nothing else, got: ${rail.textContent}`)
    assert.equal(rail.getAttribute('aria-label'), client.zh()['action.title'],
      'the letter is decorative, so the accessible name has to say what the button is')
    assert.equal(query(client, '.dww-card'), null, 'rendering the rail does not open the dialog')
    await client.click('.dww-action--rail')
    assert.ok(query(client, '.dww-card') !== null, 'and the rail control is the way in')
  }, { wide: false, opened: false })
})

test('the preset answer is rendered by its text, whichever shape it arrives in', { timeout: 15_000 }, async () => {
  // #99: only a non-empty sentence may draw a strip, and a drawn strip must carry its own text.
  const cases = [
    { value: undefined, draws: false, label: 'undefined (a healthy open)' },
    { value: null, draws: false, label: 'null (a cleared state)' },
    { value: '', draws: false, label: "'' (a message with no text)" },
    { value: 'wsl-code: Cannot find module js-yaml', draws: true, label: 'a sentence' },
  ]
  for (const testCase of cases) {
    await withClient(healthy(), async client => {
      client.face.checkPreset = async () => testCase.value
      await open(client)
      const strip = query(client, '.dww-error')
      if (!testCase.draws) {
        assert.ok(strip === null, `${testCase.label} must draw no row`)
        return
      }
      assert.ok(strip !== null, `${testCase.label} must draw a row`)
      assert.match(strip.textContent ?? '', /wsl-code/, `${testCase.label}: the row carries its own text`)
      assert.notEqual((strip.textContent ?? '').trim(), '', `${testCase.label}: a drawn row is never empty`)
    }, { opened: false })
  }
})

// @risk S-CLIENT/empty-error rep=empty:text role=assert
test('no reachable state draws an error row around nothing', { timeout: 20_000 }, async () => {
  // Shared property across every reachable state, in both forms: no error row is ever empty.
  const scenarios = {
    'healthy install': healthy(),
    'a refused distro list': healthy({ listDistros: 'refuse' }),
    'a partial generation': healthy({ variantStatus: presetFailure, presets: 'none' }),
  }
  for (const [label, scenario] of Object.entries(scenarios)) {
    for (const wide of [true, false]) {
      await withClient(scenario, async client => {
        const strips = [...client.container.querySelectorAll('.dww-error')]
        for (const strip of strips) {
          assert.notEqual((strip.textContent ?? '').trim(), '',
            `${label} in the ${wide ? 'wide' : 'rail'} form drew an empty row: ${strip.outerHTML}`)
        }
        if (label === 'a partial generation') {
          assert.ok(strips.length >= 1, `${label}: the failure state must draw its row in both forms`)
        }
      }, { wide })
    }
  }
})

test.after(() => { dom.window.close() })

/** Host-owned header/menu markup around the shipped control and dialog. */

/** The host markup the header entry discovers: a section header with an action strip and the add control. */
function hostHeader() {
  const region = document.createElement('div')
  region.className = 'host_region'
  region.innerHTML = '<div class="host_sectionHeader"><div class="host_headerActions">'
    + '<button type="button" class="host_icon" aria-label="search"></button>'
    + '<button type="button" class="host_icon" aria-label="add workspace"></button>'
    + '</div></div>'
  return region
}

/** Render a contributed seat or dialog root beside host-owned DOM, then clean both up. */
async function withHostElement(element, scenario, run, { wide = true, opened = false } = {}) {
  return withClient(scenario, async client => {
    try {
      await client.render()
      await client.act(async () => { document.body.appendChild(element) })
      await client.act(flush)
      await run(client, element)
    } finally {
      element.remove()
    }
  }, { wide, opened })
}

const presetRow = (label, selected = false) => '<div class="host_itemWrap"><button type="button" role="menuitem" class="host_item">'
  + `<span class="host_itemName">${label}</span>${selected ? '<span class="host_check"></span>' : ''}</button></div>`
const visibleModes = menu => [...menu.querySelectorAll('.host_itemWrap')]
  .filter(wrap => wrap.style.display !== 'none')
  .map(wrap => wrap.querySelector('.host_itemName').textContent)
const presetMenu = rows => {
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  menu.innerHTML = rows.map(([label, selected]) => presetRow(label, selected)).join('')
  return menu
}
async function withPresetMenu(scenario, rows, run, { settle = false } = {}) {
  await withHostElement(presetMenu(rows), scenario, async (client, menu) => {
    if (settle) await client.act(() => new Promise(resolve => setTimeout(resolve, 100)))
    await run(client, menu)
  })
}

test('the entry joins the section header beside the shipped add control', { timeout: 10_000 }, async () => {
  await withHostElement(hostHeader(), healthy(), async (client, region) => {
    // The seat is discovered from the footer element upwards, so the host region has to be an
    // ancestor of the mounted root — in the shell it is the sidebar the slot sits in.
    await client.act(async () => { region.appendChild(client.container) })
    const entry = region.querySelector('.dww-header-entry')
    assert.ok(entry !== null, `the header carries no entry: ${region.innerHTML.slice(0, 300)}`)
    assert.equal(entry.className, 'host_icon dww-header-entry',
      'the shipped control`s own class list is what makes the box the shipped box')
    assert.equal(entry.getAttribute('data-tooltip'), client.zh()['action.entry'],
      'the hover label is the entry`s own sentence, drawn by the shell`s tooltip primitive')
    assert.equal(entry.title, '', 'the entry must not fall back to the browser`s native title bubble')
    assert.equal(entry.closest('[class*="_headerActions"]')?.lastElementChild?.contains(entry), true,
      'the entry sits inside the action strip, not beside it')
    assert.equal(query(client, '.dww-action').hidden, true,
      'the footer row steps aside while the header carries the entry')
    await client.act(async () => { entry.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
    assert.ok(query(client, '.dww-card') !== null, 'the header entry opens the same dialog')
    await client.escape()
    assert.ok(region.querySelector('.dww-header-entry') !== null,
      'the header entry returns after the dialog closes, without a page reload')
  })
})

test('the workspace picker menu carries the WSL row under the shipped one', { timeout: 10_000 }, async () => {
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  menu.innerHTML = '<div class="host_itemWrap"><button type="button" role="menuitem" class="host_item" aria-keyshortcuts="Alt+N">'
    + '<span class="host_itemLabel">添加工作区…</span><span class="host_itemHint">Ctrl+N</span></button></div>'
  await withHostElement(menu, healthy(), async client => {
    const entry = menu.querySelector('[data-dww-menu-entry]')
    assert.ok(entry !== null, `the menu carries no entry: ${menu.innerHTML.slice(0, 300)}`)
    assert.equal(entry.previousElementSibling, menu.querySelector('.host_itemWrap'),
      'the entry is the row directly under the shipped one')
    assert.equal(entry.querySelector('.host_itemLabel')?.textContent, client.zh()['action.entry'],
      'the label is the only thing the clone changes')
    assert.equal(entry.querySelector('svg, .host_item') !== null, true, 'the shipped icon and classes come with the row')
    await client.act(async () => {
      entry.querySelector('button').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    })
    assert.ok(query(client, '.dww-card') !== null, 'the menu row opens the same dialog')
  })
})

test('the mode picker lists one family, whichever workspace the session belongs to', { timeout: 10_000 }, async () => {
  const rows = [['标准模式', true], ['WSL · 标准模式', false], ['PTC 模式', false], ['WSL · PTC 模式', false]]
  await withPresetMenu(healthy(), rows, async (client, menu) => {
    assert.deepEqual(visibleModes(menu), ['标准模式', 'PTC 模式'], 'a shipped-mode session lists the shipped modes')
    assert.equal(menu.querySelector('.host_item[disabled]')?.closest('.host_itemWrap').style.display, 'none',
      'a hidden row also leaves the keyboard order')
    // The same menu, one selection later: the checked row is now a WSL variant.
    await client.act(async () => {
      const wraps = [...menu.querySelectorAll('.host_itemWrap')]
      wraps[0].querySelector('.host_check').remove()
      const check = document.createElement('span')
      check.className = 'host_check'
      wraps[1].querySelector('button').appendChild(check)
    })
    assert.deepEqual(visibleModes(menu), ['WSL · 标准模式', 'WSL · PTC 模式'], 'a WSL session lists the WSL variants')
  })
})

test('a WSL session whose family has no other variant in the menu is not left with a one-row mode picker', { timeout: 10_000 }, async () => {
  // Issue #129: trimming by display name must not collapse the picker to its selected row.
  await withPresetMenu(healthy({ presets: 'none' }), [
    ['WSL · 标准模式', true], ['标准模式', false], ['PTC 模式', false],
  ], async (_client, menu) => {
    assert.deepEqual(visibleModes(menu).sort(), ['PTC 模式', 'WSL · 标准模式', '标准模式'],
      'a menu with no second WSL row stays untrimmed rather than collapsing to the selected row')
    assert.ok([...menu.querySelectorAll('button')].every(button => !button.disabled),
      'and no row is left disabled, so one is always selectable')
    assert.equal(menu.getAttribute('data-dww-presets-ready'), '', 'the released menu is visible')
  }, { settle: true })
})

test('a healthy WSL roster still trims the menu to its own family', { timeout: 10_000 }, async () => {
  // With a real family, only WSL modes remain; the workspace exit lives in removeWorkspace.
  await withPresetMenu(healthy(), [
    ['标准模式', false], ['WSL · 标准模式', true], ['WSL · PTC 模式', false], ['WSL · 精简模式', false],
  ], async (_client, menu) => {
    assert.deepEqual(visibleModes(menu), ['WSL · 标准模式', 'WSL · PTC 模式', 'WSL · 精简模式'],
      'a WSL session with a variant family lists that family (the documented design)')
  })
})

test('a menu that only resembles the preset picker is not left hidden', { timeout: 10_000 }, async () => {
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  menu.innerHTML = '<button type="button" role="menuitem"><span class="host_itemName"></span></button>'
  await withHostElement(menu, healthy(), async client => {
    await client.act(() => new Promise(resolve => setTimeout(resolve, 100)))
    assert.equal(menu.getAttribute('data-dww-presets-ready'), '',
      'an unrecognized menu must release the temporary hidden state')
    assert.equal(menu.querySelector('button')?.parentElement, menu,
      'releasing the menu must not move or filter its contents')
  })
})


// Issue #129: workspace exit is a menu row; a blank session has no such row, so its exit is the picker.

const SESSION_MENU_SEAT = 'sidebar.workspaces.session.menu.item'
const OVERLAY_SEAT = 'shell.overlay'
/** One blank session in a UNC workspace, already composed onto the WSL variant. */
const WSL_UNC = '\\\\wsl.localhost\\Ubuntu\\home\\ruler'
const blankSession = (agentPreset = 'wsl-standard') => ({
  ids: ['s1'], byId: { s1: { blank: true, cwd: WSL_UNC, retainedBy: { mainView: 1 }, projectionValues: { agentPreset } } },
})

/** The host's project rows and its workspace menu, as detached nodes. */
function workspaceMenuDom() {
  const rowOf = (workspaceId) => {
    const element = document.createElement('div')
    element.className = 'host_projectRow'
    element.setAttribute('data-row-key', `workspace:${workspaceId}`)
    element.innerHTML = '<span class="host_title">issue129</span>'
    return element
  }
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  menu.innerHTML = '<div class="host_itemWrap"><button type="button" role="menuitem" class="host_item">'
    + '<span class="host_itemName">重命名</span></button></div>'
    + '<div class="host_itemWrap"><button type="button" role="menuitem" class="host_item host_danger">'
    + '<svg viewBox="0 0 16 16"></svg><span class="host_itemName">删除工作区</span></button></div>'
  return { w1: rowOf('w1'), w2: rowOf('w2'), menu }
}

/** Open the overlay seat, the only thing that can dismiss module-state notices. */
async function openNoticeSeat(client) {
  const seat = await client.renderSeat(OVERLAY_SEAT, {})
  if (seat.container.querySelector('.host-toast') !== null) await seat.click('.host-toast')
  return seat
}

async function withNotice(client, run) {
  const notice = await openNoticeSeat(client)
  try { return await run(notice) } finally { notice.dispose() }
}

test('nothing is contributed to the session row menu, because that exit cannot work there', { timeout: 10_000 }, async () => {
  // Blank sessions have no menu and started sessions are preset-locked; keep the withdrawn seat absent.
  await withClient(healthy({ listState: blankSession() }), async client => {
    await client.render()
    assert.equal(client.seats.has(SESSION_MENU_SEAT), false,
      'the plugin contributed a row to the session menu seat')
  }, { opened: false })
})

test('the workspace menu clears the registration of a WSL workspace, and only that one', { timeout: 10_000 }, async () => {
  const workspaces = {
    create: async () => ({ workspaceId: 'w1' }),
    startSession: () => {},
    list: { getSnapshot: () => ({ items: [
      { workspaceId: 'w1', path: 'D:\\temp\\issue129' },
      { workspaceId: 'w2', path: 'C:\\Users\\ruler\\proj' },
    ] }) },
  }
  const scenario = healthy({
    listWorkspaceRecords: [{ path: 'd:\\temp\\issue129', distro: 'Ubuntu', username: 'ruler' }],
    removeWorkspace: { removed: 'd:\\temp\\issue129' }, workspaces,
  })
  await withClient(scenario, async client => {
    const { w1, w2, menu } = workspaceMenuDom()
    try {
      await client.render()
      await withNotice(client, async notice => {
        await client.act(async () => {
          document.body.append(w1, w2, menu)
          w1.classList.add('host_menuOpen')
        })
        const exit = menu.querySelector('[data-dww-ws-exit]')
        assert.ok(exit !== null, `the workspace menu carries no exit: ${menu.innerHTML.slice(0, 400)}`)
        assert.equal(exit.getAttribute('data-dww-ws-exit'), 'D:\\temp\\issue129',
          'the row targets the host path of the workspace whose menu is open')
        assert.equal(exit.textContent.trim(), client.zh()['exit.workspace'])
        assert.equal(exit.previousElementSibling?.querySelector('.host_itemName')?.textContent, '删除工作区',
          'and it sits directly under the shipped delete row')
        assert.equal(exit.querySelector('svg[viewBox="0 0 16 16"]'), null, 'the cloned trash glyph does not come with the row')
        assert.ok(exit.querySelector('.dww-menu-icon svg[data-icon="right-up"]'),
          'the icon cell carries the shell’s own leave glyph instead')
        await client.act(async () => { exit.querySelector('button').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
        assert.ok(client.calls.includes('removeWorkspace'), 'the click clears the registration through the host route')
        assert.match(notice.container.textContent, /已退出 WSL 工作区/, 'with a receipt naming the path')
        assert.match(notice.container.textContent, /D:\\temp\\issue129/, 'the receipt carries the registration it removed')

        // Re-open the other workspace's menu: only a registered WSL workspace gets an exit.
        await client.act(async () => {
          w1.classList.remove('host_menuOpen')
          w2.classList.add('host_menuOpen')
          menu.remove()
          document.body.append(menu)
        })
        assert.equal(menu.querySelector('[data-dww-ws-exit]'), null,
          'a workspace that is not a WSL one is offered no exit')
      })
    } finally {
      w1.remove()
      w2.remove()
      menu.remove()
    }
  }, { opened: false })
})

test('the mode picker is the blank session’s exit: it lists every mode it can still accept', { timeout: 10_000 }, async () => {
  // A blank session has no action strip, so trimming its picker to WSL would leave no exit.
  await withPresetMenu(healthy({ listState: blankSession() }), [
    ['标准模式', false], ['WSL · 标准模式', true], ['WSL · PTC 模式', false], ['WSL · 精简模式', false],
  ], async (_client, menu) => {
    assert.deepEqual(visibleModes(menu), ['标准模式', 'WSL · 标准模式', 'WSL · PTC 模式', 'WSL · 精简模式'],
      'a blank session is offered the plain modes too')
    assert.equal(menu.getAttribute('data-dww-presets-ready'), '', 'and the menu is released, not left hidden')
    assert.ok([...menu.querySelectorAll('button')].every(button => !button.disabled), 'no row is left unusable')
  }, { settle: true })
})

test('a registration the host no longer has a workspace for is cleared once the list is trustworthy', { timeout: 10_000 }, async () => {
  // Issue #129: reconcile records against the host's trustworthy workspace list without baselinesReady.
  const records = [{ path: 'd:\\temp\\gone-ws', distro: 'Ubuntu' }]
  const scenarioFor = (getItems, notify) => healthy({
    listWorkspaceRecords: records, removeWorkspace: { removed: 'd:\\temp\\gone-ws' },
    workspaces: {
      create: async () => ({ workspaceId: 'w1' }), startSession: () => {},
      list: {
        getSnapshot: () => ({ items: getItems() }),
        subscribe: fn => { notify.push(fn); return () => {} },
      },
    },
  })
  const present = { workspaceId: 'w1', path: 'D:\\temp\\gone-ws' }
  const absent = { workspaceId: 'w2', path: 'C:\\Users\\me\\other' }
  const cases = [
    {
      name: 'another workspace is listed', getItems: () => [absent], notifyList: false,
      afterRender: () => {}, removed: true,
      message: 'another workspace is listed, so the missing one is not "still loading"',
    },
    {
      name: 'the workspace is still hosted', getItems: () => [present], notifyList: false,
      afterRender: () => {}, removed: false,
      message: 'a registration whose workspace is still hosted must not be cleared',
    },
    {
      name: 'a never-filled list may still be loading', getItems: () => [], notifyList: true,
      afterRender: () => {}, removed: false,
      message: 'the plugin cleared registrations against a list this page never saw filled',
    },
    {
      name: 'the user deleted the only workspace', getItems: () => hosted, notifyList: true,
      afterRender: client => {
        assert.equal(client.calls.includes('removeWorkspace'), false, 'nothing to clear while it is hosted')
        hosted = []
      }, removed: true,
      message: "the last workspace's registration outlived it",
    },
  ]
  let hosted = [present]
  for (const testCase of cases) {
    const notify = []
    await withClient(scenarioFor(testCase.getItems, notify), async client => {
      await client.render()
      testCase.afterRender(client)
      if (testCase.notifyList) await client.act(async () => { notify.forEach(fn => fn()) })
      assert.equal(client.calls.includes('removeWorkspace'), testCase.removed,
        `${testCase.message}: ${JSON.stringify(client.calls)}`)
    }, { opened: false })
  }
})

test('creating a WSL workspace leaves a light receipt telling the user both ways out', { timeout: 10_000 }, async () => {
  await withClient(healthy(), async client => {
    await client.render()
    await withNotice(client, async notice => {
      assert.equal(notice.container.querySelector('.host-toast'), null, 'nothing on screen before the create')
      let failure
      await client.act(async () => { failure = await client.face.createWorkspace('/mnt/d/temp/issue129', 'ruler', 'Ubuntu') })
      await client.act(flush)
      assert.equal(failure, undefined, 'the create itself succeeded')
      const card = notice.container.querySelector('.host-toast')
      assert.ok(card !== null, 'the create left no receipt')
      // Toast owns the plate, tone and dismissal; the plugin supplies only this line.
      assert.equal(card.dataset.tone, 'success')
      assert.match(card.textContent, /已登记为 WSL 工作区/)
      assert.match(card.textContent, /模式选择器/, 'the receipt names the picker as the single-session exit')
      assert.match(card.textContent, /工作区菜单/, 'and the workspace menu as the whole-workspace exit')
      assert.doesNotMatch(card.textContent, /会话菜单|会话的菜单/, 'the withdrawn session menu is not offered again')
      assert.ok(card.textContent.length < 90, `the receipt grew back long: ${card.textContent.length}`)
      await notice.click('.host-toast')
      assert.equal(notice.container.querySelector('.host-toast'), null, 'the shell’s own dismissal takes it down')
    })
  }, { opened: false })
})

