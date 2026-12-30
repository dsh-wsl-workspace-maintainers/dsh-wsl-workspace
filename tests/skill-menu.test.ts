import test from 'node:test'
import assert from 'node:assert/strict'
import { skillMenu } from '../src/client/skill-menu.ts'

const item = (name: string, description = name, modelInvocable = true) =>
  ({ name, description, modelInvocable, path: '/repo/' + name + '.md' })
const query = (query = '', signal = new AbortController().signal) => ({ query, signal })
const a = { sessionId: 'a' }
const b = { sessionId: 'b' }
function fixture() {
  const native = {
    candidates: async () => [{ name: 'native', description: 'native' }],
    lexicon: () => ['native'],
    openReference: () => true,
  }
  const source = { name: 'skill', trigger: '/', ...native } as {
    name: string; trigger: string
    candidates(session: typeof a, options: ReturnType<typeof query>): ReturnType<typeof native.candidates>
    lexicon(session: typeof a): string[]
    openReference(session: typeof a, options: { ref: string }): boolean
  }
  const sources = [source]
  const state = { preset: 'wsl-standard', subagent: false, open: true, refreshes: 0 }
  const bindings = new Map(['a', 'b'].map(id => [id, { session: {
    getSnapshot: () => ({ openState: state.open ? 'open' : 'closed' }),
  } }]))
  const opened: string[][] = []
  const calls: string[] = []
  const rows = new Map([['a', [item('alpha')]], ['b', [item('beta')]]])
  const api = {
    async list({ sessionId }: typeof a, signal: AbortSignal) {
      signal.throwIfAborted()
      calls.push(sessionId)
      return { ok: true, value: { skills: rows.get(sessionId)! } }
    },
  }
  const services: Record<string, unknown> = {
    'remote.skills': api,
    sidebarRight: { openResourceIn: (...args: string[]) => opened.push(args) },
    inputTriggers: { live: { sources }, sessionOf: () => ({ refreshLexicon() { state.refreshes++ } }) },
    sessions: {
      subagentAddress: () => state.subagent ? 'child' : undefined,
      binding: (id: string) => bindings.get(id),
      scope: (id: string) => bindings.get(id),
      using: (id: string, opts: { source: string }, read: Function) => {
        assert.equal(opts.source, 'skillCatalog')
        return read({ binding: bindings.get(id) })
      },
    },
  }
  const menu = skillMenu({
    get: key => services[key],
    userOnly: () => 'user-only',
    workspace: id => id === 'windows' ? undefined : { cwd: '/repo', preset: state.preset },
  })
  menu.sync()
  return { menu, state, api, calls, bindings, rows, native, source, sources, opened, services }
}

test('slash queries refresh edits, additions, removals, user-only labels and reference targets per session', async () => {
  const { source, rows, state, calls, opened } = fixture()
  assert.deepEqual(source.lexicon(a), ['native'])
  assert.deepEqual(calls, [])
  await source.candidates(a, query())
  await source.candidates(b, query())
  rows.set('a', [item('alpha', 'latest'), item('beta-two', 'fresh', false)])
  assert.deepEqual(await source.candidates(a, query('BETA')), [{ name: 'beta-two', description: 'user-only · fresh' }])
  assert.deepEqual(source.lexicon(a), ['alpha', 'beta-two'])
  assert.deepEqual(source.lexicon(b), ['beta'])
  assert.equal(source.openReference(a, { ref: '/beta-two' }), true)
  assert.deepEqual(opened, [['a', 'dsh-resource://file/session/a//repo/beta-two.md']])
  assert.equal(source.openReference(b, { ref: '/beta-two' }), false)
  assert.equal((await source.candidates(a, query('alpha')))[0]?.description, 'latest')
  assert.equal(state.refreshes, 3)
  rows.set('a', [])
  assert.deepEqual(await source.candidates(a, query()), [])
  assert.deepEqual(source.lexicon(a), [])
  assert.equal(source.openReference(a, { ref: '/alpha' }), false)
  assert.deepEqual(calls, ['a', 'b', 'a', 'a', 'a'])
})

test('native input, unretained, closed and child sessions never trigger a WSL listing', async () => {
  const { source, native, services, state, calls } = fixture()
  assert.deepEqual(await source.candidates({ sessionId: 'windows' }, query()), await native.candidates())
  assert.deepEqual(await source.candidates({ sessionId: 'missing' }, query()), [])
  state.open = false
  assert.deepEqual(await source.candidates(a, query()), [])
  state.open = true
  state.subagent = true
  assert.deepEqual(await source.candidates(a, query()), [])
  state.subagent = false
  assert.deepEqual(await source.candidates(a, query('', AbortSignal.abort())), [])
  services['remote.skills'] = undefined
  assert.deepEqual(await source.candidates(a, query()), await native.candidates())
  assert.deepEqual(calls, [])
})

test('late results cannot overwrite a new query or cross a preset, binding, cancellation or disposal boundary', async () => {
  for (const action of ['retype', 'preset', 'binding', 'abort', 'dispose']) {
    const { source, menu, bindings, state, api } = fixture()
    const pending = Promise.withResolvers<void>()
    const list = api.list
    let received: AbortSignal | undefined
    api.list = async (_, signal) => {
      received = signal
      await pending.promise
      return { ok: true, value: { skills: [item('obsolete')] } }
    }
    const stop = new AbortController()
    const old = source.candidates(a, query('', stop.signal))
    if (action === 'retype') {
      api.list = list
      await source.candidates(a, query())
    } else if (action === 'preset') state.preset = 'wsl-code'
    else if (action === 'binding') bindings.set('a', { session: { ...bindings.get('a')!.session } })
    else if (action === 'abort') stop.abort()
    else menu.dispose()
    assert.equal(received?.aborted, ['abort', 'dispose'].includes(action))
    pending.resolve()
    assert.deepEqual(await old, [])
    assert.deepEqual(source.lexicon(a), action === 'retype' ? ['alpha'] : ['native'])
  }
})

test('source reload and disposal restore the original methods without clobbering later hooks', async () => {
  const { menu, native, source, sources, calls, api } = fixture()
  sources.length = 0
  menu.sync()
  assert.equal(source.candidates, native.candidates)
  assert.equal(source.lexicon, native.lexicon)
  assert.equal(source.openReference, native.openReference)
  sources.push(source)
  menu.sync()
  menu.sync()
  await source.candidates(a, query())
  assert.deepEqual(calls, ['a'])
  api.list = async () => ({ ok: false, value: { skills: [] } })
  await assert.rejects(source.candidates(a, query()), /catalog unavailable/)
  const external = () => ['external']
  source.lexicon = external
  menu.dispose()
  assert.equal(source.lexicon, external)
  assert.equal(source.candidates, native.candidates)
})
