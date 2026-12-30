import assert from 'node:assert/strict'
import test from 'node:test'
import { panelWake } from '../src/client/panel-wake.ts'
import { isWslUnc } from '../src/shared/paths.ts'

class Events extends EventTarget {
  readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>()
  override addEventListener(key: string, listener: EventListenerOrEventListenerObject) {
    if (!this.listeners.has(key)) this.listeners.set(key, new Set())
    this.listeners.get(key)!.add(listener)
  }
  override removeEventListener(key: string, listener: EventListenerOrEventListenerObject) {
    this.listeners.get(key)?.delete(listener)
  }
  fire(type: string, isTrusted = true, target: EventTarget = this) {
    for (const listener of this.listeners.get(type) ?? []) {
      assert.equal(typeof listener, 'function')
      const event = { target, type, isTrusted } as Event
      if (typeof listener === 'function') listener.call(this, event)
    }
  }
}

const fixture = () => {
  const events = new Events()
  const calls: [string, unknown, object][] = []
  const api = {
    ctx: {},
    get follow() {
      const owner = this.ctx
      return (id: string, signal: AbortSignal) => {
        signal.throwIfAborted()
        calls.push(['follow', id, owner])
        return Object.assign((async function* () { yield id })(), {
          dispose: () => calls.push(['close', id, owner]),
        })
      }
    },
    get revisit() {
      const owner = this.ctx
      return async (id: string, _signal?: AbortSignal) => { calls.push(['revisit', id, owner]); return id }
    },
    get checkResources() {
      const owner = this.ctx
      return async (input: unknown) => { calls.push(['check', input, owner]); return input }
    },
    refresh(id: string) { calls.push(['refresh', id, this.ctx]) },
    requestWorktree(id: string) { calls.push(['create', id, this.ctx]) },
  }
  const options = { events, session: (id: string) => ['ubuntu', 'debian'].includes(id), path: isWslUnc }
  const original = Object.getOwnPropertyDescriptor(api, 'follow')
  const stopForge = panelWake(api, 'forge', options)
  const stopWorkspace = panelWake(api, 'workspace', options)
  const dispose = () => { stopForge(); stopWorkspace() }
  return { events, api, options, original, calls, dispose }
}

test('focus suspends WSL reads only, forwarding native returns and the original Cordis caller on input', async () => {
  const { events, calls, api, dispose } = fixture()
  const request = { resources: [{ kind: 'dir', path: '\\\\wsl.localhost\\Ubuntu\\project' }] }
  const legacy = { resources: [{ kind: 'dir', path: '//wsl$/Debian/project' }] }
  const local = { resources: [{ kind: 'dir', path: 'D:\\project' }] }
  const other = Object.create(api) as typeof api
  other.ctx = {}
  events.fire('focus', true, new EventTarget())
  assert.equal(await api.revisit('ubuntu'), 'ubuntu')
  calls.length = 0
  events.fire('focus')
  const pending = api.revisit('ubuntu')
  const check = api.checkResources(request)
  const debian = api.checkResources(legacy)
  const distinct = other.revisit('ubuntu')
  for (let i = 0; i < 20; ++i) {
    events.fire('focus')
    assert.equal(api.revisit('ubuntu'), pending)
    assert.equal(api.checkResources(structuredClone(request)), check)
  }
  events.fire('click', false)
  api.refresh('ubuntu')
  api.requestWorktree('ubuntu')
  assert.equal(await api.revisit('windows'), 'windows')
  assert.equal(await api.checkResources(local), local)
  const win = api.follow('windows', new AbortController().signal)
  assert.equal((await win.next()).value, 'windows')
  assert.deepEqual(calls.map(c => c[0]), ['refresh', 'create', 'revisit', 'check', 'follow'])
  events.fire('pointerdown')
  assert.equal(await pending, 'ubuntu')
  assert.equal(await distinct, 'ubuntu')
  assert.equal(await check, request)
  assert.equal(await debian, legacy)
  assert.equal(calls.length, 9)
  const owners = calls.filter(([key, id]) => key === 'revisit' && id === 'ubuntu').map(([, , owner]) => owner)
  assert.equal(owners.length, 2)
  assert.ok(owners.includes(api.ctx))
  assert.ok(owners.includes(other.ctx))
  assert.notEqual(api.ctx, other.ctx)
  dispose()
})

test('an automatic reconnect waits for real input and relays its native stream and disposal', async () => {
  const { api, calls, events, dispose } = fixture()
  events.fire('visibilitychange', true, new EventTarget())
  const stream = api.follow('debian', new AbortController().signal)
  const first = stream.next()
  await Promise.resolve()
  assert.equal(calls.length, 0)
  events.fire('keydown')
  assert.deepEqual(await first, { done: false, value: 'debian' })
  stream.dispose()
  assert.deepEqual(calls.map(c => c[0]), ['follow', 'close'])
  dispose()
})

for (const mode of ['close', 'abort', 'unload']) {
  test('a deferred Forge stream never starts after ' + mode, async () => {
    const { api, calls, events, original, dispose } = fixture()
    const request = new AbortController()
    events.fire('visibilitychange')
    const stream = api.follow('ubuntu', request.signal)
    const next = stream.next()
    if (mode === 'unload') dispose()
    else if (mode === 'close') stream.dispose()
    else request.abort()
    events.fire('keydown')
    assert.equal((await next).done, true)
    assert.equal(calls.length, 0)
    if (mode !== 'unload') dispose()
    assert.deepEqual(Object.getOwnPropertyDescriptor(api, 'follow'), original)
    for (const listeners of events.listeners.values()) assert.equal(listeners.size, 0)
  })
}

test('unload or cancellation releases pending queries, leaving later providers and older API shapes alone', async () => {
  const { api, events, options, calls, dispose } = fixture()
  events.fire('focus')
  const controller = new AbortController()
  const pending = api.revisit('debian', controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  const old = api.revisit
  const passive = old('ubuntu')
  const replacement = () => async () => 'replacement'
  Object.defineProperty(api, 'revisit', { get: replacement })
  dispose()
  await assert.rejects(passive, { name: 'AbortError' })
  assert.equal(calls.length, 0)
  assert.equal(await api.revisit('ubuntu'), 'replacement')
  assert.equal(await old('ubuntu'), 'ubuntu')
  const fixed = Object.freeze({ follow: () => true, get revisit() { return false } })
  panelWake(fixed, 'forge', options)()
  assert.ok(fixed.follow())
  assert.equal(fixed.revisit, false)
})
test('Cordis shadow contexts for the same fiber share passive reads only while pending', async () => {
  const { api, events, calls, dispose } = fixture()
  const fiber = {}
  const shadow = () => Object.assign(Object.create(api) as typeof api, { ctx: { fiber } })
  events.fire('focus')
  const one = shadow().revisit('ubuntu')
  assert.equal(one, shadow().revisit('ubuntu'))
  const other = shadow().revisit('debian')
  assert.notEqual(other, one)
  events.fire('keydown')
  assert.deepEqual(await Promise.all([one, other]), ['ubuntu', 'debian'])
  assert.equal(calls.length, 2)
  events.fire('focus')
  const next = shadow().revisit('ubuntu')
  assert.notEqual(next, one)
  events.fire('pointerdown')
  await next
  assert.equal(calls.length, 3)
  dispose()
})
