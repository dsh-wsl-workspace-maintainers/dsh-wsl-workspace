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

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { previewFiles } from '../src/host/wsl-preview.ts'
import { routeSkillWatches } from '../src/host/wsl-skill-watches.ts'
import { legacyListing, worktreeCommand } from '../src/host/wsl-worktree-context.ts'
import { setWorkspaceUsername } from '../src/shared/wsl-credentials.ts'

test('concurrent worktree operations keep the distro, policy, cwd and Git operands together', async t => {
  const previous = process.env.DSH_WSL_LANDLOCK
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_WSL_LANDLOCK
    else process.env.DSH_WSL_LANDLOCK = previous
  })
  const roots = ['\\\\wsl$\\DemoA\\project', '\\\\wsl.localhost\\DemoB\\project']
  const policy = (workspaceRoot: string) => ({ mode: 'workspace-write', workspaceRoot })
  delete process.env.DSH_WSL_LANDLOCK
  if (process.platform === 'win32') {
    const argv = worktreeCommand(roots[0]!, ['git'], {}, policy(roots[0]!))
    assert.match(argv[argv.indexOf('--ro') - 1]!, /\/vendor\/landlock\/linux-(?:arm64|x64)$/)
  } else assert.throws(() => worktreeCommand(roots[0]!, ['git'], {}, policy(roots[0]!)), /LANDLOCK/)
  process.env.DSH_WSL_LANDLOCK = '/opt/landlock-run'
  const commands = await Promise.all(roots.map(async root => worktreeCommand(root,
    ['git', '--work-tree', root, 'worktree', 'add', '--', root + '\\checkout'],
    { GIT_DIR: undefined, GIT_CONFIG_COUNT: '0' }, policy(root))))
  for (const [i, command] of commands.entries()) {
    assert.equal(command[1], i === 0 ? 'DemoA' : 'DemoB')
    assert.equal(command[command.indexOf('--cd') + 1], '/project')
    assert.deepEqual(command.slice(command.indexOf('--exec') + 1), [
      '/usr/bin/env', '-u', 'GIT_DIR', 'GIT_CONFIG_COUNT=0', '/opt/landlock-run',
      '--ro', '/', '--rw', '/dev/null', '--rw', '/project', '--', '/usr/bin/git',
      '--work-tree', '/project', 'worktree', 'add', '--', '/project/checkout',
    ])
  }
  assert.throws(() => worktreeCommand(roots[0]!, ['git', roots[1]!], {}), /different WSL/)
  assert.throws(() => worktreeCommand(roots[0]!, ['git'], {}, policy(roots[1]!)), /different WSL/)
  const grant = (extras: string[]) => worktreeCommand(roots[0]!, ['git'], {}, {
    ...policy(roots[0]!), additionalWritableRoots: extras,
  })
  const extra = '\\\\wsl.localhost\\DemoA\\extra'
  const added = grant([extra, extra, roots[0]!])
  assert.deepEqual(added.slice(added.indexOf('--ro')), ['--ro', '/', '--rw', '/dev/null',
    '--rw', '/project', '--rw', '/extra', '--', '/usr/bin/git'])
  assert.throws(() => grant([extra + '\\..\\escape']), /canonical/)
  assert.throws(() => grant([roots[1]!]), /different WSL/)
  assert.throws(() => grant(['D:\\unrelated']), /WSL writable root/)
  const readonly = worktreeCommand(roots[0]!, ['git'], {}, { ...policy(roots[0]!), mode: 'read-only', additionalWritableRoots: [extra] })
  assert.deepEqual(readonly.slice(readonly.indexOf('--ro')), ['--ro', '/', '--rw', '/dev/null', '--', '/usr/bin/git'])
})

