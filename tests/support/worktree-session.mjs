// One isolated, real profile per process. Reopen the same JSONL log after shutdown.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import yaml from 'js-yaml'
import { Context } from '@deepseek-ai/cordis'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { hostModule, repoRoot, releaseUnderTest } from './host-closure.mjs'

// CI links only direct pins into the root. Resolve session and the profile's
// transitive plugins in the same complete tree as the actual boot loader.
const hostScope = dirname(dirname(dirname(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh/profile-boot')))))
const { namespace: { SESSION_FORMAT_VERSION } } = await hostModule('@deepseek-ai/dsh-session')

const distro = process.env.DSH_TEST_WSL_DISTRO
if (process.platform !== 'win32') throw new Error('This integration check requires Windows')
const phase = process.argv[2]
const reviewRef = process.env.DSH_TEST_WORKTREE_FROM
const reviewFile = process.env.DSH_TEST_WORKTREE_FILE
const reviewUrl = process.env.DSH_TEST_WORKTREE_PR
// The Windows CI runner fetches a public ref anonymously. Its event payload
// supplies the oracle, so no GitHub CLI credential is needed by the WSL test.
const eventHead = process.env.DSH_TEST_WORKTREE_HEAD
if (reviewRef) {
  assert.match(reviewRef, /^refs\/remotes\/origin\/[A-Za-z0-9_][A-Za-z0-9_./-]*$/)
  assert.match(reviewUrl ?? '', /^https:\/\/github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\/pull\/[1-9]\d*$/)
  assert.match(reviewFile ?? '', /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/)
  if (eventHead) {
    assert.equal(process.env.GITHUB_ACTIONS, 'true')
    assert.match(eventHead, /^[0-9a-f]{40}$/)
    assert.equal(reviewUrl.split('/pull/')[0], 'https://github.com/' + process.env.GITHUB_REPOSITORY)
  }
  assert.ok(!reviewFile.split('/').some(part => ['.', '..', '.git'].includes(part)))
}
// The Windows runner can spell TEMP with a short (8.3) alias. Git and the
// native worktree service return canonical paths, including the long name.
const scratch = phase ? process.env.DSH_HOME : realpathSync.native(mkdtempSync(join(tmpdir(), 'test-worktrees-')))
function wsl(...args) {
  return execFileSync('wsl.exe', ['-d', distro, '--cd', '/tmp', '--exec', ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}
const linux = !distro ? undefined : phase ? process.env.DSH_FIXTURE_DIR
  : wsl('/usr/bin/mktemp', '-d', '/tmp/dsh-worktree test-XXXXXXXXXX')
if (distro && !/^\/tmp\/dsh-worktree test-[A-Za-z0-9]{10}$/.test(linux)) throw Error('Unexpected test directory')
const root = distro ? '\\\\wsl.localhost\\' + distro + linux.replaceAll('/', '\\') : join(scratch, 'Git fixture')
const profile = 'worktrees'
const dir = join(scratch, 'profiles', profile)
const plugin = 'dsh-wsl-workspace'
const bundle = '@deepseek-ai/dsh-experimental-forge-bundle'
const panelPath = join(root, '.agents', 'worktrees', 'panel-first')

function git(...args) {
  if (distro) return wsl('/usr/bin/git', '-C', linux, ...args)
  return execFileSync('git', args, {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function profilePatch(mode) {
  const config = [
    ['session-store'], ['session-persistence-jsonl', { root: join(scratch, 'sessions') }],
    ['session-data-persisted'], ['session-projection'], ['session-query-sqlite', { path: ':memory:', openAt: 'never' }],
    ['storage'], ['storage-json', { root: join(scratch, 'storage') }], ['storage-domain', { backend: 'json' }],
    ['workspace'], ['system-prompt'], ['tools'], ['tool-registry-native'], ['agent'], ['client-modules'],
    ['host-webserver', { host: '127.0.0.1', port: 0 }], ['subprocess-local'], ['fs-local'], ['working-directory'],
    ['sandbox-policy', { mode, workspaceRoot: root }], ['sandbox-local'],
  ]
  const insert = config.map(([id, config]) => ({ id, name: '@deepseek-ai/dsh-' + id, config }))
  return yaml.dump(phase === 'matrix'
    ? [{ insert }, { id: 'worktree', config: { directory: 'trees' } }]
    : [{ insert }])
}

async function run() {
  const bundles = phase === 'bare' ? [plugin] : phase === 'restart' ? [plugin, bundle] : [bundle, plugin]
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-worktrees', private: true, dependencies: { [bundle]: releaseUnderTest(), [plugin]: '*' },
    dsh: { profile: { bundles } },
  }))
  const mode = phase === 'denied' ? 'read-only' : distro ? 'workspace-write' : 'danger-full-access'
  writeFileSync(join(dir, 'cordis.patch.yml'), profilePatch(mode))
  const environment = createLaunchEnvironmentSnapshot([{ source: 'process', values: { DSH_HOME: scratch } }])
  const boot = await runProfile({ environment, profile, patchFiles: [], args: [] })
  const ctx = boot.ctx
  const signal = AbortSignal.timeout(300_000)
  const closers = []
  async function fixture(id, restore = false, cwd = root) {
    const header = { version: SESSION_FORMAT_VERSION, id, createdAt: Date.now(), isSeeded: false, cwd }
    const data = restore ? await ctx.sessionData.open(id, { mode: 'write', signal }) : await ctx.sessionData.create(header)
    closers.push(() => data.close())
    const session = ctx.sessions.prepare(data, { mode: restore ? 'restore' : 'create' })
    // Match the agent factory. Persist the restore marker before live event delivery starts.
    await data.flush()
    closers.push(ctx.sessions.enter(session))
    ctx.sessions.announce(session)
    const agent = { id, session, ctx, inject() {}, inbox: { nextStep: [], nextTurn: [] }, runMaintenance: work => work(signal) }
    closers.push(ctx.agents.enter(agent))
    // JSONL already observes session/event. Drain its writer without appending the suffix twice.
    closers.push(() => ctx.sessions.flush(session))
    return agent
  }
  async function archive(id, expected) {
    await ctx.workspaceRegistry.archiveSession(id)
    const pending = await ctx.worktrees.cleanupOf(id, null)
    assert.ok(pending, 'native archive cleanup was not scheduled')
    const result = await ctx.worktrees.cleanupOf(id, pending.revision)
    if (result.status === 'failed') {
      // The native service reports only a status. Keep arbitrary paths, Git
      // stderr and environment data out of the public Actions log.
      const entry = ctx.logger.buffer.findLast(({ args }) => String(args[0]).includes('cleanup of its worktree'))
      const error = entry?.args.at(-1)
      const message = String(error?.message ?? error)
      const hint = message.match(/worktree command failed \([-\w]+\)|not canonical|Ambiguous legacy worktree listing|permission denied|timed out|invalid argument|unable to access|not a git repository|no such file or directory|dubious ownership|broken pipe|instance is terminating|WSL\/[A-Za-z0-9_/]+/i)
      const code = value => /^[A-Z0-9_]{1,48}$/.test(String(value)) ? value : undefined
      console.error('Archive inspection failed', code(error?.code), code(error?.cause?.code), hint?.[0])
    }
    assert.equal(result.status, expected)
    assert.equal(existsSync(panelPath), expected === 'retained')
    assert.equal(git('rev-parse', '--verify', 'refs/heads/panel-first'), git('rev-parse', 'HEAD'))
  }
  async function remote(session) {
    const url = process.env.DSH_TEST_WORKTREE_PR
    if (!url) {
      assert.notEqual(phase, 'remote', 'Remote-only mode needs DSH_TEST_WORKTREE_PR')
      return
    }
    assert.match(url, /^https:\/\/github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\/pull\/[1-9]\d*$/)
    const panel = ctx.forgePanel
    const registry = ctx.forgeSession
    if (phase !== 'restart' && phase !== 'reopen-review') registry.track(session, url)
    const binding = () => registry.changeRequests(session).find(entry => entry.url === url)
    assert.ok(binding()?.ref, 'missing persisted change-request binding')
    const stop = registry.watch(session, () => {})
    try {
      const deadline = Date.now() + 55000
      while (!binding()?.update && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
      const update = binding()?.update
      if (!update?.snapshot) throw Error('Remote PR status unavailable: ' + (update?.failure?.code ?? 'timeout'))
      const { headSha } = update.snapshot
      assert.match(headSha, /^[0-9a-f]{40}$/)
      const commits = await panel.changeRequestCommits(session, url, signal)
      assert.ok(commits?.commits?.length && commits.headSha === headSha)
      const checks = await panel.changeRequestChecks(session, url, headSha, signal)
      assert.ok(checks.headSha === headSha && checks.url === url)
      const diff = await panel.changeRequestDiff(session, url, null, signal)
      assert.ok(diff.files.length > 0 && diff.headSha === headSha)
      console.log('Read-only native Forge binding, head, checks, commits and diff OK', commits.commits.length, diff.files.length)
      return headSha
    } finally { stop() }
  }
  let ok = false
  try {
    await ctx.loader.await()
    assert.deepEqual(ctx.profileContext.startedBundles, bundles)
    const rows = [...ctx.loader.entries()]
    assert.equal(rows.find(r => r.options.id === 'wsl-workspace')?.fiber?.state, 2, 'main plugin pending')
    const router = ctx.get('wslWorktreeRouting')
    if (phase === 'bare') {
      assert.equal(ctx.get('worktrees'), undefined)
      assert.equal(ctx.get('forgePanel'), undefined)
      assert.equal(router?.active(), false)
      assert.equal(ctx.fs.constructor.name, 'LocalFileSystem')
      console.log('No Forge, no replacement services')
      ok = true
      return
    }
    for (const id of ['tool-worktree', 'worktree', 'wsl-worktree-router', 'forge-panel', 'forge-session', 'workspace', 'session-query-sqlite']) {
      assert.equal(rows.find(r => r.options.id === id)?.fiber?.state, 2, id + ' failed to activate')
    }
    assert.equal(router?.active(), true)
    const worktree = rows.find(r => r.options.id === 'worktree')
    assert.equal(worktree.options.name, '@deepseek-ai/dsh-experimental-worktree')
    assert.notEqual(worktree.ctx.get('subprocess'), ctx.subprocess)
    const nativePanel = rows.find(r => r.options.id === 'forge-panel')
    assert.equal(nativePanel.options.name, '@deepseek-ai/dsh-experimental-client-ui-forge')
    assert.notEqual(nativePanel.ctx.get('fs'), ctx.fs)
    assert.ok(ctx.clientModules.clientPath(nativePanel.options.name), 'native Forge client must remain discoverable')
    assert.equal(ctx.fs.constructor.name, 'LocalFileSystem')
    if (phase === 'create') {
      const row = rows.find(r => r.options.id === 'wsl-worktree-router')
      const toggle = async disabled => {
        await row.update({ disabled })
        await ctx.loader.await()
        await Promise.all([worktree.fiber.await(), nativePanel.fiber.await()])
        assert.equal(worktree.fiber.state, 2)
        assert.equal(nativePanel.fiber.state, 2)
      }
      await toggle(true)
      assert.equal(ctx.get('wslWorktreeRouting'), undefined)
      for (const service of ['fs', 'sandbox', 'subprocess']) {
        assert.equal(worktree.ctx[Context.isolate][service], ctx[Context.isolate][service])
        assert.equal(nativePanel.ctx[Context.isolate][service], ctx[Context.isolate][service])
      }
      await toggle(false)
      assert.equal(ctx.get('wslWorktreeRouting')?.active(), true)
      assert.notEqual(worktree.ctx[Context.isolate].subprocess, ctx[Context.isolate].subprocess)
      assert.notEqual(nativePanel.ctx[Context.isolate].fs, ctx[Context.isolate].fs)
      console.log('Native worktree and Forge wiring restored after router unload and reload')
      if (distro) {
        const outside = wsl('/usr/bin/mktemp', '-d', '/tmp/dsh-external-XXXXXXXXXX')
        assert.match(outside, /^\/tmp\/dsh-external-[A-Za-z0-9]{10}$/)
        const link = linux + '/linked-root'
        try {
          wsl('/bin/ln', '-s', '--', outside, link)
          const grant = join(root, 'linked-root')
          await assert.rejects(worktree.ctx.get('fs').resolve(grant, { signal }), /not canonical/)
          const policy = { mode: 'workspace-write', workspaceRoot: root, additionalWritableRoots: [grant] }
          const { argv } = await worktree.ctx.get('sandbox').confine(['git', 'status'], policy, signal)
          const handle = worktree.ctx.get('subprocess').spawn({
            argv, cwd: root, signal, stdio: { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
          })
          await assert.rejects(handle.done, error => error.code === 2)
          assert.equal(wsl('/bin/ls', '-A', '--', outside), '')
          console.log('Symlink to unrelated root rejected before launching restricted Git')
        } finally {
          wsl('/bin/rm', '-f', '--', link)
          wsl('/bin/rmdir', '--', outside)
        }
      }
    }
    const panel = ctx.forgePanel
    const call = (agent, name, params) => ctx.tools.get(name).execute(params, { agent, signal })
    if ((distro && phase !== 'denied') || phase === 'matrix') {
      // Exercise the shipped providers against the native directory projection
      // and subprocess service, without a model or a change to the user's profile.
      for (const module of ['wsl-bash-tool', 'wsl-search']) {
        const { apply } = await import('../../lib/' + module + '.js')
        await ctx.plugin({ apply }, phase === 'matrix' ? { distro: 'Ubuntu' } : {})
      }
    }
    const checkShell = async (agent, directory, workdir) => {
      if (!distro) return
      const result = await call(agent, 'bash', { command: 'pwd -P', description: 'Check working directory', ...(workdir ? { workdir } : {}) })
      assert.equal(result.exitCode, 0)
      assert.equal(result.stdout.text.trim(), directory)
    }
    if (phase === 'matrix') {
      assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Use the disposable CI machine for the matrix')
      assert.equal(distro, undefined)
      const { parallelWorktrees } = await import('./worktree-parallel.mjs')
      await parallelWorktrees(ctx, fixture, call, signal, root, git)
      ok = true
      return
    } else if (phase === 'review' || phase === 'reopen-review') {
      const agent = await fixture('remote-review', phase === 'reopen-review')
      const { session } = agent
      const expected = eventHead ?? await remote(session)
      const local = git('rev-parse', 'HEAD')
      assert.notEqual(local, expected)
      assert.equal(git('ls-tree', '--name-only', 'HEAD', '--', reviewFile), '')
      const checkout = '.agents/worktrees/review'
      if (phase === 'review') {
        const before = () => [git('worktree', 'list', '--porcelain'), git('show-ref', '--heads'), git('rev-parse', reviewRef)]
        const initial = before()
        assert.equal(initial[2], local, 'start with a stale remote-tracking ref')
        await panel.requestWorktree(session, reviewRef, 'cancel-review', signal)
        await panel.cancelWorktree(session, signal)
        assert.deepEqual(before(), initial)
        assert.equal(ctx.workingDirectory.get(session), root)
        await panel.requestWorktree(session, reviewRef, 'review', signal)
        await ctx.waterfall('agent/pre-step', { agent, step: 1, signal }, async () => ({ kind: 'accept', messages: [] }))
      }
      assert.equal(ctx.workingDirectory.get(session), join(root, checkout))
      assert.equal(git('rev-parse', reviewRef), expected)
      assert.equal(git('-C', checkout, 'rev-parse', 'HEAD'), expected)
      assert.equal(git('-C', checkout, 'branch', '--show-current'), 'review')
      assert.equal(git('-C', checkout, 'hash-object', '--', reviewFile), git('rev-parse', expected + ':' + reviewFile))
      assert.equal(git('-C', checkout, 'status', '--porcelain'), '')
      assert.doesNotMatch(git('worktree', 'list', '--porcelain'), /prunable/)
      if (distro) {
        assert.equal(git('-C', checkout, 'rev-parse', '--show-toplevel'), linux + '/' + checkout)
        assert.ok(git('-C', checkout, 'rev-parse', '--absolute-git-dir').startsWith(linux + '/.git/worktrees/'))
        await checkShell(agent, linux + '/' + checkout)
      }
      console.log('Verified selected remote branch, local HEAD, checkout HEAD and unique file', phase, local, expected, reviewFile)
      ok = true
      return
    } else if (phase === 'remote') {
      const { session } = await fixture('remote-test')
      await remote(session)
      ok = true
      return
    } else if (phase === 'denied') {
      const agent = await fixture('denied')
      assert.equal(ctx.sandboxPolicy.resolve({ session: agent.session }).mode, 'read-only')
      await assert.rejects(call(agent, 'enter_worktree', { name: 'forbidden', from: 'HEAD' }),
        error => /EACCES|Permission denied|EPERM|Operation not permitted/i.test(error.cause?.message ?? error.message)
          && error.code !== 'FS_PERMISSION_DENIED')
      assert.equal(ctx.workingDirectory.get(agent.session), root)
      assert.equal(git('branch', '--list', 'forbidden'), '')
      assert.equal(existsSync(join(root, '.agents', 'worktrees', 'forbidden')), false)
      console.log('Read-only creation rejected without changes')
    } else if (phase === 'create') {
      const agent = await fixture('tool-test')
      const enter = params => call(agent, 'enter_worktree', params)
      const exit = () => call(agent, 'exit_worktree', {})
      await assert.rejects(enter({ name: 'existing', from: 'HEAD' }), { code: 'WORKTREE_ALREADY_EXISTS' })
      assert.equal(git('rev-parse', 'existing'), git('rev-parse', 'HEAD'))
      await checkShell(agent, linux)
      const created = await enter({ name: 'tool-first', from: 'HEAD' })
      assert.equal(created.created, true)
      assert.equal(created.path, join(root, '.agents', 'worktrees', 'tool-first'))
      assert.equal(ctx.workingDirectory.get(agent.session), created.path)
      await checkShell(agent, linux + '/.agents/worktrees/tool-first')
      if (distro) {
        // The ancestor is hidden. Hidden children must still stay out.
        const folder = "docs '$(false)"
        mkdirSync(join(created.path, folder))
        writeFileSync(join(created.path, folder, 'probe.txt'), 'only here\n')
        mkdirSync(join(created.path, '.hidden'))
        writeFileSync(join(created.path, '.hidden', 'probe.txt'), 'only here\n')
        await checkShell(agent, linux + '/.agents/worktrees/tool-first/' + folder, folder)
        const { matches } = await call(agent, 'grep', { pattern: 'only here', include: 'probe.txt' })
        assert.deepEqual(matches.map(m => m.path), [folder + '/probe.txt'])
        const glob = await call(agent, 'glob', { pattern: 'probe.txt', path: folder })
        assert.deepEqual(glob.paths, [folder + '/probe.txt'])
      }
      assert.equal(git('-C', '.agents/worktrees/tool-first', 'branch', '--show-current'), 'tool-first')
      await exit()
      assert.equal(ctx.workingDirectory.get(agent.session), root)
      await checkShell(agent, linux)
      assert.equal((await enter({ name: 'tool-first' })).created, false)
      await checkShell(agent, linux + '/.agents/worktrees/tool-first')
      await exit()
      console.log('Native tools, existing branch, checkout and exit OK')
      const other = await fixture('panel-test')
      const { session } = other
      assert.match(JSON.stringify(await panel.diffBases(session, null, 'existing', signal)), /existing/)
      await panel.requestWorktree(session, null, 'cancelled', signal)
      await panel.cancelWorktree(session, signal)
      assert.doesNotMatch(git('branch', '--list'), /cancelled/)
      await panel.requestWorktree(session, null, 'panel-first', signal)
      await ctx.waterfall('agent/pre-step', { agent: other, step: 1, signal }, async () => ({ kind: 'accept', messages: [] }))
      assert.equal(ctx.workingDirectory.get(session), panelPath)
      assert.equal(git('-C', '.agents/worktrees/panel-first', 'branch', '--show-current'), 'panel-first')
      writeFileSync(join(panelPath, 'example.txt'), 'panel change\n')
      writeFileSync(join(panelPath, 'added.txt'), 'new\n')
      const diff = await panel.localDiff(session, { kind: 'unstaged' }, signal)
      assert.match(JSON.stringify(diff), /example\.txt/)
      assert.match(JSON.stringify(diff), /added\.txt/)
      assert.equal(git('show', 'HEAD:example.txt'), 'base')
      await remote(session)
      console.log('Forge request, cancellation, pre-step and tracked/untracked diff OK')
    } else {
      assert.equal(phase, 'restart')
      const restored = await fixture('panel-test', true)
      const { session } = restored
      await checkShell(restored, linux + '/.agents/worktrees/panel-first')
      assert.equal(ctx.workingDirectory.get(session), panelPath)
      assert.match(JSON.stringify(await panel.localDiff(session, { kind: 'unstaged' }, signal)), /added\.txt/)
      await remote(session)
      await archive(session.id, 'retained')
      assert.equal(readFileSync(join(panelPath, 'example.txt'), 'utf8'), 'panel change\n')
      await ctx.workspaceRegistry.unarchiveSession(session.id)
      git('-C', '.agents/worktrees/panel-first', 'restore', 'example.txt')
      await archive(session.id, 'retained')
      assert.equal(readFileSync(join(panelPath, 'added.txt'), 'utf8'), 'new\n')
      await ctx.workspaceRegistry.unarchiveSession(session.id)
      unlinkSync(join(panelPath, 'added.txt'))
      await archive(session.id, 'removed')
      await ctx.workspaceRegistry.unarchiveSession(session.id)
      await panel.restoreWorktree(session, signal)
      assert.equal(git('-C', '.agents/worktrees/panel-first', 'branch', '--show-current'), 'panel-first')
      console.log('JSONL restart, dirty retention, clean archive, branch retention and restore OK')
    }
    const listing = git('worktree', 'list', '--porcelain')
    assert.doesNotMatch(listing, /prunable/)
    if (distro && phase !== 'denied') {
      assert.doesNotMatch(listing, /wsl\.localhost|wsl\$/i)
      assert.equal(git('-C', '.agents/worktrees/panel-first', 'rev-parse', '--show-toplevel'), linux + '/.agents/worktrees/panel-first')
      assert.equal(git('-C', '.agents/worktrees/panel-first', 'rev-parse', '--absolute-git-dir').startsWith(linux + '/.git/worktrees/'), true)
    }
    ok = true
  } finally {
    try { for (const close of closers.reverse()) await close() }
    finally { await boot.shutdown.shutdown(ok ? 0 : 1) }
  }
}

if (phase) {
  await run()
} else {
  const modules = join(dir, 'node_modules')
  const links = []
  try {
    if (!distro) mkdirSync(root)
    git('init', '-q', '-b', 'main')
    writeFileSync(join(root, 'example.txt'), 'base\n')
    git('add', 'example.txt')
    git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'initial')
    git('branch', 'existing')
    if (reviewRef) {
      git('remote', 'add', 'origin', reviewUrl.split('/pull/')[0] + '.git')
      git('update-ref', reviewRef, 'HEAD')
    }
    mkdirSync(modules, { recursive: true })
    for (const [name, target] of [['@deepseek-ai', hostScope], ['dsh-wsl-workspace', repoRoot]]) {
      const path = join(modules, name)
      symlinkSync(target, path, 'junction')
      links.push(path)
    }
    const steps = reviewRef ? ['review', 'reopen-review']
      : process.env.DSH_TEST_WORKTREE_MATRIX ? ['matrix']
      : process.env.DSH_TEST_ONLY_REMOTE ? ['remote'] : ['bare', ...(distro ? ['denied'] : []), 'create', 'restart']
    for (const step of steps) {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), step], {
        cwd: scratch, env: { ...process.env, DSH_HOME: scratch, DSH_FIXTURE_DIR: linux },
        windowsHide: true, stdio: 'inherit', timeout: 360_000,
      })
      if (child.error) throw child.error
      assert.equal(child.status, 0, step + ' process failed')
    }
  } finally {
    if (linux) wsl('/bin/rm', '-rf', '--', linux)
    for (const link of links) unlinkSync(link)
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
    console.log('Fixture removed')
  }
}
