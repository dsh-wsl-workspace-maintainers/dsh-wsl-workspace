// Run the shipped client against both service generations. Each test gets a
// new VM. Late services, promise settlement and list events are independent.
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import fs from 'node:fs'
import { workspaceStore } from './support/workspace-store.ts'
import { getWindowsWorkspace, listWorkspaceRecords } from '../src/shared/wsl-credentials.ts'

const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const flush = () => new Promise(resolve => setImmediate(resolve))
const standard = { id: 'standard', isDefault: true }
const fullRoster = () => ['standard', 'code', 'ptc', 'minimal', 'cordis', 'custom']
  .flatMap(id => [{ id, isDefault: id === 'standard' }, { id: `wsl-${id}` }])
const project = 'D:/projects/demo'
const linuxLink = '/root/project/tsdown.config.ts'
const driveLink = '/mnt/d/projects/demo/report.md'
const ubuntu = { status: 'bound', distro: 'Ubuntu-20.04' }
const session = (agentPreset = 'wsl-standard', cwd = project) =>
  ({ blank: false, cwd, projectionValues: { agentPreset } })

// Only shorten the clock. Keep the real abort event and a referenced watchdog
// so that an unbounded call is a failure even when native timers are unref'd.
const deadline = 60
function hang(signal) {
  return new Promise((_resolve, reject) => {
    const timer = setTimeout(() => reject(Error('the call was never aborted')), deadline * 20)
    function abort() {
      clearTimeout(timer)
      reject(new DOMException('The operation was aborted', 'AbortError'))
    }
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
  })
}

