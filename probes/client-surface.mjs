#!/usr/bin/env node
/**
 * probes/client-surface.mjs — the client surface, mounted and read as text.
 *
 * This probe follows `tests/client-dom.test.mjs`'s mount contract exactly: it
 * loads the **committed** `lib/client.js` (the bytes a user's bundle carries),
 * hands the plugin a scripted `ctx`, renders it with the repository's real
 * React + jsdom, and records what is on screen. Nothing is rebuilt and nothing
 * is installed; `jsdom`, `react` and `react-dom` come from the checkout's
 * devDependencies.
 *
 * The four readings this file was written for are historical defects:
 *   #96  the collapsed sidebar used to leave a lone `W`; the wide and rail
 *        forms must each carry their own text/accessible name.
 *   #99  a healthy open drew an empty `.dww-error` row because
 *        `undefined !== null`; healthy and blank messages must draw nothing.
 *   #52  a broken preset was reported as one generic sentence; the strip must
 *        carry the variant id and the host's own reason.
 *   #49  Linux absolute references were not translated; `/mnt/d/x`,
 *        `/etc/hosts` and an already-UNC path are exercised through the real
 *        `src/client/references.ts` (Node 24 strips the types).
 *
 * The `beforeinput` reading replicates the event shape `E:\dsh-plugins\
 * dsh-backroom\tools\web-debug.mjs` uses against the real Lexical composer:
 * one `InputEvent('beforeinput', { inputType: 'insertText', data, bubbles,
 * cancelable, composed })`. The WSL dialog's editable control is a plain
 * controlled `<input>`, not Lexical, so the probe records truthfully whether
 * the client consumed that event and then uses the React-equivalent path
 * (native value setter + `input`) to prove the value reached component state.
 *
 * Every reading is one JSON line on stdout; any chain the environment cannot
 * build is emitted with `{ "id": ..., "none": "reason" }` rather than faked.
 * The script exits 0 when the readings were produced (the reported `none`
 * reasons are data, not crashes).
 */
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// Resolution is CJS on purpose, like tests/client-dom.test.mjs: jsdom/react are
// devDependencies resolved through the checkout (the worktree's node_modules
// points at the repository root's tree), and `require` honours that from an ESM
// entry point too.
const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  pretendToBeVisual: true,
  url: 'http://localhost/',
})
globalThis.window = dom.window
globalThis.document = dom.window.document
try {
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
} catch { /* Node's own navigator is not configurable on every release; React does not need it */ }
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Node = dom.window.Node
globalThis.Event = dom.window.Event
globalThis.MouseEvent = dom.window.MouseEvent
globalThis.KeyboardEvent = dom.window.KeyboardEvent
globalThis.InputEvent = dom.window.InputEvent
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const React = require('react')
const ReactDOMClient = require('react-dom/client')
const { createRoot } = ReactDOMClient
const jsxRuntime = require('react/jsx-runtime')
// The committed artifact by default. `CLIENT_SURFACE_BUNDLE` exists only so a
// mutation drill can point the same readings at a temporary copy without
// touching `lib/` (which this probe is not allowed to rewrite).
const bundle = process.env.CLIENT_SURFACE_BUNDLE ?? new URL('../lib/client.js', import.meta.url)
const source = readFileSync(bundle, 'utf8')

/**
 * The shell primitives table the bundle asks the host loader for. The dialog
 * itself only needs the stubs to exist; the host entry uses Tooltip and the
 * overlay notice uses Toast, so both keep their real contracts.
 */