test('worktree children inherit the registered Linux user and reject conflicting user paths', () => {
  const previousHome = process.env.DSH_HOME
  const previousUser = process.env.DSH_WSL_USER
  const home = mkdtempSync(join(tmpdir(), 'dsh-worktree-user-'))
  const workspace = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\My Project\\repo'
  const child = workspace + '\\.agents\\worktrees\\topic'
  const legacyChild = '\\\\wsl$\\Ubuntu\\home\\alice\\My Project\\repo\\.agents\\worktrees\\legacy'
  const otherUser = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\other'
  try {
    process.env.DSH_HOME = home
    delete process.env.DSH_WSL_USER
    setWorkspaceUsername(workspace, 'alice')
    setWorkspaceUsername(otherUser, 'bob')
    const command = worktreeCommand(child, ['git', '--work-tree', child, 'status'], {})
    assert.deepEqual(command.slice(0, command.indexOf('--exec')), [
      '-d', 'Ubuntu', '-u', 'alice', '--cd', '/home/alice/My Project/repo/.agents/worktrees/topic',
    ])
    assert.deepEqual(command.slice(command.indexOf('--exec') + 1), [
      '/usr/bin/env', '/usr/bin/git', '--work-tree', '/home/alice/My Project/repo/.agents/worktrees/topic', 'status',
    ])
    const legacy = worktreeCommand(child, ['git', '--work-tree', legacyChild, 'status'], {})
    assert.equal(legacy[legacy.indexOf('--cd') + 1], '/home/alice/My Project/repo/.agents/worktrees/topic')
    assert.equal(legacy.at(-2), '/home/alice/My Project/repo/.agents/worktrees/legacy')
    assert.throws(() => worktreeCommand(child, ['git', otherUser], {}), /different WSL distributions or users/)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (previousUser === undefined) delete process.env.DSH_WSL_USER
    else process.env.DSH_WSL_USER = previousUser
    rmSync(home, { recursive: true, force: true })
  }
})

test('Git 2.34 line-oriented worktree listings become the NUL records Forge expects', async () => {
  const listing = legacyListing()
  const chunks: Buffer[] = []
  listing.on('data', chunk => chunks.push(Buffer.from(chunk)))
  listing.write(Buffer.from('worktree /tmp/checkout\nHEAD 0123456789abcdef0123456789abcdef01234567\n', 'latin1'))
  listing.end(Buffer.from('branch refs/heads/feature\nlocked by test\n\n', 'latin1'))
  await new Promise<void>((resolve, reject) => {
    listing.once('end', resolve)
    listing.once('error', reject)
  })
  assert.equal(Buffer.concat(chunks).toString('latin1'),
    'worktree /tmp/checkout\0HEAD 0123456789abcdef0123456789abcdef01234567\0branch refs/heads/feature\0locked by test\0\0')
})

test('Git 2.34 listing rejects records whose path, HEAD or annotations are ambiguous', async () => {
  const listing = legacyListing()
  const error = new Promise<Error>(resolve => listing.once('error', resolve))
  listing.end(Buffer.from('worktree /tmp/checkout\nHEAD nope\ndetached\n\n', 'latin1'))
  assert.match((await error).message, /Ambiguous legacy worktree listing/)
})

test('#130 an edited preview keeps its 5s cadence across idle thresholds', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let version = 1
  const changed: number[] = []
  const close = await WslFileSystem.prototype.watch.call({
    watchPollMs: 5000, observePreview: async () => String(version),
  } as unknown as WslFileSystem, { targetKey: sessionCwd('ActivePreview') } as never,
  () => changed.push(Date.now()), new AbortController().signal)
  t.after(close)
  for (let second = 1; second <= 130; second++) {
    t.mock.timers.tick(1000)
    if (second === 61 || second === 121) version++
    await setImmediate()
  }
  assert.deepEqual(changed, [65000, 125000])
})

test('#130 suspended first watch and resubscription avoid all stat calls, then refresh once', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let running = false
  let reads = 0
  let changes = 0
  let version = 1
  const signal = new AbortController().signal
  const watch = () => WslFileSystem.prototype.watch.call({
    watchPollMs: 5000,
    stat: async () => { reads++; throw new Error('must not touch the share') },
    observePreview: async (distro: string) => {
      assert.equal(distro, 'PreviewLab')
      return running ? String(version) : undefined
    },
  } as unknown as WslFileSystem, { targetKey: sessionCwd('PreviewLab') } as never, () => { changes++ }, signal)
  const tick = async () => {
    t.mock.timers.tick(5000)
    await setImmediate()
  }
  await (await watch())()
  const close = await watch()
  for (let i = 0; i < 18; i++) await tick()
  assert.deepEqual([reads, changes], [0, 0])
  running = true
  await tick()
  await tick()
  await tick()
  assert.equal(changes, 1)
  running = false
  const previous = reads
  version++
  await tick()
  assert.equal(reads, previous)
  running = true
  await tick()
  await tick()
  await tick()
  assert.equal(changes, 2)
  await close()
  version++
  await tick()
  assert.equal(changes, 2)
  assert.equal(reads, 0)
})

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

