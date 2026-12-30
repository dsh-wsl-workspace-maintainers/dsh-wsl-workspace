// Load the shipped bundle into real React and jsdom. The assertions below
// inspect rendered rows, accessible controls and native events (#49, #52, #99).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

// CommonJS resolution also supports the maintainer checkout via NODE_PATH.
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
} catch { /* keep the runtime's own navigator */ }
for (const name of ['HTMLElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent']) globalThis[name] = window[name]
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const React = require('react')
const ReactDOMClient = require('react-dom/client')
const { createRoot } = ReactDOMClient
const jsxRuntime = require('react/jsx-runtime')
const primitives = {
  Tooltip: ({ label, children }) => React.cloneElement(children, { 'data-tooltip': label }),
  IconRightUpOutlineRegular: () => React.createElement('svg', { 'data-icon': 'right-up' }),
  Toast: ({ text, tone, onDone }) => React.createElement('div', {
    className: 'host-toast', 'data-tone': tone, onClick: () => onDone(),
  }, String(text)),
}
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

const { act, createElement } = React
const pause = ms => act(() => new Promise(resolve => setTimeout(resolve, ms)))
const flush = () => pause(0)
async function update(action) {
  await act(async () => { action() })
  await flush()
}
const click = element => update(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const modules = new Map([
  ['react', React], ['react/jsx-runtime', jsxRuntime], ['react-dom/client', ReactDOMClient],
  ['@deepseek-ai/dsh-client-ui-primitives', primitives],
])
function hostRequire(name) {
  if (!modules.has(name)) throw Error(`unexpected require(${name})`)
  return modules.get(name)
}

function view(parent = document.body) {
  const container = parent.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const find = selector => container.querySelector(selector)
  async function interact(selector, event, value) {
    const el = find(selector)
    assert.ok(el !== null, `nothing matches ${selector} — rendered: ${container.innerHTML.slice(0, 400)}`)
    if (event === 'click') await click(el)
    else await update(() => {
      // Use the native setter to bypass React's tracked value on text inputs.
      if (event === 'input') Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, value)
      else el.value = value
      el.dispatchEvent(new Event(event, { bubbles: true }))
    })
    return el
  }
  return {
    container, find, all: selector => [...container.querySelectorAll(selector)],
    click: selector => interact(selector, 'click'), select: value => interact('.dww-select', 'change', value),
    input: (selector, value) => interact(selector, 'input', value),
    escape: () => update(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))),
    draw: (component, props) => update(() => root.render(createElement(component, props))),
    async dispose() {
      await act(async () => root.unmount())
      container.remove()
    },
  }
}

const distro = 'Ubuntu-24.04'
const connected = { status: 'connected', distro }
const directory = path => ({ path, parent: null, entries: [{ name: 'home', kind: 'directory' }] })
const healthy = () => ({ state: 'ok', produced: 6, sources: 6, failed: [], truncated: 0, generation: 1, at: 1 })
const partial = (generation, reason) => ({
  ...healthy(), state: 'partial', produced: 5, generation,
  failed: [{ id: 'wsl-code', source: 'modes/code/agent-preset.yaml', reason }],
})
const response = body => ({ ok: true, status: 200, json: async () => body })
function deferredReply() {
  const { promise, resolve } = Promise.withResolvers()
  return { promise, async release(value) {
    resolve(response({ ok: true, value }))
    await flush()
  } }
}