const primitives = {
  Tooltip: ({ label, children }) => React.cloneElement(children, { 'data-tooltip': label }),
  IconRightUpOutlineRegular: () => React.createElement('svg', { 'data-icon': 'right-up' }),
  Toast: ({ text, tone, onDone }) => React.createElement('div', {
    className: 'host-toast', 'data-tone': tone, onClick: () => onDone(),
  }, String(text)),
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

/** A healthy host: one distribution, a root listing, a green connection, healthy variants. */
function healthy (overrides = {}) {
  return {
    variantStatus: {
      state: 'ok', produced: 6, sources: 6, failed: [], truncated: 0, generation: 1, at: 1,
    },
    presets: [
      { id: 'standard', isDefault: true },
      { id: 'wsl-standard' },
      { id: 'wsl-code' },
    ],
    listDistros: ['Ubuntu-24.04'],
    listDir: { path: '/', parent: null, entries: [{ name: 'home', kind: 'directory' }] },
    describe: { version: '0.7.13', releases: [] },
    check: { exists: true, isDirectory: true },
    wslConnectionCheck: { status: 'connected', distro: 'Ubuntu-24.04' },
    ...overrides,
  }
}

/**
 * Mount the shipped client over a scripted host, using the same contract as
 * tests/client-dom.test.mjs: one container per root, real `React.act`, the
 * host's slot registration and the injected face the bundle itself built.
 * @param scenario - mutable host answers; a reading may change them before a pass.
 * @param options - `wide` selects the owner share (false = 56px rail).
 */
function mount (scenario, { wide = true } = {}) {
  const calls = []
  const requests = []
  try { dom.window.sessionStorage.clear() } catch { /* the in-memory fallback is per-process */ }

  globalThis.fetch = async (_url, init) => {
    const { method, params } = JSON.parse(init.body)
    calls.push(method)
    requests.push({ method, params: params ?? {} })
    const raw = scenario[method]
    const answer = typeof raw === 'function' ? raw(params ?? {}) : raw
    if (answer === 'refuse') {
      return { ok: true, status: 200, json: async () => ({ ok: false, error: `${method} refused by the host` }) }
    }
    if (answer && typeof answer.then === 'function') return answer
    return { ok: true, status: 200, json: async () => ({ ok: true, value: answer ?? [] }) }
  }

  let component
  let face
  let dictionaries = {}
  const seats = new Map()
  const services = {
    sessions: {
      list: {
        getSnapshot: () => ({ ids: [], byId: {} }),
        subscribe: () => () => {},
      },
    },
    workspaces: {
      create: async () => ({ workspaceId: 'w1' }),
      startSession: () => {},
    },
    'remote.agentPresets': {
      list: async () => ({
        ok: true,
        value: {
          presets: scenario.presets === 'none'
            ? [{ id: 'standard', isDefault: true }]
            : (scenario.presets ?? []),
        },
      }),
      select: async () => ({ ok: true }),
    },
    uiWorkspace: { startSession: () => {} },
  }
  const ctx = {
    get: key => services[key],
    effects: [],
    effect: (fn) => { const disposer = fn(); if (typeof disposer === 'function') ctx.effects.push(disposer); return () => {} },
    inject: (deps, callback) => { if (deps.every(dep => services[dep] !== undefined)) callback(ctx) },
    locale: {
      register: (_namespace, dictionary) => { dictionaries = dictionary; return () => {} },
      bind: () => key => dictionaries.zh?.[key] ?? key,
    },
    slots: {
      inject: (_name, fn) => { const disposer = fn(); if (typeof disposer === 'function') ctx.effects.push(disposer) },
      register: (config, Component) => {
        const injected = config.inject === undefined ? {} : config.inject()
        seats.set(config.name, { config, Component, injected })
        if (config.name === 'sidebar.footer.action') { face = injected; component = Component }
        return () => {}
      },
    },
  }

  let plugin
  dom.window.__ModuleLoader__ = {
    load: mod => {
      plugin = mod.factory(specifier => {
        if (specifier === 'react') return React
        if (specifier === 'react/jsx-runtime') return jsxRuntime
        if (specifier === 'react-dom/client') return ReactDOMClient
        if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitives
        throw new Error(`unexpected require(${specifier})`)
      })
    },
  }
  // The bundle arms a 60-second roster refresh; the probe process must be
  // allowed to exit, exactly as the committed client test does.
  const setInterval = dom.window.setInterval
  dom.window.setInterval = () => 1
  dom.window.clearInterval = () => {}
  try {
    new Function('window', 'document', 'require', source)(dom.window, globalThis.document, specifier => {
      if (specifier === 'react') return React
      if (specifier === 'react/jsx-runtime') return jsxRuntime
      if (specifier === 'react-dom/client') return ReactDOMClient
      if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitives
      throw new Error(`unexpected require(${specifier})`)
    })
    plugin.apply(ctx)
  } finally {
    dom.window.setInterval = setInterval
  }

  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const act = React.act

  const settle = async () => {
    await act(flush)
    await act(flush)
    await act(() => new Promise(resolve => setTimeout(resolve, 5)))
    await act(flush)
  }

  return {
    container,
    root,
    face,
    requests,
    calls,
    zh: () => dictionaries.zh ?? {},
    act,
    settle,
    async render () {
      await act(async () => { root.render(React.createElement(component, { wide, ...face })) })
      await settle()
    },
    async click (selector) {
      const element = container.querySelector(selector)
      if (element === null) throw new Error(`nothing matches ${selector} — rendered: ${container.innerHTML.slice(0, 300)}`)
      await act(async () => { element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
      await settle()
      return element
    },
    async unmount () {
      await act(async () => { root.unmount() })
      for (const disposer of ctx.effects.splice(0).reverse()) {
        try { disposer() } catch { /* one dead listener must not hide the rest */ }
      }
      container.remove()
    },
  }
}

/** Open the dialog from the footer trigger and let the open pass settle. */
async function open (client) {
  await client.render()
  await client.click('.dww-action')
}

/** Trimmed text of one element, or null when it is absent. */
function textOf (container, selector) {
  const node = container.querySelector(selector)
  return node === null ? null : (node.textContent ?? '').trim()
}

/** One reading line. */
const emit = reading => { console.log(JSON.stringify(reading)) }

const results = []

/** #96 — the wide sidebar form: both the visible label and the accessible name. */
async function readSidebarWide () {
  const client = mount(healthy())
  try {
    await client.render()
    const trigger = client.container.querySelector('.dww-action--wide')
    results.push({
      id: 'sidebar-wide',
      exists: trigger !== null,
      class: trigger?.className ?? null,
      text: (trigger?.textContent ?? '').trim(),
      accessible_name: trigger?.getAttribute('aria-label') ?? null,
      title: trigger?.getAttribute('title') ?? null,
      hidden: trigger?.hidden ?? null,
      aria_hidden: trigger?.getAttribute('aria-hidden') ?? null,
      expected_text: `W${client.zh()['action.add']}`,
      expected_accessible_name: client.zh()['action.title'],
    })
  } finally { await client.unmount() }
}

/** #96 — the collapsed rail form: the letter plus the name that carries the meaning. */
async function readSidebarRail () {
  const client = mount(healthy(), { wide: false })
  try {
    await client.render()
    const trigger = client.container.querySelector('.dww-action--rail')
    results.push({
      id: 'sidebar-rail',
      exists: trigger !== null,
      class: trigger?.className ?? null,
      text: (trigger?.textContent ?? '').trim(),
      accessible_name: trigger?.getAttribute('aria-label') ?? null,
      title: trigger?.getAttribute('title') ?? null,
      dialog_open: client.container.querySelector('.dww-card') !== null,
      expected_text: 'W',
      expected_accessible_name: client.zh()['action.title'],
    })
  } finally { await client.unmount() }
}

/** The trigger→dialog chain, with every label the user reads. */
async function readDialogOpen () {
  const client = mount(healthy())
  try {
    await open(client)
    const card = client.container.querySelector('.dww-card')
    const options = [...client.container.querySelectorAll('#dww-distro option')].map(option => option.textContent)
    results.push({
      id: 'dialog-open',
      opened: card !== null,
      role: card?.getAttribute('role') ?? null,
      aria_label: card?.getAttribute('aria-label') ?? null,
      title: textOf(client.container, '.dww-title'),
      distro_options: options,
      path_value: client.container.querySelector('#dww-path')?.value ?? null,
      username_placeholder: client.container.querySelector('#dww-username')?.getAttribute('placeholder') ?? null,
      check_button: textOf(client.container, '.dww-input-row .dww-check-btn'),
      cancel_button: textOf(client.container, '.dww-actions .dww-btn'),
      confirm_button: textOf(client.container, '.dww-actions .dww-btn--primary'),
      connection_chip: textOf(client.container, '.dww-connection-chip'),
      trigger_kept: client.container.querySelector('.dww-action--wide') !== null,
      trigger_aria_hidden: client.container.querySelector('.dww-action--wide')?.getAttribute('aria-hidden') ?? null,
      trigger_tabindex: client.container.querySelector('.dww-action--wide')?.getAttribute('tabindex') ?? null,
    })
  } finally { await client.unmount() }
}

/**
 * The web-debug event chain on the dialog's editable control. One
 * `beforeinput` exactly as SNIPPET sends it, then the React-equivalent
 * `input` path, then the dialog's own action button (this surface has no
 * composer "send" button; Check is the action that consumes the value).
 */
async function readBeforeInput () {
  const client = mount(healthy())
  try {
    await open(client)
    const input = client.container.querySelector('#dww-path')
    if (input === null) {
      results.push({ id: 'beforeinput', none: 'the dialog rendered no #dww-path control' })
      return
    }
    const before = input.value
    let delivered = 0
    const mark = () => { delivered += 1 }
    input.addEventListener('beforeinput', mark)
    const event = new dom.window.InputEvent('beforeinput', {
      inputType: 'insertText',
      data: '/mnt/d/x',
      bubbles: true,
      cancelable: true,
      composed: true,
    })
    const dispatchReturned = input.dispatchEvent(event)
    input.removeEventListener('beforeinput', mark)
    const afterBeforeInput = input.value
    const valueAfterBefore = input.value

    // A plain controlled <input> has no client beforeinput handler (unlike
    // Lexical, which consumes it). React observes text changes through the
    // native setter + `input` event, which is the browser-equivalent path.
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    await client.act(async () => {
      setter.call(input, '/mnt/d/x')
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    await client.settle()
    const afterInput = input.value
    await client.click('.dww-input-row .dww-check-btn')
    const checkCalls = client.requests.filter(request => request.method === 'check')
    results.push({
      id: 'beforeinput',
      target: '#dww-path (input[type=text], not contenteditable)',
      event: "InputEvent('beforeinput', { inputType: 'insertText', data: '/mnt/d/x', bubbles: true, cancelable: true, composed: true })",
      delivered_to_element: delivered === 1,
      dispatch_returned_not_cancelled: dispatchReturned,
      default_prevented: event.defaultPrevented,
      value_before: before,
      value_after_beforeinput: afterBeforeInput,
      value_unchanged_by_beforeinput: valueAfterBefore === before,
      consumed_by_client: event.defaultPrevented,
      client_beforeinput_handler: false,
      then: "native HTMLInputElement value setter + Event('input', { bubbles: true })",
      value_after_input: afterInput,
      react_state_reached_action: checkCalls.length > 0 && checkCalls.at(-1).params.path === '/mnt/d/x',
      host_received_path: checkCalls.length > 0 ? checkCalls.at(-1).params.path : null,
      note: 'The WSL dialog has no Lexical composer. jsdom does not perform the default insertion for beforeinput, and the shipped client does not listen for it here; the controlled input changes through the input event React actually observes. web-debug.mjs\'s beforeinput-only chain is therefore not equivalent on this surface.',
    })
  } finally { await client.unmount() }
}

/** #99 — a healthy open (checkPreset resolves undefined) draws no row at all. */
async function readErrorStripHealthy () {
  const client = mount(healthy())
  try {
    await open(client)
    const strip = client.container.querySelector('.dww-error')
    results.push({
      id: 'error-strip-healthy',
      preset_answer: 'undefined (real injected checkPreset, healthy variantStatus + healthy roster)',
      dialog_open: client.container.querySelector('.dww-card') !== null,
      drawn: strip !== null,
      text: strip === null ? null : (strip.textContent ?? '').trim(),
      retry_drawn: client.container.querySelector('.dww-retry') !== null,
    })
  } finally { await client.unmount() }
}

/**
 * #52 — the failure must name the variant, the host's own reason and (when the
 * host supplies one) its count. Two sub-cases:
 *   · the host generation record (`variantStatus` partial, 5/6) with no WSL
 *     roster entry — the count is available and rendered;
 *   · the roster's own `broken` reason, with no generation record — the id and
 *     reason render, but this repository deliberately omits a denominator on
 *     that arm (it would be the roster's arithmetic, not the host's count).
 */
async function readErrorStripRoster () {
  const countClient = mount(healthy({
    variantStatus: {
      state: 'partial', produced: 5, sources: 6, generation: 2, at: 1, truncated: 0,
      failed: [{ id: 'wsl-code', source: 'modes/code/agent-preset.yaml', reason: "Cannot find module 'js-yaml'" }],
    },
    presets: 'none',
  }))
  let countText = null
  let countMessage = null
  let countDrawn = false
  let countRetry = false
  try {
    await open(countClient)
    const strip = countClient.container.querySelector('.dww-error')
    countDrawn = strip !== null
    countText = strip === null ? null : (strip.textContent ?? '').trim()
    // The strip holds the message text node plus the Retry button; the node's
    // text is what a check should quote, without the button label appended.
    countMessage = strip === null ? null : (strip.firstChild?.textContent ?? '').trim()
    countRetry = countClient.container.querySelector('.dww-retry') !== null
  } finally { await countClient.unmount() }

  const rosterClient = mount(healthy({
    variantStatus: 'refuse',
    presets: [{ id: 'wsl-code', broken: "Cannot find module 'js-yaml'" }],
  }))
  let rosterText = null
  let rosterMessage = null
  let rosterDrawn = false
  try {
    await open(rosterClient)
    const strip = rosterClient.container.querySelector('.dww-error')
    rosterDrawn = strip !== null
    rosterText = strip === null ? null : (strip.textContent ?? '').trim()
    rosterMessage = strip === null ? null : (strip.firstChild?.textContent ?? '').trim()
  } finally { await rosterClient.unmount() }

  const has = (text, needle) => text !== null && text.includes(needle)
  results.push({
    id: 'error-strip-roster',
    case: 'generation-record partial (5/6) + roster without wsl entries — the #52 test fixture',
    drawn: countDrawn,
    text: countText,
    message: countMessage,
    variant_ids: ['wsl-code'].filter(id => has(countText, id)),
    host_reason: "Cannot find module 'js-yaml'",
    reason_present: has(countText, "Cannot find module 'js-yaml'"),
    count: '5/6',
    count_present: has(countText, '5/6'),
    retry_drawn: countRetry,
    source: 'variantStatus partial (5/6) + roster without wsl entries → brokenMessage(count)',
    roster_only: {
      drawn: rosterDrawn,
      text: rosterText,
      message: rosterMessage,
      variant_ids: ['wsl-code'].filter(id => has(rosterText, id)),
      reason_present: has(rosterText, "Cannot find module 'js-yaml'"),
      count_present: has(rosterText, '5/6') || /\d+\/\d+/.test(rosterText ?? ''),
      note: 'The roster arm has no generation record, so it names the failures without an n/m denominator by design.',
    },
  })
}

/** #99's other half: a blank message (a path that yields '') draws nothing. */
async function readErrorStripBlank () {
  const client = mount(healthy())
  try {
    client.face.checkPreset = async () => ''
    await open(client)
    const strip = client.container.querySelector('.dww-error')
    results.push({
      id: 'error-strip-blank',
      preset_answer: "''",
      dialog_open: client.container.querySelector('.dww-card') !== null,
      drawn: strip !== null,
      text: strip === null ? null : (strip.textContent ?? '').trim(),
      retry_drawn: client.container.querySelector('.dww-retry') !== null,
    })
  } finally { await client.unmount() }
}

/** #49 — the real reference translator, imported as TypeScript (Node 24 strips types). */
async function readReferenceLinux () {
  let references
  let sharedPaths
  try {
    // `CLIENT_SURFACE_REFERENCES` is the same mutation-drill escape hatch as
    // CLIENT_SURFACE_BUNDLE: point it at a copied `references.ts` that sits
    // beside a copied `../shared/paths.ts`, and the source mutation is measured
    // without editing `src/` (which this probe is not allowed to rewrite).
    references = await import(process.env.CLIENT_SURFACE_REFERENCES
      ? pathToFileURL(process.env.CLIENT_SURFACE_REFERENCES)
      : new URL('../src/client/references.ts', import.meta.url))
    // The translator consumes this primitive but does not re-export it; the
    // host-readable spelling is the second half of #49's result, so read it
    // from its own module rather than re-implementing it here.
    sharedPaths = await import(process.env.CLIENT_SURFACE_SHARED_PATHS
      ? pathToFileURL(process.env.CLIENT_SURFACE_SHARED_PATHS)
      : new URL('../src/shared/paths.ts', import.meta.url))
  } catch (error) {
    results.push({ id: 'reference-linux', none: `cannot import the reference modules: ${String(error)}` })
    return
  }
  try {
    const {
      fileAddressFor, parseSessionFileAddress, rewriteReferenceAddress, sessionFileAddress,
    } = references
    const { hostPathForLinuxReference } = sharedPaths
    const pathOf = address => parseSessionFileAddress(address)?.path ?? null
    const id = 'session-surface'
    const driveCwd = 'D:\\AORUS\\Documents\\deepseek-harness\\default-workspace'
    const uncCwd = '\\\\wsl.localhost\\Ubuntu\\root\\workspace\\memcache'
    const driveSession = { cwd: driveCwd, distro: 'Ubuntu' }
    const uncSession = { cwd: uncCwd, distro: 'Ubuntu' }

    const mntAddress = fileAddressFor(id, driveCwd, '/mnt/d/x')
    const mntRewritten = rewriteReferenceAddress(mntAddress, sessionId => (sessionId === id ? driveSession : undefined))
    const etcAddress = fileAddressFor(id, uncCwd, '/etc/hosts')
    const etcRewritten = rewriteReferenceAddress(etcAddress, sessionId => (sessionId === id ? uncSession : undefined))
    const uncInput = '\\\\wsl.localhost\\Ubuntu\\etc\\hosts'
    const uncAddress = sessionFileAddress(id, uncInput)
    const uncRewritten = rewriteReferenceAddress(uncAddress, sessionId => (sessionId === id ? uncSession : undefined))
    const insideAddress = fileAddressFor(id, uncCwd, '/root/workspace/memcache/VERSION')
    const insideRewritten = rewriteReferenceAddress(insideAddress, sessionId => (sessionId === id ? uncSession : undefined))

    results.push({
      id: 'reference-linux',
      import: 'src/client/references.ts (Node 24 type stripping)',
      mnt_d_x: {
        input: '/mnt/d/x',
        host_path: hostPathForLinuxReference('/mnt/d/x', 'Ubuntu'),
        address_path: pathOf(mntRewritten),
        address: mntRewritten,
        translated: pathOf(mntRewritten) === 'D:/x',
      },
      etc_hosts: {
        input: '/etc/hosts',
        host_path: hostPathForLinuxReference('/etc/hosts', 'Ubuntu'),
        address_path: pathOf(etcRewritten),
        address: etcRewritten,
        translated: pathOf(etcRewritten) === '//wsl.localhost/Ubuntu/etc/hosts',
      },
      unc_already_readable: {
        input: uncInput,
        host_path: hostPathForLinuxReference(uncInput, 'Ubuntu'),
        address_path: pathOf(uncRewritten),
        unchanged: uncRewritten === uncAddress,
      },
      inside_unc_workspace: {
        input: '/root/workspace/memcache/VERSION',
        address_path: pathOf(insideRewritten),
        translated: pathOf(insideRewritten) === 'VERSION',
      },
    })
  } catch (error) {
    results.push({ id: 'reference-linux', none: `translation failed: ${String(error)}` })
  }
}

// The readings run in the order the report names them. Each mount is torn down
// before the next begins; the only async waits are React.act + two timer turns
// inside settle().
const READS = [
  ['sidebar-wide', readSidebarWide],
  ['sidebar-rail', readSidebarRail],
  ['dialog-open', readDialogOpen],
  ['beforeinput', readBeforeInput],
  ['error-strip-healthy', readErrorStripHealthy],
  ['error-strip-roster', readErrorStripRoster],
  ['error-strip-blank', readErrorStripBlank],
  ['reference-linux', readReferenceLinux],
]
for (const [id, read] of READS) {
  try {
    await read()
  } catch (error) {
    results.push({ id, none: `probe chain threw: ${error instanceof Error ? error.message : String(error)}` })
  }
}

for (const reading of results) emit(reading)
dom.window.close()