function fixture(t, {
  sessionCreate, legacy = false, late, startService = legacy ? 'legacy' : 'ui', sidebarRight, workspaceList,
  records = [], roster = fullRoster(), variantStatus = 'absent', referenceBindings, apiHttpStatus, apiHangs,
} = {}) {
  let plugin, dialog, tick
  const subscribers = new Set()
  const effects = [], calls = [], opened = [], pending = [], diagnostics = []
  const summary = { blank: true, cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\fixture', retainedBy: { mainView: 0 } }
  const state = { ids: ['s1'], byId: { s1: summary } }
  function setPreset(agentPreset) {
    if (legacy) summary.agentPreset = agentPreset
    else summary.projectionValues = { agentPreset }
  }
  setPreset('standard')
  const startSession = id => { calls.push(['start', id]) }
  const log = name => calls.filter(([op]) => op === name).map(([, value]) => value)
  const list = { getSnapshot: () => state, subscribe(fn) {
    subscribers.add(fn)
    return () => subscribers.delete(fn)
  } }
  const services = {
    sessions: { list, ...(sessionCreate && { create: sessionCreate }) },
    workspaces: { list: workspaceList, async create() {
      calls.push(['create'])
      return { workspaceId: 'w1' }
    } },
  }
  if (sidebarRight) services.sidebarRight = {
    openResource: (address, opts) => { opened.push(['openResource', address, opts]) },
    openResourceIn: (id, address, opts) => { opened.push(['openResourceIn', id, address, opts]) },
  }
  if (legacy) services.sessions.noteAgentPreset = (_id, id) => {
    calls.push(['note', id])
    setPreset(id)
  }
  if (startService === 'legacy') services.workspaces.startSession = startSession
  const get = key => services[key]
  const effect = fn => effects.push(fn())
  function runInjections() {
    for (;;) {
      const i = pending.findIndex(({ deps }) => deps.every(dep => get(dep) !== undefined))
      if (i === -1) return
      pending.splice(i, 1)[0].callback({ get, effect })
    }
  }
  function select(id) {
    calls.push(['select', id])
    setPreset(id)
    return { ok: true }
  }
  function mount() {
    const list = () => ({ ok: true, value: { presets: roster } })
    if (legacy) {
      services.connection = { api: { agentPresets: {
        list: async () => ({ result: list() }),
        select: async args => ({ result: select(args.agentPreset) }),
      } } }
      return
    }
    services['remote.agentPresets'] = { list: async () => list(), select: async (_, id) => select(id) }
    if (startService === 'ui') services.uiWorkspace = { startSession }
    runInjections()
  }
  if (!late) mount()
  const ctx = {
    get, effect, locale: { register: () => () => {}, bind: () => key => key },
    inject(deps, callback) {
      pending.push({ deps, callback })
      runInjections()
    },
    slots: { inject: (_, fn) => fn(), register(config) {
      if (config.name === 'sidebar.footer.action') dialog = config.inject()
      return () => {}
    } },
  }
  services.slots = ctx.slots
  async function reply({ method, params }) {
    if (method === 'referenceSession') {
      calls.push([method, params.sessionId])
      return referenceBindings === undefined
        ? { ok: false, error: 'unknown method referenceSession' }
        : { ok: true, value: await (referenceBindings[params.sessionId] ?? { status: 'unknown' }) }
    }
    if (method === 'variantStatus') return variantStatus === 'absent'
      ? { ok: false, error: 'unknown method "variantStatus"' } : { ok: true, value: variantStatus }
    if (method === 'listWorkspaceRecords') return { ok: true, value: typeof records === 'function' ? await records() : records }
    return { ok: true, value: [] }
  }
  vm.runInNewContext(source, {
    window: {
      __ModuleLoader__: { load: mod => { plugin = mod.factory(() => ({})) } },
      setInterval: fn => (tick = fn, 1), clearInterval: () => { tick = undefined },
    },
    __DSH_WSL_REFERENCE_DEBUG__: true,
    console: { ...console, debug: (...args) => diagnostics.push(args) },
    document: { getElementById: () => ({}), querySelector: () => ({}) },
    AbortController, AbortSignal: new Proxy(AbortSignal, {
      get: (target, key) => key === 'timeout'
        ? ms => target.timeout(Math.min(ms, deadline)) : Reflect.get(target, key, target),
    }),
    async fetch(_, init) {
      if (apiHangs) return hang(init.signal)
      if (apiHttpStatus != null) return {
        ok: false, status: apiHttpStatus, statusText: 'Internal Server Error',
        json: async () => { throw Error('the body is an error page, not JSON') },
      }
      const request = JSON.parse(init.body)
      if (request.method === 'removeWorkspace') calls.push(['remove', request.params.path])
      return { ok: true, status: 200, json: () => reply(request) }
    },
  })
  plugin.apply(ctx)
  const dispose = () => {
    for (const fn of effects.splice(0).reverse()) if (typeof fn === 'function') fn()
  }
  t.after(dispose)
  return {
    calls, services, dialog, mount, summary, setPreset, opened, pending, state, diagnostics, dispose, log,
    reapply: () => plugin.apply(ctx), tick: () => tick?.(), setVariantStatus: value => { variantStatus = value },
    emit() {
      for (const fn of [...subscribers]) fn()
      return flush()
    },
    open: (...args) => services.sidebarRight.openResource(...args),
    tab: (...args) => services.sidebarRight.openResourceIn(...args),
    create: () => dialog.createWorkspace('/home/mille/ws', 'mille', 'Ubuntu'),
  }
}

// Apply initial session changes synchronously, before the first roster read resolves.
async function start(t, { cwd, blank, preset, ...options } = {}) {
  const f = fixture(t, options)
  if (cwd !== undefined) f.summary.cwd = cwd
  if (blank !== undefined) f.summary.blank = blank
  if (preset !== undefined) f.setPreset(preset)
  await flush()
  return f
}
function client(name, options, check) {
  test(name, async t => check(await start(t, options), t))
}
const sidebar = { sidebarRight: true }
const listOf = path => ({ getSnapshot: () => ({ items: [{ path }] }) })
const selected = f => f.log('select')

test('workspace reconciliation keeps UNC aliases and distinguishes Linux case', async t => {
  const key = '\\\\wsl.localhost\\Debian\\home\\Repo'
  const other = '\\\\wsl.localhost\\Debian\\home\\repo'
  for (const path of [key, key + '\\', '//wsl$/debian/home/Repo', '\\\\wsl$\\Debian\\home\\Repo']) {
    const f = await start(t, { workspaceList: listOf(path), records: [{ path: key }, { path: other }] })
    f.dispose()
    assert.deepEqual(f.calls.filter(([op]) => op === 'remove'), [['remove', other]], path)
  }
})

async function createAndOpen(f) {
  assert.equal(await f.create(), undefined)
  assert.equal(f.log('create').length, 1)
  assert.deepEqual(f.log('start'), ['w1'])
}
for (const legacy of [true, false]) {
  const line = legacy ? 'legacy' : 'current'
  test(line + ': only the newest workspace response can bind or retire a registration', async t => {
    const cwd = 'R:\\Sample\\Workspace'
    const registered = [{ path: 'r:\\sample\\workspace', distro: 'Debian' }]
    for (const adding of [false, true]) {
      const reads = []
      let changed
      const workspaceList = { ...listOf(cwd), subscribe(notify) {
        changed = notify
        return () => { changed = undefined }
      } }
      const f = await start(t, { legacy, cwd, blank: false, workspaceList, records: () => new Promise(r => reads.push(r)) })
      changed()
      await flush()
      assert.equal(reads.length, 2)
      reads[1](adding ? registered : [])
      await flush()
      reads[0]([...(adding ? [] : registered), { path: 'R:\\Stale' }])
      await flush()
      f.summary.blank = true
      await f.emit()
      f.dispose()
      assert.deepEqual(selected(f), adding ? ['wsl-standard'] : [], 'late snapshot replaced the latest binding')
      assert.ok(!f.calls.some(([op]) => op === 'remove'), 'a stale read requested removal')
    }
  })
  test(line + ': a successful drive registration wins over a read already in flight', async t => {
    const old = Promise.withResolvers()
    const f = await start(t, { legacy, blank: false, cwd: 'R:/Sample', records: () => old.promise })
    assert.equal(await f.dialog.createWorkspace('/mnt/r/Sample', undefined, 'Debian'), undefined)
    old.resolve([])
    await flush()
    f.summary.blank = true
    await f.emit()
    f.dispose()
    assert.deepEqual(selected(f), ['wsl-standard'])
  })
  test(line + ': a disposed client never binds or prunes on a late reply', async t => {
    const read = Promise.withResolvers()
    const f = await start(t, { legacy, cwd: 'R:\\Late', records: () => read.promise, workspaceList: listOf('R:\\Elsewhere') })
    f.dispose()
    read.resolve([{ path: 'R:\\Late', distro: 'Debian' }])
    await flush()
    assert.deepEqual(f.calls, [])
  })
  client(`${line}: apply() survives a runtime that exposes no version-specific service`,
    { legacy, late: true, startService: 'none' }, f => assert.equal(selected(f).length, 0))
  client(`${line}: a blank WSL session binds to its WSL variant`, { legacy }, f => assert.deepEqual(selected(f), ['wsl-standard']))
  client(`${line}: a blank session binds when the services land after apply`, { legacy, late: true }, async f => {
    f.mount()
    f.tick()
    await flush()
    assert.deepEqual(selected(f), ['wsl-standard'])
  })
  test(`${line}: every mode converges to its WSL variant`, async t => {
    for (const mode of ['code', 'ptc', 'minimal', 'cordis', 'custom']) {
      const f = await start(t, { legacy })
      f.setPreset(mode)
      await f.emit()
      assert.equal(selected(f).at(-1), `wsl-${mode}`)
      f.dispose()
    }
  })
  client(`${line}: picking a plain mode in the picker takes that session out of the WSL world`, { legacy }, async f => {
    assert.deepEqual(selected(f), ['wsl-standard'], 'the blank WSL session arrives composed onto its variant')
    await f.emit()
    f.summary.retainedBy = { mainView: 1 }
    f.setPreset('standard')
    await f.emit()
    await f.emit()
    assert.deepEqual(selected(f), ['wsl-standard'], `the binder undid the picker choice: ${JSON.stringify(selected(f))}`)
  })
  client(`${line}: create & open starts a session in the new workspace`, { legacy }, createAndOpen)
}
client('current: create & open starts a session when uiWorkspace registers after apply', { late: true }, async f => {
  assert.equal(typeof f.services.uiWorkspace, 'undefined')
  f.mount()
  await createAndOpen(f)
})
test('create & open refuses without a session starter, and writes nothing', async t => {
  for (const legacy of [true, false]) {
    const f = await start(t, { legacy, startService: 'none' })
    const error = await f.create()
    assert.equal(typeof error, 'string')
    assert.match(error, /session API unavailable/)
    assert.equal(f.log('create').length, 0)
    f.dispose()
  }
})
client('current: create & open never falls back to the legacy starter', { startService: 'ui' }, async f => {
  assert.equal(await f.create(), undefined)
  assert.deepEqual(f.log('start'), ['w1'])
})
client('a host call that never answers is reported as a timeout, not awaited for ever',
  { apiHangs: true }, async f => assert.match(String(await f.create()), /did not answer within 30s/))
client('a non-2xx answer names its status instead of reporting a parse failure', { apiHttpStatus: 500 }, async f => {
  const error = String(await f.create())
  assert.match(error, /HTTP 500/)
  assert.doesNotMatch(error, /non-JSON/)
})

const url = (id, path) => `dsh-resource://file/session/${id}/${path}`
function addressFor(id, cwd, path) {
  const normalized = path.replaceAll('\\', '/')
  const root = cwd.replaceAll('\\', '/').replace(/\/+$/, '')
  const absolute = root && !/^(?:[a-z]:)?\//i.test(normalized) ? root + '/' + normalized.replace(/^(?:\.\/)+/, '') : normalized
  return url(id, absolute)
}
const local = (f, path) => addressFor('s1', f.summary.cwd, path)
const opened = (f, address, options, reason) => assert.deepEqual(f.opened, [['openResource', address, options]], reason)
client('current: a WSL reference is translated to the file the model named', sidebar, async f => {
  f.open(local(f, '/mnt/d/AORUS/Documents/pkg/package.json'))
  opened(f, url('s1', 'D:/AORUS/Documents/pkg/package.json'))
  f.opened.length = 0
  f.open(local(f, '/tmp/fixture/VERSION'))
  await flush()
  opened(f, url('s1', '//wsl.localhost/Ubuntu/tmp/fixture/VERSION'))
})
client('current: a session the user took out of the WSL world keeps its Windows addresses', sidebar, f => {
  assert.equal(f.summary.projectionValues.agentPreset, 'wsl-standard', 'the blank WSL session was composed onto its variant')
  f.setPreset('standard')
  const address = local(f, '/mnt/d/x.txt')
  f.open(address)
  opened(f, address, undefined, 'the WSL rewrite was still applied to a session that left the WSL world')
})
client('current: the translation also covers a tab action, and is undone on dispose', sidebar, f => {
  const controller = f.services.sidebarRight
  const address = local(f, '/mnt/d/x.txt')
  const tab = () => controller.openResourceIn('s1', address, { line: 3 })
  tab()
  assert.deepEqual(f.opened, [['openResourceIn', 's1', url('s1', 'D:/x.txt'), { line: 3 }]])
  f.dispose()
  f.opened.length = 0
  tab()
  assert.deepEqual(f.opened, [['openResourceIn', 's1', address, { line: 3 }]])
})
client('current: a drive workspace is translated from the registered distribution', {
  ...sidebar, cwd: 'D:\\AORUS\\Documents\\deepseek-harness\\default-workspace',
  records: [{ path: 'd:\\aorus\\documents\\deepseek-harness\\default-workspace', distro: 'Ubuntu', username: 'mille' }],
}, async f => {
  f.open(local(f, '/mnt/d/AORUS/Documents/deepseek-harness/default-workspace/pkg/a.json'))
  opened(f, url('s1', 'D:/AORUS/Documents/deepseek-harness/default-workspace/pkg/a.json'))
  f.opened.length = 0
  f.open(local(f, '/etc/hosts'))
  await flush()
  opened(f, url('s1', '//wsl.localhost/Ubuntu/etc/hosts'))
})
test('drive references agree with the host across legacy store spellings and session bindings', async t => {
  const file = workspaceStore(t)
  const cwd = 'D:/Projects/Demo'
  const canonical = ['d:\\projects\\demo', { distro: 'Debian' }]
  const legacy = ['d:\\\\projects\\demo', { distro: 'Ubuntu' }]
  const other = ['d:\\\\\\projects\\demo', { distro: 'Fedora' }]
  for (const [label, entries, expected] of [
    ['canonical first', [canonical, legacy], 'Debian'],
    ['canonical last', [legacy, canonical], 'Debian'],
    ['legacy only', [legacy], 'Ubuntu'],
    ['conflicting aliases', [legacy, other], undefined],
    ['reversed aliases', [other, legacy], undefined],
  ]) {
    fs.writeFileSync(file, JSON.stringify(Object.fromEntries(entries)))
    for (const binding of [undefined, { status: 'unknown' }, { status: 'bound', distro: 'Debian' }]) {
      await t.test(label + ' / ' + (binding?.status ?? 'old host'), async t => {
        assert.equal(getWindowsWorkspace(cwd)?.distro, expected)
        const records = listWorkspaceRecords()
        assert.equal(records.length, entries.length)
        const f = await start(t, {
          ...sidebar, cwd, blank: false, preset: 'wsl-standard', records,
          referenceBindings: binding && { s1: binding },
        })
        f.open(addressFor('s1', cwd, '/tmp/project-review.md'))
        await flush()
        const distro = binding?.distro ?? expected
        assert.deepEqual(f.opened.map(call => call[1]), distro
          ? ['dsh-resource://file/session/s1///wsl.localhost/' + distro + '/tmp/project-review.md'] : [])
      })
    }
  }
})

client('current: a session outside the WSL world keeps its references untouched', { ...sidebar, cwd: 'C:\\Users\\mille\\plain-workspace' }, f => {
  const address = local(f, '/mnt/d/x.txt')
  f.open(address)
  opened(f, address)
})
client('a release without a right Sidebar loads, and the hook simply does not install', {}, f => {
  assert.deepEqual(f.pending.flatMap(entry => entry.deps).sort(),
    ['inputTriggers', 'remote.forgePanel', 'remote.workspace', 'sidebarRight'])
  assert.equal(f.services.sidebarRight, undefined)
  assert.deepEqual(selected(f), ['wsl-standard'])
})

const broken = { id: 'wsl-code', broken: 'preset file is not readable' }
const healthy = { state: 'ok', produced: 6, sources: 6, failed: [], truncated: 0, generation: 4, at: 1767225600000 }
const partialOutcome = (generation = 3) => ({
  ...healthy, state: 'partial', produced: 5, generation,
  failed: [{ id: 'wsl-code', source: 'modes/code/agent-preset.yaml', reason: "Cannot find module 'js-yaml'" }],
})
async function presetError(f, ...details) {
  const message = await f.dialog.checkPreset()
  assert.equal(typeof message, 'string')
  for (const detail of ['wsl-code', ...details]) assert.ok(message.includes(detail), `missing ${detail} in ${message}`)
  assert.notEqual(message, 'error.presetMissing')
  assert.notEqual(message, 'error.presetBroken')
}
client('the dialog names the failed variant and the host\'s own reason',
  { roster: [standard], variantStatus: partialOutcome() }, f => presetError(f, "Cannot find module 'js-yaml'", '5/6'))
client('a healthy boot shows no preset error at all',
  { variantStatus: healthy }, async f => assert.equal(await f.dialog.checkPreset(), undefined))
client('an empty roster is a generation still running, not a missing plugin',
  { roster: [] }, async f => assert.equal(await f.dialog.checkPreset(), 'error.presetPending'))
test('a host without the outcome still answers from the roster, as before', async t => {
  for (const roster of [undefined, [standard, { id: 'wsl-standard' }, broken]]) {
    const f = await start(t, { roster })
    assert.equal(await f.dialog.checkPreset(), undefined)
    f.dispose()
  }
})
client('a host-marked-broken variant reports its own reason when nothing healthy is left',
  { roster: [standard, broken] }, f => presetError(f, 'preset file is not readable'))
client('an outcome older than one already read is not shown', { roster: [standard], variantStatus: partialOutcome(9) }, async f => {
  const first = await f.dialog.checkPreset()
  assert.ok(first.includes('wsl-code'), `the fresh outcome is reported, got: ${first}`)
  f.setVariantStatus(partialOutcome(8))
  assert.equal(await f.dialog.checkPreset(), undefined, 'a stale generation must not reach the dialog')
})

const driveSession = { ...sidebar, cwd: 'D:\\projects\\demo', blank: false, preset: 'wsl-standard' }
for (const legacy of [false, true]) {
  client(`${legacy ? 'legacy' : 'current'}: unregistered Windows cwd + WSL preset translates a file reference`,
    { ...driveSession, legacy }, f => {
      const options = { line: 7, column: 2, reveal: true }
      f.open(local(f, driveLink), options)
      opened(f, url('s1', project + '/report.md'), options)
      assert.deepEqual(selected(f), [], 'reference handling must not recompose the session')
    })
}
client('references keep the source session, not the visible or target session', sidebar, async f => {
  f.state.byId.source = session('wsl-standard', driveSession.cwd)
  f.tab('s1', addressFor('source', '', driveLink), { line: 12 })
  assert.deepEqual(f.opened, [['openResourceIn', 's1', url('source', project + '/report.md'), { line: 12 }]])
  f.opened.length = 0
  const internal = addressFor('source', '', '/home/user/report.md')
  f.open(internal)
  await flush()
  assert.equal(f.opened.length, 0, 'unknown distro is refused instead of being sent to Windows')
  f.state.byId.source.cwd = '\\\\wsl.localhost\\Debian\\projects\\demo'
  f.open(internal)
  await flush()
  assert.equal(f.opened.at(-1)[1], 'dsh-resource://file/session/source///wsl.localhost/Debian/home/user/report.md')
})
client('a later navigation handler survives disposal and old wrappers become inert on remount', sidebar, async f => {
  const controller = f.services.sidebarRight
  const pluginOpen = controller.openResource
  let laterCalls = 0
  const later = (...args) => {
    laterCalls++
    pluginOpen(...args)
  }
  controller.openResource = later
  f.dispose()
  assert.equal(controller.openResource, later)
  const address = addressFor('s1', '', '/mnt/d/x.txt')
  controller.openResource(address)
  assert.equal(f.opened.at(-1)[1], address)
  f.reapply()
  await flush()
  controller.openResource(address)
  assert.equal(f.opened.at(-1)[1], url('s1', 'D:/x.txt'))
  assert.equal(laterCalls, 2)
  f.dispose()
  assert.equal(controller.openResource, later)
})
function expectOpen(f, address, expected, reason) {
  f.open(address)
  assert.equal(f.opened.at(-1)[1], expected, reason)
}
client('reference world requires the source preset in the healthy host roster, not a prefix',
  { ...sidebar, cwd: project, blank: false }, async (f, t) => {
    const address = local(f, driveLink)
    for (const preset of ['standard', 'wsl-invented', undefined, null]) {
      f.setPreset(preset)
      expectOpen(f, address, address, String(preset))
    }
    f.setPreset('wsl-standard')
    expectOpen(f, address, url('s1', project + '/report.md'))
    f.summary.cwd = '/projects/demo'
    expectOpen(f, address, address, 'a native POSIX workspace is not a Windows-host boundary')
    f.dispose()
    const broken = await start(t, { ...driveSession, cwd: project, roster: [{ id: 'wsl-standard', broken: 'failed' }] })
    expectOpen(broken, address, address)
  })
test('[invariant] link translation follows the source execution world, never workspace registration', async t => {
  for (const records of [[], [{ path: 'd:\\projects\\demo', distro: 'Ubuntu', username: 'me' }]]) {
    const f = await start(t, { ...driveSession, records })
    const address = local(f, driveLink)
    expectOpen(f, address, url('s1', project + '/report.md'), `WSL session must not depend on registration (${records.length})`)
    f.opened.length = 0
    f.setPreset('standard')
    await flush()
    expectOpen(f, address, address, `native session must not be reclassified by links or registration (${records.length})`)
    f.dispose()
  }
})
test('a real ordinary file has one address for metadata, contents, native and Linux references', async t => {
  const { default: path } = await import('node:path')
  const { parseSessionFileAddress, fileAddressFor, sessionFileAddress } = await import('../src/client/references.ts')
  const base = process.platform === 'win32' ? (await import('node:os')).tmpdir() : '/mnt/d'
  if (!fs.existsSync(base)) { t.skip('requires Windows or the standard /mnt/d mount'); return; }
  const dir = fs.mkdtempSync(path.join(base, 'dsh-preview-regression-'))
  try {
    const windows = process.platform === 'win32'
    const nativeCwd = windows ? dir : dir.replace(/^\/mnt\/([a-z])/, (_, drive) => `${drive.toUpperCase()}:`).replaceAll('/', '\\')
    const toLinux = path => path.replace(/^([A-Za-z]):/, (_, drive) => `/mnt/${drive.toLowerCase()}`).replaceAll('\\', '/')
    const linuxCwd = windows ? toLinux(dir) : dir
    const name = '报告 #100%.md'
    const file = path.join(dir, name)
    fs.writeFileSync(file, '# preview regression: ordinary file\n')
    const f = await start(t, { ...driveSession, cwd: nativeCwd })
    const options = { params: { line: 3, column: 2 }, revealIfOpened: true }
    const address = sessionFileAddress('s1', `${linuxCwd}/${name}`)
    f.open(address, options)
    f.tab('other-tab-session', address, options)
    const expected = fileAddressFor('s1', nativeCwd, `${nativeCwd}/${name}`)
    assert.equal(f.opened[0][1], expected)
    assert.equal(f.opened[1][2], expected)
    assert.equal(f.opened[0][2], options)
    assert.equal(f.opened[1][3], options)
    const paths = f.opened.map(call => {
      const parsed = parseSessionFileAddress(call[call[0] === 'openResource' ? 1 : 2])
      assert.equal(parsed.sessionId, 's1')
      assert.ok(path.win32.isAbsolute(parsed.path), 'Desktop rejects relative paths in document previews')
      const absolute = path.win32.resolve(nativeCwd, 'another-tree', parsed.path)
      return windows ? absolute : toLinux(absolute)
    })
    assert.equal(paths[0], paths[1])
    assert.ok(fs.statSync(paths[0]).isFile())
    assert.equal(fs.readFileSync(paths[1], 'utf8'), fs.readFileSync(file, 'utf8'))
    f.open(expected)
    assert.equal(f.opened.at(-1)[1], expected, 'native spelling reuses the same content identity')
    f.dispose()
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})

const bindings = referenceBindings => ({ ...sidebar, referenceBindings })
client('Windows cwd + WSL mode: internal absolute links follow the source execution binding', bindings({
  explicit: ubuntu, defaultSelected: { status: 'bound', distro: 'Debian' }, conflict: { status: 'ambiguous' },
}), async f => {
  for (const id of ['explicit', 'defaultSelected', 'missing', 'conflict', 'windows']) {
    f.state.byId[id] = session(id === 'windows' ? 'standard' : 'wsl-standard')
  }
  for (const [id, distro] of [['explicit', 'Ubuntu-20.04'], ['defaultSelected', 'Debian']]) {
    const address = addressFor(id, project, linuxLink)
    const options = { params: { line: 3 }, revealIfOpened: true }
    f.open(address, options)
    f.tab('s1', address, options)
    await flush()
    const expected = url(id, `//wsl.localhost/${distro}${linuxLink}`)
    assert.equal(f.opened.at(-2)[1], expected)
    assert.equal(f.opened.at(-1)[2], expected)
    assert.equal(f.opened.at(-1)[3], options)
  }
  for (const id of ['missing', 'conflict', 'windows']) {
    f.opened.length = 0
    const address = addressFor(id, project, linuxLink)
    f.open(address)
    await flush()
    if (id === 'windows') assert.equal(f.opened.at(-1)[1], address)
    else assert.equal(f.opened.length, 0, `${id}: unresolved Linux paths never reach Windows`)
  }
  assert.ok(!f.log('referenceSession').includes('windows'))
})
test('new Host bindings: unknown uses the workspace distro; ambiguous and an invalid distro never open', async t => {
  for (const [id, binding, expected, stage] of [
    ['s1', { status: 'unknown' }, 1, 'binding-unknown-workspace-distro'],
    ['plain', { status: 'unknown' }, 0, 'binding-unknown'],
    ['s1', { status: 'ambiguous' }, 0, 'binding-ambiguous'],
    ['s1', { status: 'bound', distro: '../wrong' }, 0, 'binding-invalid'],
  ]) {
    const f = await start(t, bindings({ [id]: binding }))
    if (id === 'plain') f.state.byId.plain = session()
    f.open(addressFor(id, f.state.byId[id].cwd, '/root/same.md'))
    await flush()
    assert.equal(f.opened.length, expected, `${stage}: ${JSON.stringify(binding)}`)
    if (expected) assert.match(f.opened[0][1], /\/\/wsl\.localhost\/Ubuntu\/root\/same\.md$/)
    assert.ok(f.diagnostics.some(([, row]) => row.stage === stage), `${JSON.stringify(binding)} traces ${stage}`)
    f.dispose()
  }
  const { promise, resolve } = Promise.withResolvers()
  const f = await start(t, bindings({ s1: promise }))
  f.open(local(f, '/root/same.md'))
  f.dispose()
  resolve(ubuntu)
  await flush()
  assert.equal(f.opened.length, 0, 'an unmounted hook must not open after the Host replies')
})
test('a changed source session while binding is loading does not use stale coordinates', async t => {
  const { promise, resolve } = Promise.withResolvers()
  const f = await start(t, bindings({ s1: promise }))
  f.tab('target', local(f, '/root/same.md'), { params: { line: 2 } })
  f.setPreset('standard')
  resolve(ubuntu)
  await flush()
  assert.equal(f.opened.length, 0, 'a stale source does not dispatch an unresolved path')
})
client('fresh Windows WSL session: first internal link waits for its source summary, then opens once', bindings({ fresh: ubuntu }), async f => {
  f.tab('s1', addressFor('fresh', project, linuxLink), { params: { line: 1 } })
  await flush()
  assert.equal(f.opened.length, 0, 'never send a root-relative Linux path while the summary is absent')
  f.state.byId.fresh = { blank: false, cwd: project, projectionValues: {} }
  await f.emit()
  assert.equal(f.opened.length, 0, 'cwd alone does not establish execution world')
  f.state.byId.fresh.projectionValues.agentPreset = 'wsl-standard'
  await f.emit()
  const path = `//wsl.localhost/Ubuntu-20.04${linuxLink}`
  assert.deepEqual(f.opened, [['openResourceIn', 's1', url('fresh', path), { params: { line: 1 } }]])
  const rows = f.diagnostics.map(([, row]) => row).filter(row => row.sourceSessionId === 'fresh')
  assert.ok(rows.some(row => row.stage === 'summary-pending'))
  assert.ok(rows.some(row => row.stage === 'mode-pending'))
  assert.equal(rows.find(row => row.stage === 'handoff').path, path)
  for (const row of rows) for (const key of Object.keys(row)) {
    assert.ok(['sourceSessionId', 'stage', 'path', 'cwd', 'preset', 'distro', 'method'].includes(key))
  }
})
test('first click waits for world readiness without an extra click or tool call', async t => {
  const { promise, resolve } = Promise.withResolvers()
  const f = await start(t, bindings({ cold: promise }))
  f.state.byId.cold = session()
  f.open(addressFor('cold', project, linuxLink), { params: { line: 1 }, diagnosticSentinel: 'do-not-log-options' })
  await flush()
  assert.equal(f.opened.length, 0)
  resolve(ubuntu)
  await flush()
  assert.equal(f.opened.length, 1)
  assert.equal(f.opened[0][1], url('cold', `//wsl.localhost/Ubuntu-20.04${linuxLink}`))
  assert.ok(!JSON.stringify(f.diagnostics).includes('do-not-log-options'))
})
client('unmount cancels a first-click summary subscription', sidebar, async f => {
  f.open(addressFor('missing-summary', project, '/root/a.md'))
  await flush()
  assert.equal(f.opened.length, 0)
  f.dispose()
  f.state.byId['missing-summary'] = session()
  await f.emit()
  assert.equal(f.opened.length, 0)
})
client('same-instance comparison: recorded preset, not session age, controls Linux reference translation',
  bindings({ 'historical-wsl': ubuntu, 'fresh-wsl': ubuntu }), async f => {
    const { fileAddressFor, parseSessionFileAddress } = await import('../src/client/references.ts')
    const { win32 } = await import('node:path')
    const cwd = project
    const internal = linuxLink
    const drive = driveLink
    const snapshots = [
      ['historical-wsl', ['wsl-standard'], true],
      ['fresh-standard', [], false],
      ['fresh-wsl', ['wsl-standard'], true],
      ['historical-standard', [], false],
    ]
    for (const [id, selections, wsl] of snapshots) {
      const header = { agentPreset: 'standard' }
      const preset = selections.reduce((_state, selected) => selected, header.agentPreset)
      f.state.byId[id] = { blank: false, cwd, projectionValues: { agentPreset: preset } }
      for (const path of [internal, drive]) {
        f.opened.length = 0
        const original = fileAddressFor(id, cwd, path)
        f.tab('s1', original, { params: { line: 1 } })
        await flush()
        const finalAddress = f.opened[0][2]
        const expectedPath = path === internal
          ? `//wsl.localhost/Ubuntu-20.04${internal}`
          : 'D:/projects/demo/report.md'
        assert.equal(finalAddress, wsl ? fileAddressFor(id, cwd, expectedPath) : original)
        const final = parseSessionFileAddress(finalAddress)
        assert.equal(final.sessionId, id, 'visible/target session must never become source')
        assert.equal(win32.resolve(cwd, final.path), win32.resolve(cwd, wsl ? expectedPath : path))
      }
      for (const path of [
        `//wsl.localhost/Ubuntu-20.04${internal}`,
        `\\\\wsl.localhost\\Ubuntu-20.04\\root\\workspace\\dsh-superagent-prototype\\tsdown.config.ts`,
        `${cwd}/report.md`,
        './report.md',
      ]) {
        f.opened.length = 0
        const original = fileAddressFor(id, cwd, path)
        f.open(original)
        assert.equal(f.opened[0][1], original, 'native, UNC and relative addresses do not change')
      }
    }
    assert.ok(!f.calls.some(call => call[0] === 'referenceSession' && ['fresh-standard', 'historical-standard'].includes(call[1])),
      'native mode must not acquire a WSL binding simply because a link looks Linux')
  })

test('reopening a WSL blank for review preserves its mode before it is retained', async t => {
  const requests = []
  const original = function (input) { requests.push([this, input]); return Promise.resolve(input.sessionId); }
  const f = fixture(t, { sessionCreate: original })
  const sessions = f.services.sessions
  const item = { workspaceId: 'w1', path: f.summary.cwd, sessionIds: ['s1'] }
  const archivedSessionIds = []
  f.services.workspaces.list = { getSnapshot: () => ({ items: [item], archivedSessionIds }) }
  await flush()
  f.summary.retainedBy = { mainView: 1 }
  void f.emit()
  const request = Object.freeze({ workspaceId: 'w1', sessionId: 's1' })
  assert.equal(await sessions.create(request), 's1')
  assert.equal(requests[0][0], sessions)
  assert.equal(requests[0][1].agentPreset, 'wsl-standard')
  const passesThrough = async input => {
    await sessions.create(input)
    assert.equal(requests.at(-1)[1], input)
  }
  await passesThrough({ ...request, agentPreset: 'standard' })
  await passesThrough({ ...request, workspaceId: 'w2' })
  await passesThrough({ workspaceId: 'w1' })
  archivedSessionIds.push('s1')
  await passesThrough(request)
  archivedSessionIds.pop()
  f.summary.blank = false
  await passesThrough(request)
  f.summary.blank = true
  item.path = f.summary.cwd = 'D:/native'
  await passesThrough(request)
  f.dispose()
  assert.equal(sessions.create, original)
  f.reapply()
  const other = sessions.create = () => Promise.resolve('other')
  f.dispose()
  assert.equal(sessions.create, other)
})

test('an explicit plain choice inside review chat is respected', async t => {
  const f = fixture(t)
  await flush()
  f.summary.retainedBy = { forgeReview: 1 }
  void f.emit()
  f.setPreset('standard')
  void f.emit()
  void f.emit()
  await flush()
  assert.deepEqual(selected(f), ['wsl-standard'])
  f.dispose()
})