function mount(options, wide) {
  const scenario = {
    variantStatus: healthy(), listDistros: [distro], listDir: directory('/'), describe: { version: '0.7.8', releases: [] },
    wslConnectionCheck: ({ distro, username }) => ({ status: 'connected', distro, ...(username ? { username } : {}) }),
    ...options,
  }
  const originalFetch = globalThis.fetch
  const calls = [], checks = [], selectCalls = [], disposers = []
  try { window.sessionStorage.clear() } catch { /* storage unavailable */ }
  globalThis.fetch = async (_, init) => {
    const { method, params = {} } = JSON.parse(init.body)
    calls.push(method)
    if (method === 'wslConnectionCheck') checks.push(params)
    const raw = scenario[method]
    const answer = typeof raw === 'function' ? raw(params) : raw
    if (answer === 'refuse') return response({ ok: false, error: `${method} refused by the host` })
    return answer?.then !== undefined ? answer : response({ ok: true, value: answer ?? [] })
  }
  let plugin, dictionaries = {}, listener
  const seats = new Map()
  const listState = scenario.listState ?? { ids: [], byId: {} }
  const services = {
    sessions: { list: {
      getSnapshot: () => listState,
      subscribe(fn) {
        listener = fn
        return () => { listener = null }
      },
    } },
    workspaces: { create: async () => ({ workspaceId: 'w1' }), startSession() {}, list: scenario.workspaceList },
    'remote.agentPresets': {
      list: async () => ({ ok: true, value: { presets: [
        { id: 'standard', isDefault: true }, ...(scenario.presets === 'none' ? [] : [{ id: 'wsl-standard' }, { id: 'wsl-code' }]),
      ] } }),
      async select(sessionId, agentPreset) {
        selectCalls.push({ sessionId, agentPreset })
        return scenario.selectRefuses ? { ok: false, error: { message: 'agent-preset-locked' } } : { ok: true }
      },
    },
    uiWorkspace: { startSession() {} },
  }
  function effect(fn) {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
    return () => {}
  }
  const ctx = {
    effect, get: key => services[key],
    inject(deps, callback) { if (deps.every(dep => services[dep] !== undefined)) callback(ctx) },
    locale: {
      register(_, dict) {
        dictionaries = dict
        return () => {}
      },
      bind: () => key => dictionaries.zh?.[key] ?? key,
    },
    slots: {
      inject: (_, fn) => { effect(fn) },
      register(config, Component) {
        seats.set(config.name, { Component, props: config.inject?.() ?? {} })
        return () => {}
      },
    },
  }
  const { setInterval, clearInterval, __ModuleLoader__ } = window
  window.__ModuleLoader__ = { load: mod => { plugin = mod.factory(hostRequire) } }
  window.setInterval = () => 1
  window.clearInterval = () => {}
  try {
    new Function('window', 'document', 'require', source)(window, document, hostRequire)
    plugin.apply(ctx)
  } catch (error) {
    globalThis.fetch = originalFetch
    throw error
  } finally {
    Object.assign(window, { setInterval, clearInterval, __ModuleLoader__ })
  }
  const main = view()
  const { Component, props: face } = seats.get('sidebar.footer.action')
  const extras = []
  return {
    ...main, face, seats, calls, checks, scenario, selectCalls, listState, notifyList: () => listener?.(),
    zh: key => dictionaries.zh[key],
    state: () => main.find('.dww-connection-chip')?.getAttribute('data-state'),
    status: () => main.find('.dww-connection-status').textContent,
    options: () => main.all('.dww-select option').map(option => option.textContent),
    render: () => main.draw(Component, { wide, ...face }),
    async notice() {
      const seat = seats.get('shell.overlay')
      assert.ok(seat !== undefined, 'nothing was contributed to shell.overlay')
      const notice = view()
      extras.push(notice)
      await notice.draw(seat.Component, { ...seat.props })
      if (notice.find('.host-toast')) await notice.click('.host-toast')
      return notice
    },
    async unmount() {
      try {
        for (const extra of extras) await extra.dispose()
        await main.dispose()
        for (const dispose of disposers.reverse()) dispose()
      } finally { globalThis.fetch = originalFetch }
    },
  }
}

// Every row, even inside a table, owns a new client and all its roots.
async function usingClient(options, check, { wide = true, open = true, before, render = true } = {}) {
  const c = mount(options, wide)
  try {
    before?.(c)
    if (render) await c.render()
    if (open) await c.click('.dww-action')
    await check(c)
  } finally { await c.unmount() }
}
const dialog = (name, options, check, settings) =>
  test(name, { timeout: 10_000 }, () => usingClient(options, check, settings))