test('#130 Desktop previews route only UNC watches and retain native filesystem method receivers', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const calls: string[] = []
  const native = {
    watch(target: { targetKey: string }) {
      assert.equal(this, native)
      calls.push('native:' + target.targetKey)
      return Promise.resolve(async () => {})
    },
    processPath(target: { targetKey: string }) {
      assert.equal(this, native)
      return target.targetKey
    },
  }
  let version: string | undefined
  const files = previewFiles(native as unknown as Context['fs'], async (distro, path) => {
    calls.push(distro + ':' + path)
    return version
  })
  const win = { targetKey: 'D:\\project\\native.txt' } as never
  const unc = { targetKey: '\\\\wsl$\\Desk\\tmp\\test.txt' } as never
  const scope = new AbortController()
  await (await files.watch(win, assert.fail, scope.signal))()
  assert.equal(files.processPath(unc), '\\\\wsl$\\Desk\\tmp\\test.txt')
  let changes = 0
  const close = await files.watch(unc, () => { changes++ }, scope.signal)
  const tick = async () => {
    t.mock.timers.tick(5000)
    await setImmediate()
  }
  await tick()
  assert.equal(changes, 0)
  version = 'active'
  await tick()
  await tick()
  assert.equal(changes, 1)
  scope.abort()
  await tick()
  await close()
  assert.deepEqual(calls, ['native:D:\\project\\native.txt', ...Array(4).fill('Desk:/tmp/test.txt')])
})

test('#130 only WSL project watchers are excluded, even for early preset lookup and router reload', async () => {
  const ctx = new Context()
  const watched: string[][] = []
  const roots = ['D:\\project', '\\\\wsl$\\Desk\\tmp\\test', '\\\\wsl.localhost\\Desk\\repo']
  const shared = { path: 'user' }
  const registry = {
    registerProvider(create: (control: object) => unknown) {
      create({})
      return () => {}
    },
  }
  ctx.provide('skills', registry)
  const preset = {
    name: 'skill-filesystem',
    inject: ['skills'],
    apply(scope: Context) {
      const provider = { watchManager: {
        async observeRoots(entries: { path: string }[]) { watched.push(entries.map(entry => entry.path)) },
      } }
      const skills = scope.get('skills') as unknown as typeof registry
      skills.registerProvider(() => provider)
      return provider.watchManager.observeRoots([shared, ...roots.map(path => ({ projectRoot: path, path }))])
    },
  }
  const initial = await ctx.plugin(preset)
  const all = ['user', ...roots]
  const local = all.slice(0, 2)
  assert.deepEqual(watched, [all])
  const first = await ctx.plugin(routeSkillWatches)
  await initial.await()
  const late = await ctx.plugin(preset)
  assert.deepEqual(watched, [all, local, local])
  await late.dispose()
  await first.dispose()
  await initial.await()
  assert.deepEqual(watched.at(-1), all)
  const second = await ctx.plugin(routeSkillWatches)
  await initial.await()
  assert.deepEqual(watched.at(-1), local)
  assert.equal(ctx.get('skills'), registry)
  await initial.dispose()
  await second.dispose()
})

test('relative files follow the selected worktree in concurrent tool dispatches', async () => {
  const ctx = registry()
  const base = sessionCwd('Ubuntu')
  ctx.provide('workingDirectory', { get: (session: { current: string }) => session.current } as never)
  await ctx.plugin(WslFileSystem, {})
  const fs = ctx.fs as unknown as { translate(path: string): { cwd: string } }
  const roots = [base, base + '\\.agents\\worktrees\\first', base + '\\.agents\\worktrees\\second']
  const result = await Promise.all(roots.map(current => ctx.waterfall('tools/execute',
    { agent: { session: { current, header: { cwd: base } } } } as unknown as ToolDispatchExecution,
    async () => {
      await Promise.resolve()
      return fs.translate('notes.txt').cwd as unknown as ToolExecutionResult
    })))
  assert.deepEqual(result, roots)
})
