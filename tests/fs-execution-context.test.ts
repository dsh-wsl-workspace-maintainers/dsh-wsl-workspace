import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import type { ToolDispatchExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { WslFileSystem } from '../src/fs.ts'
import { launchTargetOf } from '../src/host/wsl-subprocess.ts'
import { observeReferenceDistro, referenceBinding, waitForReferenceBinding } from '../src/shared/reference-world.ts'
import { scratch } from './support/scratch.ts'
import { workspaceStore } from './support/workspace-store.ts'

const sessionCwd = (distro: string) => '\\\\wsl.localhost\\' + distro + '\\home\\user\\project'
const session = (id: string, cwd = 'D:/projects/demo') => ({ id, header: { cwd } })
const bound = (distro: string) => ({ status: 'bound', distro })
const ubuntu = () => new WslFileSystem(new Context(), {
  cwd: sessionCwd('Ubuntu'), distro: 'Ubuntu', diffBasisMaxBytes: 1024 * 1024,
})

function registry() {
  const ctx = new Context()
  ctx.provide('agentPresets', { serviceFor: (agent: { ctx?: Context }, name: string) =>
    (agent.ctx ?? ctx).get(name as never) } as never)
  return ctx
}

async function mount(t: TestContext, config: { distro?: string, watchPollMs?: number } = {}, ctx = registry()) {
  const fiber = ctx.plugin(WslFileSystem, config)
  t.after(() => fiber.dispose())
  await fiber
  return ctx
}

// Only the session header and optional id matter to this middleware. Keep the
// private translation seam inside the real tools/execute waterfall.
function translate(fs: unknown, path: string) {
  return (fs as { translate(path: string): { input: string } }).translate(path)
}

function dispatch(ctx: Context, source: { header: { cwd: string } }, path: string, inputOnly = false) {
  return ctx.waterfall('tools/execute', { agent: { session: source } } as unknown as ToolDispatchExecution, async () => {
    const target = translate(ctx.fs, path)
    return (inputOnly ? target.input : target) as unknown as ToolExecutionResult
  })
}

const created = (root: Context, agent: object) => root.serial('agent/created', { agent, source: 'create' } as never)

test('cwd-blind file tools inherit the calling session distribution', async t => {
  const ctx = await mount(t, { distro: 'DefaultDistro' })
  const call = (distro: string) => dispatch(ctx, { header: { cwd: sessionCwd(distro) } }, '/tmp/file', true)
  assert.deepEqual(await Promise.all([call('Ubuntu'), call('Debian')]), [
    '\\\\wsl.localhost\\Ubuntu\\tmp\\file',
    '\\\\wsl.localhost\\Debian\\tmp\\file',
  ])
})

test('filesystem containment and reference bindings agree on distro case without folding Linux names', () => {
  const fs = new WslFileSystem(new Context(), { cwd: sessionCwd('Debian'), diffBasisMaxBytes: 1024 })
  const target = (targetKey: string) => ({ targetKey } as never)
  const root = target('//wsl$/Debian/Repo')
  assert.equal(fs.contains(root, target('//wsl.localhost/debian/Repo/docs')), true)
  assert.equal(fs.contains(root, target('//wsl.localhost/debian/repo/docs')), false)
  assert.equal(fs.contains(root, target('//wsl.localhost/Alpine/Repo/docs')), false)
  assert.equal(fs.contains(target('D:/Repo'), target('d:/repo/docs')), true)
  assert.equal(fs.contains(target('D:/Repo'), target('//wsl$/Debian/mnt/d/Repo/docs')), false)
  const id = 'case-alias'
  for (const distro of ['Debian', 'debian']) observeReferenceDistro(distro, id)
  assert.deepEqual(referenceBinding(id), bound('Debian'))
  for (const distro of ['Alpine', 'Debian']) observeReferenceDistro(distro, id)
  assert.deepEqual(referenceBinding(id), { status: 'ambiguous' })
})

test('agentless file calls retain the configured distribution fallback', async t => {
  const ctx = await mount(t, { distro: 'ConfiguredDistro' })
  assert.equal(translate(ctx.fs, '/tmp/file').input, '\\\\wsl.localhost\\ConfiguredDistro\\tmp\\file')
})

test('reference binding records actual per-source filesystem selection, never another session', async t => {
  const record = (ctx: Context, id: string) => dispatch(ctx, session(id), '/root/same.md')
  const ubuntuWorld = await mount(t, { distro: 'Ubuntu-20.04' })
  await record(ubuntuWorld, 'ref-ubuntu')
  assert.deepEqual(referenceBinding('ref-ubuntu'), bound('Ubuntu-20.04'))
  const debian = await mount(t, { distro: 'Debian' })
  await record(debian, 'ref-debian')
  assert.deepEqual(referenceBinding('ref-debian'), bound('Debian'))
  assert.deepEqual(referenceBinding('ref-unknown'), { status: 'unknown' })
  // Contradictory observations must not silently remap older links.
  await record(debian, 'ref-ubuntu')
  assert.deepEqual(referenceBinding('ref-ubuntu'), { status: 'ambiguous' })
})

test('default-distro selection is observed at execution time, not recomputed by reference lookup', async t => {
  const cp = (await import('node:child_process')).default
  const { syncBuiltinESMExports } = await import('node:module')
  const original = cp.execFileSync
  const guid = '{ce0fc2a6-29d7-467c-996a-eab37c96b876}'
  let calls = 0
  cp.execFileSync = ((file: string, args: string[]) => {
    assert.equal(file, 'reg.exe'); calls++
    return Buffer.from(args.includes('DefaultDistribution')
      ? `DefaultDistribution REG_SZ ${guid}` : 'DistributionName REG_SZ DefaultAtExecution')
  }) as typeof cp.execFileSync
  syncBuiltinESMExports()
  try {
    const ctx = await mount(t)
    await created(ctx, { session: session('ref-default') })
    assert.deepEqual(referenceBinding('ref-default'), bound('DefaultAtExecution'), 'ready before the first tool call')
    await dispatch(ctx, session('ref-default'), '/home/same.md')
    assert.equal(calls, 2)
    cp.execFileSync = (() => { throw new Error('a click must not reselect the default') }) as typeof cp.execFileSync
    syncBuiltinESMExports()
    assert.deepEqual(referenceBinding('ref-default'), bound('DefaultAtExecution'))
    assert.deepEqual(referenceBinding('ref-missing'), { status: 'unknown' })
  } finally { cp.execFileSync = original; syncBuiltinESMExports() }
})

test('a registered drive selects the same file and subprocess target without a default', async t => {
  workspaceStore(t, { 'r:\\project': { distro: 'Registered' } })
  const cwd = 'R:/Project'
  const ctx = await mount(t)
  await created(ctx, { session: session('drive-session', cwd) })
  assert.deepEqual(referenceBinding('drive-session'), bound('Registered'))
  assert.deepEqual(launchTargetOf(cwd, undefined), { distro: 'Registered', linuxCwd: '/mnt/r/Project' })
  assert.equal(launchTargetOf(cwd, 'Configured').distro, 'Configured')
})

test('a newly composed WSL agent publishes its provider coordinate before any tool call', async t => {
  const { createScope, scopeTarget } = await import('@deepseek-ai/dsh-scope')
  const root = registry()
  function scopedWorld(id: string, distro: string) {
    const key = {}
    const scope = createScope(root, key)
    t.after(() => scope.dispose())
    const ctx = scope.ctx.isolate('fs')
    return { id, key, ctx, distro }
  }
  const worlds = [scopedWorld('fresh-before-tools', 'Ubuntu-20.04'), scopedWorld('fresh-other', 'Debian')]
  for (const { ctx, distro } of worlds) await ctx.plugin(WslFileSystem, { distro })
  for (const { id, key, ctx, distro } of worlds) {
    const agent = { ctx, session: session(id) }
    await root.serial(scopeTarget(agent, key) as never, 'agent/created', { agent, source: 'create' } as never)
    assert.deepEqual(referenceBinding(id), bound(distro))
  }
})

test('a first binding request resumes on world creation and cancels without polling', async t => {
  const abort = new AbortController()
  let settled = false
  const pending = waitForReferenceBinding('first-click-await-world', abort.signal).then(value => { settled = true; return value })
  await setImmediate()
  assert.equal(settled, false)
  const ctx = await mount(t, { distro: 'Ubuntu-20.04' })
  await created(ctx, { session: session('first-click-await-world') })
  assert.deepEqual(await pending, bound('Ubuntu-20.04'))
  const cancelled = new AbortController()
  const missing = waitForReferenceBinding('cancelled-first-click', cancelled.signal)
  cancelled.abort()
  assert.deepEqual(await missing, { status: 'unknown' })
  assert.deepEqual(referenceBinding('never-existed'), { status: 'unknown' })
})

test('standing WSL worlds do not initialize another composition or a native Windows agent', async t => {
  const root = registry()
  const [a] = await Promise.all([
    mount(t, { distro: 'Ubuntu-20.04' }, root.isolate('fs')),
    mount(t, { distro: 'Debian' }, root.isolate('fs')),
  ])
  // Broadcast to both compositions. Only the provider selected by serviceFor may answer.
  await created(root, { ctx: a, session: session('standing-selected') })
  assert.deepEqual(referenceBinding('standing-selected'), bound('Ubuntu-20.04'))
  await created(root, { ctx: root, session: session('standing-native') })
  assert.deepEqual(referenceBinding('standing-native'), { status: 'unknown' })
})

test('manually selecting WSL on a fresh Windows agent initializes before its first tool call', async t => {
  const root = registry()
  const agent = { ctx: root, session: session('fresh-manual-selection') }
  root.provide('agents', { get: (id: string) => id === agent.session.id ? agent : undefined } as never)
  const world = await mount(t, { distro: 'Ubuntu-20.04' }, root.isolate('fs'))
  await created(root, agent)
  assert.deepEqual(referenceBinding(agent.session.id), { status: 'unknown' }, 'initial native Windows composition')
  agent.ctx = world
  root.emit('agent-preset/selected', agent.session.id as never, 'wsl-standard')
  assert.deepEqual(referenceBinding(agent.session.id), bound('Ubuntu-20.04'), 'post-mount selection needs no tool prewarm')
})

test('[invariant] the file change feed observes by default and only refuses when explicitly disabled', async t => {
  const file = join(scratch(t, 'wsl-watch-inv-'), 'doc.md')
  const target = { targetKey: file, displayPath: file } as never
  writeFileSync(file, 'one')
  const distro = 'DefaultFeedDistro'
  const watch = (ctx: Context) => (ctx.fs as WslFileSystem).watch(target, () => {}, new AbortController().signal)
  const close = await watch(await mount(t, { distro }))
  assert.equal(typeof close, 'function', 'default watch must resolve to a close function, not refuse observation')
  await close()
  await close()
  const off = await mount(t, { distro, watchPollMs: 0 })
  await assert.rejects(watch(off), 'watchPollMs: 0 is the explicit opt-out and must refuse')
})

test('[invariant] file translation refuses unspellable Linux names while Windows drive paths keep their separators', () => {
  const fs = ubuntu()
  for (const bad of [
    '/home/user/back\\slash.txt',
    '/mnt/d/back\\slash.txt',
    'sub\\relative.txt',
    '\\\\wsl.localhost\\Ubuntu\\home\\user\\a?b.txt',
    '/home/user/a*b.txt',
    '/home/user/a"b.txt',
    '/home/user/dir /file.txt',
    '/home/user/file.txt ',
  ]) {
    assert.throws(() => translate(fs, bad), /bash|different file/, `expected a named refusal for ${JSON.stringify(bad)}`)
  }

  // Windows drive paths are Win32 inputs, not Linux names: backslashes in them remain separators.
  assert.equal(translate(fs, 'D:\\work\\sub\\file.txt').input, 'D:\\work\\sub\\file.txt')
  // A spellable `/mnt` path still dual-accesses the Windows drive, and interior spaces stay legal.
  assert.equal(translate(fs, '/mnt/d/work/my file.txt').input.toLowerCase(), 'd:\\work\\my file.txt')
})

test('WslFileSystem.processPathFromHostPath maps host attachment paths into the WSL world, never by identity', () => {
  const fs = ubuntu()
  assert.equal(fs.processPathFromHostPath('C:\\Temp\\dsh-attachments\\a1\\copy.png'), '/mnt/c/Temp/dsh-attachments/a1/copy.png')
  assert.equal(fs.processPathFromHostPath('D:/work/图片.png'), '/mnt/d/work/图片.png')
  assert.equal(fs.processPathFromHostPath('\\\\wsl.localhost\\Ubuntu\\home\\ruler\\x.png'), '/home/ruler/x.png')
  assert.equal(fs.processPathFromHostPath('\\\\wsl$\\Ubuntu\\home\\ruler\\x.png'), '/home/ruler/x.png')
  assert.equal(fs.processPathFromHostPath('\\\\server\\share\\x.png'), undefined)
  assert.equal(fs.processPathFromHostPath('relative/x.png'), undefined)
})

test('[invariant] host attachment mapping round-trips back to the same file through the world resolver', () => {
  const fs = ubuntu()
  for (const hostPath of ['C:\\Temp\\attachments\\a.png', 'D:/photos/2026/cat.png']) {
    const linux = fs.processPathFromHostPath(hostPath)
    assert.ok(linux !== undefined && linux.startsWith('/mnt/'))
    // Feeding the world path back through the file provider must reach the same Windows file
    // (compare in one separator spelling; drive letter case is normalised by Windows).
    const normalize = (value: string) => value.replace(/\//g, '\\').toLowerCase()
    assert.equal(normalize(translate(fs, linux).input), normalize(hostPath))
  }
})