const sidebar = (name, options, check) => dialog(name, options, check, { open: false })
const beforeRender = (name, check) => dialog(name, {}, check, { open: false, render: false })
test.after(() => window.close())

test('the WSL light waits for a selected distribution and only becomes green after its command check answers', async () => {
  const list = deferredReply(), check = deferredReply()
  await usingClient({ listDistros: list.promise, wslConnectionCheck: check.promise }, async c => {
    assert.equal(c.checks.length, 0, 'there is no target to check while the distribution list is pending')
    assert.notEqual(c.state(), 'connected')
    await list.release([distro])
    assert.deepEqual(c.checks, [{ distro }])
    assert.equal(c.state(), 'checking', 'pending command execution is never a success')
    await c.click('.dww-connection-chip')
    assert.match(c.status(), /检查/)
    assert.equal(c.all('[download]').length, 0, 'the connection panel does not download account overlays')
    assert.ok(!c.calls.some(name => /^headlessAuth/.test(name)), 'WSL connectivity does not query the DeepSeek account')
    await check.release(connected)
    assert.equal(c.state(), 'connected')
    assert.match(c.status(), /WSL/)
    assert.equal(c.checks.length, 1, 'opening the panel does not perform a second check')
  })
})
test('WSL connection failures have readable reasons and Check makes a fresh request', async () => {
  for (const reason of ['timeout', 'unavailable', 'connection-failed']) {
    await usingClient({ wslConnectionCheck: { status: 'failed', reason, distro } }, async c => {
      await c.click('.dww-connection-chip')
      assert.equal(c.state(), 'failed', reason)
      const status = c.status().trim()
      assert.notEqual(status, '', `${reason} must carry a sentence`)
      assert.doesNotMatch(status, /connection\.status\./, 'a translation key is not a failure message')
      if (reason === 'timeout') assert.match(status, /超时/)
      if (reason === 'unavailable') assert.match(status, /不可用|无法|未安装|不可访问/)
      c.scenario.wslConnectionCheck = connected
      await c.click('.dww-connection-check')
      assert.equal(c.checks.length, 2, 'Check must contact the host again')
      assert.equal(c.state(), 'connected', 'a successful retry replaces the failure')
    })
  }
})
test('switching distributions invalidates the old WSL check and ignores its late success', async () => {
  const first = deferredReply(), second = deferredReply()
  await usingClient({
    listDistros: [distro, 'Debian'], wslConnectionCheck: p => p.distro === 'Debian' ? second.promise : first.promise,
  }, async c => {
    await c.select('Debian')
    assert.notEqual(c.state(), 'connected', 'the previous target cannot supply a green state')
    assert.deepEqual(c.checks.map(p => p.distro), [distro, 'Debian'])
    await first.release(connected)
    assert.equal(c.state(), 'checking', 'a late result for Ubuntu cannot mark Debian as connected')
    await second.release({ status: 'failed', reason: 'connection-failed', distro: 'Debian' })
    assert.equal(c.state(), 'failed')
  })
})
test('editing the Linux user retires a green WSL result and ignores the prior user response', { timeout: 10_000 }, async () => {
  const users = { alice: deferredReply(), bob: deferredReply() }
  const wslConnectionCheck = ({ username, distro }) => users[username]?.promise ?? { status: 'connected', distro }
  await usingClient({ wslConnectionCheck }, async c => {
    assert.equal(c.state(), 'connected')
    for (const name of ['alice', 'bob']) {
      await c.input('#dww-username', name)
      assert.notEqual(c.state(), 'connected', `typing ${name} immediately retires the previous result`)
      await pause(400)
      assert.equal(c.checks.at(-1).username, name)
    }
    await users.alice.release({ ...connected, username: 'alice' })
    assert.equal(c.state(), 'checking', 'Alice cannot turn Bob green')
    await users.bob.release({ ...connected, username: 'bob' })
    assert.equal(c.state(), 'connected')
  })
})
dialog('reopening the WSL dialog checks its connection again instead of retaining an earlier green state', {}, async c => {
  assert.equal(c.state(), 'connected')
  await c.escape()
  assert.equal(c.find('.dww-card'), null)
  c.scenario.wslConnectionCheck = { status: 'failed', reason: 'connection-failed', distro }
  await c.click('.dww-action')
  assert.equal(c.checks.length, 2)
  assert.equal(c.state(), 'failed', 'the new open uses its own answer')
})

