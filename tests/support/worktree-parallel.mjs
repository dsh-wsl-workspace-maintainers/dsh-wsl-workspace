// Runs in the disposable Windows CI VM. Never provisions a distribution here.
import assert from 'node:assert/strict'
import { overrideEnv } from './scratch.ts'
import { guest, repository } from './worktree-git.mjs'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspaceKey } from '../../src/shared/paths.ts'
import { setWorkspaceUsername } from '../../src/shared/wsl-credentials.ts'
import { hostModule } from './host-closure.mjs'

export async function parallelWorktrees(ctx, { fixture, call, request, archive, signal }, windowsRoot, windowsRepo) {
  const { namespace: { setSandboxMode } } = await hostModule('@deepseek-ai/dsh-sandbox-policy')
  const targets = [
    ['Ubuntu-24.04', 'nobody'],
    ['Ubuntu-24.04', 'daemon'],
    ['Ubuntu', 'nobody'], // Ubuntu 22.04 Store registration, verified in CI
    [], // Native Windows
  ]
  const relative = 'trees/parallel'
  const toolPath = 'trees/same-tool'
  const samePath = (actual, expected) => assert.equal(workspaceKey(actual), workspaceKey(expected))
  // One host, including two accounts in the same distribution. Neither a
  // global override nor the provider's configured Ubuntu may cross sessions.
  await using cleanup = new AsyncDisposableStack()
  using env = new DisposableStack()
  env.defer(overrideEnv('DSH_WSL_DISTRO', 'Ubuntu'))
  env.defer(overrideEnv('DSH_WSL_USER', 'daemon'))
  async function across(items, task) {
    const results = await Promise.allSettled(items.map(task))
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') {
        console.error('Failed concurrent checkout', targets[index].join('/') || 'Windows')
        throw result.reason
      }
    }
    return results.map(r => r.value)
  }
  // Finish registration for every account before dispatching the first tool.
  const checkouts = await across(targets, async ([distro, user]) => {
    if (!distro) return { root: windowsRoot, ...windowsRepo, mode: 'danger-full-access' }
    const run = guest(distro, user)
    const linux = await run('/usr/bin/mktemp', '-d', '/tmp/dsh-matrix-XXXXXXXXXX')
    assert.match(linux, /^\/tmp\/dsh-matrix-[A-Za-z0-9]{10}$/)
    cleanup.defer(() => run('/bin/rm', '-rf', '--', linux))
    const suffix = linux.replaceAll('/', '\\')
    const registered = '\\\\wsl.localhost\\' + distro + suffix
    setWorkspaceUsername(registered, user)
    const root = user === 'daemon' ? '\\\\wsl$\\' + distro.toLowerCase() + suffix : registered
    const repo = repository(linux, run)
    await repo.initialize()
    return { root, ...repo, run, user, linux, distro, mode: 'workspace-write' }
  })
  await across(checkouts, async (checkout, index) => {
    const { root, git, location, mode, run, user, linux, distro } = checkout
    const dir = linux && linux + '/' + relative
    const present = async () => run
      ? (await git('worktree', 'list', '--porcelain')).includes('worktree ' + dir + '\n')
      : existsSync(join(root, relative))
    async function verify(...queries) {
      if (run) assert.equal(await run('/usr/bin/stat', '-c', '%U', dir), user)
      else assert.ok(await present())
      return location(relative, ...queries)
    }
    const create = async suffix => {
      const agent = await fixture('mixed-' + index + suffix, false, root)
      if (mode === 'workspace-write') setSandboxMode(agent.session, mode)
      const policy = ctx.sandboxPolicy.resolve({ session: agent.session })
      assert.equal(policy.mode, mode)
      samePath(policy.workspaceRoot, root)
      return agent
    }
    const tool = await create('-tool')
    await call(tool, 'enter_worktree', { name: 'same-tool', from: 'HEAD' })
    samePath(ctx.workingDirectory.get(tool.session), join(root, toolPath))
    assert.equal(await git('-C', toolPath, 'branch', '--show-current'), 'same-tool')
    const check = async (agent, path) => {
      if (!user) return
      const bash = await call(agent, 'bash', {
        command: 'id -un; pwd -P; git rev-parse HEAD', description: 'Check checkout, account and commit',
      })
      assert.equal(bash.exitCode, 0)
      assert.deepEqual(bash.stdout.text.trim().split(/\r?\n/), [user, linux + '/' + path, await git('rev-parse', 'HEAD')])
      const grep = await call(agent, 'grep', { pattern: '^gitdir:', path: '.git' })
      assert.equal(grep.matches.length, 1)
      assert.ok(grep.matches[0].line.includes(linux + '/.git/worktrees/'))
      const other = distro === 'Ubuntu' ? 'Ubuntu-24.04' : 'Ubuntu'
      const foreign = '//wsl$/' + other + linux
      for (const name of ['grep', 'glob']) {
        await assert.rejects(call(agent, name, { pattern: 'x', path: foreign }), /path names .* but this search runs in/)
      }
      await assert.rejects(call(agent, 'bash', { command: 'pwd', description: 'Reject another distribution', workdir: foreign }),
        /workdir names .* but this shell runs in/)
    }
    await check(tool, toolPath)
    await call(tool, 'exit_worktree', {})
    samePath(ctx.workingDirectory.get(tool.session), root)
    const agent = await create('-panel')
    const { session } = agent
    const panel = ctx.forgePanel
    await request(agent, 'parallel')
    samePath(ctx.workingDirectory.get(session), join(root, relative))
    await check(agent, relative)
    await verify()
    const marker = 'only-' + index + '.txt'
    const file = join(root, relative, marker)
    if (run) await run('/usr/bin/touch', '--', dir + '/' + marker)
    else writeFileSync(file, 'windows\n')
    const diff = JSON.stringify(await panel.localDiff(session, { kind: 'unstaged' }, signal))
    for (let i = 0; i < checkouts.length; i++) assert.equal(diff.includes('only-' + i + '.txt'), i === index)
    if (run) await run('/bin/rm', '--', dir + '/' + marker)
    else unlinkSync(file)
    await archive(session.id, 'removed', present)
    await ctx.workspaceRegistry.unarchiveSession(session.id)
    await panel.restoreWorktree(session, signal)
    await check(agent, relative)
    const [branch, listing] = await verify(['-C', relative, 'branch', '--show-current'], ['worktree', 'list', '--porcelain'])
    assert.equal(branch, 'parallel')
    assert.doesNotMatch(listing, /prunable/)
  })
  console.log('Two WSL2 distributions, two non-root users and Windows in one host: tools, Forge, archive and restore OK')
}