function noError(c, reason) {
  const row = c.find('.dww-error')
  assert.ok(row === null, `${reason}: ${row?.outerHTML ?? ''}`)
}
function errorRow(c, key, length) {
  const row = c.find('.dww-error')
  assert.ok(row !== null, `${key} must draw a row`)
  assert.match(row.textContent ?? '', new RegExp(c.zh(key).slice(0, length)), `expected ${key}, got: ${row.textContent}`)
  return row.textContent ?? ''
}
dialog('a healthy install opens the dialog and draws no error row at all', {}, c => {
  assert.ok(c.find('.dww-card') !== null, 'the dialog must open')
  noError(c, 'an error row was drawn on a healthy install')
  assert.ok(c.find('.dww-retry') === null, 'no retry control without a failure')
  assert.deepEqual(c.options(), ['Ubuntu-24.04'], 'the distribution list is what the host answered')
  assert.equal(c.all('.dww-dir-row').length, 1, 'the directory tree filled')
})
const presetAnswer = value => ({ before: c => { c.face.checkPreset = async () => value } })
dialog('a blank message from any path draws nothing', {}, c => noError(c, 'an empty message drew a row'), presetAnswer(''))
dialog('a failed browse on one distribution is retired by a successful one on another', {
  listDistros: ['Ubuntu-22.04', distro], listDir: p => p.distro === distro ? 'refuse' : directory(p.path),
}, async c => {
  noError(c, 'the healthy open draws no row')
  await c.select(distro)
  errorRow(c, 'error.loadDir', 6)
  await c.select('Ubuntu-22.04')
  noError(c, 'a successful browse must retire the browse failure it replaces')
  assert.ok(c.all('.dww-dir-row').length >= 1, 'and the listing is what loaded')
})
dialog('the trigger stays in the tree while the dialog is open, out of the tab order', {}, c => {
  const trigger = c.find('.dww-action')
  assert.ok(trigger !== null, 'the trigger must remain mounted')
  assert.equal(trigger.getAttribute('aria-hidden'), 'true')
  assert.equal(trigger.getAttribute('tabindex'), '-1')
  assert.match(trigger.textContent, /WSL工作区/, 'the wide form carries the label')
})
dialog('a preset failure names the variant and the host\'s own reason', {
  variantStatus: partial(2, "Cannot find module 'js-yaml'"), presets: 'none',
}, c => {
  const strip = c.find('.dww-error')
  assert.ok(strip !== null, 'a generation failure must draw a row')
  const text = strip.textContent ?? ''
  for (const pattern of [/wsl-code/, /Cannot find module 'js-yaml'/, /5\/6/]) {
    assert.match(text, pattern, `the row must include ${pattern}, got: ${text}`)
  }
  assert.ok(c.find('.dww-retry') !== null, 'a failure offers Retry')
})
const refused = { listDistros: 'refuse' }
dialog('a refused distro list is reported in words and leaves the form usable', refused, c => {
  errorRow(c, 'error.loadDistros', 8)
  assert.ok(c.find('.dww-card') !== null, 'the dialog stays open')
  assert.ok(c.find('#dww-path') !== null, 'the form is still there')
})
dialog('a directory that cannot be listed names the directory failure, not the distro one', { listDir: 'refuse' }, c => {
  const text = errorRow(c, 'error.loadDir', 6)
  assert.doesNotMatch(text, new RegExp(c.zh('error.loadDistros').slice(0, 6)), 'a browse failure must not blame the distro')
})
test('Escape closes an idle dialog and is ignored while a create is in flight', { timeout: 10_000 }, async () => {
  const pending = deferredReply()
  await usingClient({ check: () => pending.promise }, async c => {
    await c.escape()
    assert.ok(c.find('.dww-card') === null, 'Escape closes an idle dialog')
    await c.click('.dww-action')
    await c.click('.dww-btn--primary')
    assert.equal(c.find('.dww-btn--primary').disabled, true, 'the create is in flight')
    await c.escape()
    assert.ok(c.find('.dww-card') !== null, 'Escape must not close a busy dialog')
    await pending.release({ exists: true, isDirectory: true })
  })
})
dialog('the help panel opens over the form and closing it restores the same message', refused, async c => {
  const message = () => c.find('.dww-error')?.textContent ?? ''
  const before = message()
  await c.click('.dww-help-btn')
  assert.ok(c.find('.dww-error') === null, 'the panel replaces the body')
  assert.match(c.container.textContent ?? '', /0\.7\.8/, 'the panel names the build it is describing')
  await c.click('.dww-help-btn')
  assert.equal(message(), before, 'closing the panel must return the same message')
})
dialog('Retry re-runs the open pass instead of only clearing the message', refused, async c => {
  assert.ok(c.find('.dww-error') !== null, 'the first pass failed')
  const passes = () => c.calls.filter(name => name === 'listDistros').length
  const first = passes()
  c.scenario.listDistros = [distro]
  await c.click('.dww-retry')
  assert.equal(passes(), first + 1, 'Retry must ask the host again')
  noError(c, 'the retried pass succeeded, so the row must be gone')
  assert.deepEqual(c.options(), ['Ubuntu-24.04'], 'and the values it fetched must be on screen')
})
dialog('the rail form renders the control a collapsed sidebar actually shows', {}, async c => {
  const rail = c.find('.dww-action--rail')
  assert.ok(rail !== null, 'the collapsed form must render the rail class')
  assert.equal((rail.textContent ?? '').trim(), 'W', `the rail draws only a letter, got: ${rail.textContent}`)
  assert.equal(rail.getAttribute('aria-label'), c.zh('action.title'), 'the accessible name must say what the button is')
  assert.ok(c.find('.dww-card') === null, 'rendering the rail does not open the dialog')
  await c.click('.dww-action--rail')
  assert.ok(c.find('.dww-card') !== null, 'and the rail control is the way in')
}, { open: false, wide: false })
test('the preset answer is rendered by its text, whichever shape it arrives in', { timeout: 15_000 }, async () => {
  for (const value of [undefined, null, '', 'wsl-code: Cannot find module js-yaml']) {
    await usingClient({}, c => {
      if (!value) return noError(c, `${JSON.stringify(value)} must draw no row`)
      const strip = c.find('.dww-error')
      assert.ok(strip !== null, 'a sentence must draw a row')
      assert.match(strip.textContent ?? '', /wsl-code/, 'the row carries its own text')
      assert.notEqual((strip.textContent ?? '').trim(), '', 'a drawn row is never empty')
    }, presetAnswer(value))
  }
})
test('no reachable state draws an error row around nothing', { timeout: 20_000 }, async () => {
  for (const [label, options] of [
    ['healthy install', {}], ['a refused distro list', refused],
    ['a partial generation', { variantStatus: partial(3, 'boom'), presets: 'none' }],
  ]) {
    for (const wide of [true, false]) await usingClient(options, c => {
      const strips = c.all('.dww-error')
      for (const strip of strips) assert.notEqual((strip.textContent ?? '').trim(), '',
        `${label} in the ${wide ? 'wide' : 'rail'} form drew an empty row: ${strip.outerHTML}`)
      if (label === 'a partial generation') assert.ok(strips.length >= 1, `${label}: missing row in wide=${wide}`)
    }, { wide })
  }
})

function element(html, role) {
  const el = document.createElement('div')
  if (role) el.setAttribute('role', role)
  el.innerHTML = html
  return el
}
const menuOf = html => element(html, 'menu')
async function withMenu(menu, check, wait = 0) {
  try {
    await act(async () => { document.body.appendChild(menu) })
    await pause(wait)
    await check(menu)
  } finally { menu.remove() }
}
beforeRender('the entry joins the section header beside the shipped add control', async c => {
  const region = element('<div class="host_sectionHeader"><div class="host_headerActions">'
    + '<button type="button" class="host_icon" aria-label="search"></button>'
    + '<button type="button" class="host_icon" aria-label="add workspace"></button></div></div>')
  region.className = 'host_region'
  document.body.appendChild(region)
  try {
    await c.render()
    await update(() => region.appendChild(c.container))
    const entry = region.querySelector('.dww-header-entry')
    assert.ok(entry !== null, `the header carries no entry: ${region.innerHTML.slice(0, 300)}`)
    assert.equal(entry.className, 'host_icon dww-header-entry', 'match the shipped control dimensions')
    assert.equal(entry.getAttribute('data-tooltip'), c.zh('action.entry'), 'use the shell tooltip primitive')
    assert.equal(entry.title, '', 'no native title bubble')
    assert.equal(entry.closest('[class*="_headerActions"]')?.lastElementChild?.contains(entry), true, 'inside the action strip')
    assert.equal(c.find('.dww-action').hidden, true, 'the footer steps aside while the header carries the entry')
    await click(entry)
    assert.ok(c.find('.dww-card') !== null, 'the header entry opens the same dialog')
    await c.escape()
    assert.ok(region.querySelector('.dww-header-entry') !== null, 'the header entry returns after the dialog closes')
  } finally { region.remove() }
})
beforeRender('the workspace picker menu carries the WSL row under the shipped one', async c => {
  const menu = menuOf('<div class="host_itemWrap"><button type="button" role="menuitem" class="host_item" aria-keyshortcuts="Alt+N">'
    + '<span class="host_itemLabel">添加工作区…</span><span class="host_itemHint">Ctrl+N</span></button></div>')
  document.body.appendChild(menu)
  await c.render()
  await withMenu(menu, async () => {
    const entry = menu.querySelector('[data-dww-menu-entry]')
    assert.ok(entry !== null, `the menu carries no entry: ${menu.innerHTML.slice(0, 300)}`)
    assert.equal(entry.previousElementSibling, menu.querySelector('.host_itemWrap'), 'immediately below the shipped row')
    assert.equal(entry.querySelector('.host_itemLabel')?.textContent, c.zh('action.entry'), 'change only the label')
    assert.equal(entry.querySelector('svg, .host_item') !== null, true, 'preserve shipped icon and classes')
    await click(entry.querySelector('button'))
    assert.ok(c.find('.dww-card') !== null, 'the menu row opens the same dialog')
  })
})
const item = (name, icon = '', style = '') => '<div class="host_itemWrap">'
  + `<button type="button" role="menuitem" class="host_item${style}">${icon}<span class="host_itemName">${name}</span></button></div>`
const modes = ['标准模式', 'WSL · 标准模式', 'WSL · PTC 模式', 'WSL · 精简模式']
function picker(name, options, labels, selected, check) {
  sidebar(name, options, async c => {
    const menu = menuOf(labels.map(label => item(label)).join(''))
    menu.querySelectorAll('button')[selected].insertAdjacentHTML('beforeend', '<span class="host_check"></span>')
    const visible = () => [...menu.querySelectorAll('.host_itemWrap')].filter(wrap => wrap.style.display !== 'none')
      .map(wrap => wrap.querySelector('.host_itemName').textContent)
    await withMenu(menu, () => check(menu, visible))
  })
}
const enabled = menu => [...menu.querySelectorAll('button')].every(button => !button.disabled)
const ready = menu => assert.equal(menu.getAttribute('data-dww-presets-ready'), '', 'menu must be released')
picker('the mode picker lists one family, whichever workspace the session belongs to', {},
  ['标准模式', 'WSL · 标准模式', 'PTC 模式', 'WSL · PTC 模式'], 0, async (menu, visible) => {
    assert.deepEqual(visible(), ['标准模式', 'PTC 模式'], 'a shipped-mode session lists the shipped modes')
    assert.equal(menu.querySelector('.host_item[disabled]')?.closest('.host_itemWrap').style.display, 'none',
      'a hidden row also leaves the keyboard order')
    await update(() => {
      const rows = menu.querySelectorAll('.host_itemWrap')
      rows[0].querySelector('.host_check').remove()
      rows[1].querySelector('button').insertAdjacentHTML('beforeend', '<span class="host_check"></span>')
    })
    assert.deepEqual(visible(), ['WSL · 标准模式', 'WSL · PTC 模式'], 'a WSL session lists the WSL variants')
  })
picker('a WSL session whose family has no other variant in the menu is not left with a one-row mode picker',
  { presets: 'none' }, ['WSL · 标准模式', '标准模式', 'PTC 模式'], 0, async (menu, visible) => {
    assert.deepEqual(visible().sort(), ['PTC 模式', 'WSL · 标准模式', '标准模式'], 'no second WSL row, keep all modes')
    assert.equal(enabled(menu), true, 'do not leave rows disabled')
    await pause(100)
    ready(menu)
  })
picker('a healthy WSL roster still trims the menu to its own family', {}, modes, 1, (_, visible) => {
  assert.deepEqual(visible(), ['WSL · 标准模式', 'WSL · PTC 模式', 'WSL · 精简模式'], 'show the WSL family')
})
beforeRender('a menu that only resembles the preset picker is not left hidden', async c => {
  const menu = menuOf('<button type="button" role="menuitem"><span class="host_itemName"></span></button>')
  document.body.appendChild(menu)
  await c.render()
  await withMenu(menu, () => {
    ready(menu)
    assert.equal(menu.querySelector('button')?.parentElement, menu, 'do not move or filter an unrecognized menu')
  }, 100)
})

function blankSession() {
  const s1 = {
    blank: true, cwd: '\\\\wsl.localhost\\Ubuntu\\home\\ruler',
    retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'wsl-standard' },
  }
  return { listState: { ids: ['s1'], byId: { s1 } } }
}
sidebar('nothing is contributed to the session row menu, because that exit cannot work there', blankSession(), c => {
  assert.equal(c.seats.has('sidebar.workspaces.session.menu.item'), false, 'unexpected session menu contribution')
})
const registration = (record, workspaceList) => ({
  listWorkspaceRecords: [record], removeWorkspace: { removed: record.path }, workspaceList,
})
function projectRow(id) {
  const row = element('<span class="host_title">issue129</span>')
  row.className = 'host_projectRow'
  row.setAttribute('data-row-key', `workspace:${id}`)
  return row
}
sidebar('the workspace menu clears the registration of a WSL workspace, and only that one', registration(
  { path: 'd:\\temp\\issue129', distro: 'Ubuntu', username: 'ruler' },
  { getSnapshot: () => ({ items: [{ workspaceId: 'w1', path: 'D:\\temp\\issue129' }, { workspaceId: 'w2', path: 'C:\\Users\\ruler\\proj' }] }) },
), async c => {
  const w1 = projectRow('w1'), w2 = projectRow('w2')
  const menu = menuOf(item('重命名') + item('删除工作区', '<svg viewBox="0 0 16 16"></svg>', ' host_danger'))
  const notice = await c.notice()
  try {
    await update(() => {
      document.body.append(w1, w2, menu)
      w1.classList.add('host_menuOpen')
    })
    const exit = menu.querySelector('[data-dww-ws-exit]')
    assert.ok(exit !== null, `the workspace menu carries no exit: ${menu.innerHTML.slice(0, 400)}`)
    assert.equal(exit.getAttribute('data-dww-ws-exit'), 'D:\\temp\\issue129', 'target the workspace whose menu is open')
    assert.equal(exit.textContent.trim(), c.zh('exit.workspace'))
    assert.equal(exit.previousElementSibling?.querySelector('.host_itemName')?.textContent, '删除工作区', 'below Delete')
    assert.equal(exit.querySelector('svg[viewBox="0 0 16 16"]'), null, 'remove the cloned trash glyph')
    assert.equal(exit.querySelector('.dww-menu-icon svg[data-icon="right-up"]') !== null, true, 'use the shell leave glyph')
    await click(exit.querySelector('button'))
    assert.ok(c.calls.includes('removeWorkspace'), 'the click clears the registration through the host route')
    assert.match(notice.container.textContent, /已退出 WSL 工作区/, 'with a receipt naming the path')
    assert.match(notice.container.textContent, /D:\\temp\\issue129/, 'the receipt carries the registration it removed')
    await update(() => {
      w1.classList.remove('host_menuOpen')
      w2.classList.add('host_menuOpen')
      menu.remove()
      document.body.append(menu)
    })
    assert.equal(menu.querySelector('[data-dww-ws-exit]'), null, 'no exit on a non-WSL workspace')
  } finally {
    for (const el of [w1, w2, menu]) el.remove()
  }
})
picker('the mode picker is the blank session’s exit: it lists every mode it can still accept', blankSession(), modes, 1, async (menu, visible) => {
  await pause(100)
  assert.deepEqual(visible(), ['标准模式', 'WSL · 标准模式', 'WSL · PTC 模式', 'WSL · 精简模式'], 'offer plain modes too')
  ready(menu)
  assert.equal(enabled(menu), true, 'no row is left unusable')
})
sidebar('a blank session the user moved off a WSL variant is not bound back', blankSession(), async c => {
  await flush()
  assert.equal(c.selectCalls.length, 0, 'already a WSL variant')
  c.listState.byId.s1.projectionValues = { agentPreset: 'standard' }
  for (let i = 0; i < 2; i++) {
    c.notifyList()
    await flush()
  }
  assert.deepEqual(c.selectCalls.filter(call => call.sessionId === 's1'), [],
    `the binder recomposed the mode the user just chose: ${JSON.stringify(c.selectCalls)}`)
})
test('a registration the host no longer has a workspace for is cleared once the list is trustworthy', { timeout: 10_000 }, async () => {
  const present = [{ workspaceId: 'w1', path: 'D:\\temp\\gone-ws' }]
  const other = [{ workspaceId: 'w2', path: 'D:\\other' }]
  for (const [scenario, initial, next, expected] of [
    ['orphan', other, null, true], ['hosted', present, null, false],
    ['loading', [], [], false], ['last removed', present, [], true],
  ]) {
    let items = initial
    const listeners = new Set()
    const options = registration({ path: 'd:\\temp\\gone-ws', distro: 'Ubuntu' }, {
      getSnapshot: () => ({ items }),
      subscribe(fn) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    })
    await usingClient(options, async c => {
      await flush()
      if (next !== null) {
        assert.ok(!c.calls.includes('removeWorkspace'), scenario + ': premature removal')
        items = next
        for (const notify of listeners) notify()
        await flush()
      }
      assert.equal(c.calls.includes('removeWorkspace'), expected, scenario)
    }, { open: false })
  }
})
sidebar('creating a WSL workspace leaves a light receipt telling the user both ways out', {}, async c => {
  const notice = await c.notice()
  assert.equal(notice.find('.host-toast'), null, 'nothing on screen before the create')
  let failure
  await act(async () => { failure = await c.face.createWorkspace('/mnt/d/temp/issue129', 'ruler', 'Ubuntu') })
  await flush()
  assert.equal(failure, undefined, 'the create itself succeeded')
  const card = notice.find('.host-toast')
  assert.ok(card !== null, 'the create left no receipt')
  assert.equal(card.dataset.tone, 'success')
  assert.match(card.textContent, /已登记为 WSL 工作区/)
  assert.match(card.textContent, /模式选择器/, 'the receipt names the picker as the single-session exit')
  assert.match(card.textContent, /工作区菜单/, 'and the workspace menu as the whole-workspace exit')
  assert.doesNotMatch(card.textContent, /会话菜单|会话的菜单/, 'the withdrawn session menu is not offered again')
  assert.ok(card.textContent.length < 90, `the receipt grew back long: ${card.textContent.length}`)
  await notice.click('.host-toast')
  assert.equal(notice.find('.host-toast'), null, 'the shell’s own dismissal takes it down')
})
