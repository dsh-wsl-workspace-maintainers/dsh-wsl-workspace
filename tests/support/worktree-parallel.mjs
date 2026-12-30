// Runs in the disposable Windows CI VM. Never provisions a distribution here.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setWorkspaceUsername } from '../../src/shared/wsl-credentials.ts'
import { hostModule } from './host-closure.mjs'

export async function parallelWorktrees(ctx, fixture, call, signal, windowsRoot, windowsGit) {
  const { namespace: { setSandboxMode } } = await hostModule('@deepseek-ai/dsh-sandbox-policy')
  const targets = [
    ['Ubuntu-24.04', 'nobody'],
    ['Ubuntu-24.04', 'daemon'],
    ['Ubuntu', 'nobody'], // Ubuntu 22.04 Store registration, verified in CI
  ]
  const checkouts = []
  const release = []
  const relative = '.agents/worktrees/parallel'
  try {
    for (const [distro, user] of targets) {
      const run = (...args) => execFileSync('wsl.exe', ['-d', distro, '-u', user, '--cd', '/tmp', '--exec', ...args], {
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30000,
      }).trim()
      const linux = run('/usr/bin/mktemp', '-d', '/tmp/dsh-matrix-XXXXXXXXXX')
      assert.match(linux, /^\/tmp\/dsh-matrix-[A-Za-z0-9]{10}$/)
      release.push(() => run('/bin/rm', '-rf', '--', linux))
      const root = '\\\\wsl.localhost\\' + distro + linux.replaceAll('/', '\\')
      setWorkspaceUsername(root, user)
      const git = (...args) => run('/usr/bin/git', '-C', linux, ...args)
      git('init', '-q', '-b', 'main')
      git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-q', '-m', 'initial')
      checkouts.push({
        root, git, user, linux, mode: 'workspace-write',
        change: name => run('/usr/bin/touch', '--', linux + '/' + relative + '/' + name),
        clean: name => run('/bin/rm', '--', linux + '/' + relative + '/' + name),
        present: () => git('worktree', 'list', '--porcelain').includes('worktree ' + linux + '/' + relative + '\n'),
        verify() {
          assert.equal(run('/usr/bin/stat', '-c', '%U', linux + '/' + relative), user)
          assert.equal(git('-C', relative, 'rev-parse', '--show-toplevel'), linux + '/' + relative)
          assert.ok(git('-C', relative, 'rev-parse', '--absolute-git-dir').startsWith(linux + '/.git/worktrees/'))
        },
      })
    }
    checkouts.push({
      root: windowsRoot, git: windowsGit, mode: 'danger-full-access',
      change: name => writeFileSync(join(windowsRoot, relative, name), 'windows\n'),
      clean: name => unlinkSync(join(windowsRoot, relative, name)),
      present: () => existsSync(join(windowsRoot, relative)),
      verify: () => assert.ok(existsSync(join(windowsRoot, relative))),
    })
    const results = await Promise.allSettled(checkouts.map(async (item, index) => {
      const { root, git, mode } = item
      const create = async suffix => {
        const agent = await fixture('mixed-' + index + suffix, false, root)
        if (mode === 'workspace-write') setSandboxMode(agent.session, mode)
        const policy = ctx.sandboxPolicy.resolve({ session: agent.session })
        assert.equal(policy.mode, mode)
        assert.equal(policy.workspaceRoot, root)
        return agent
      }
      const tool = await create('-tool')
      await call(tool, 'enter_worktree', { name: 'same-tool', from: 'HEAD' })
      assert.equal(ctx.workingDirectory.get(tool.session), join(root, '.agents/worktrees/same-tool'))
      assert.equal(git('-C', '.agents/worktrees/same-tool', 'branch', '--show-current'), 'same-tool')
      if (item.user) {
        const bash = await call(tool, 'bash', { command: 'id -un; pwd -P', description: 'Check workspace account and directory' })
        assert.equal(bash.exitCode, 0)
        assert.deepEqual(bash.stdout.text.trim().split(/\r?\n/), [item.user, item.linux + '/.agents/worktrees/same-tool'])
        const grep = await call(tool, 'grep', { pattern: '^gitdir:', path: '.git' })
        assert.equal(grep.matches.length, 1)
      }
      await call(tool, 'exit_worktree', {})
      assert.equal(ctx.workingDirectory.get(tool.session), root)
      const agent = await create('-panel')
      const { session } = agent
      const panel = ctx.forgePanel
      await panel.requestWorktree(session, null, 'parallel', signal)
      await ctx.waterfall('agent/pre-step', { agent, step: 1, signal }, async () => ({ kind: 'accept', messages: [] }))
      assert.equal(ctx.workingDirectory.get(session), join(root, relative))
      item.verify()
      const marker = 'only-' + index + '.txt'
      item.change(marker)
      const diff = JSON.stringify(await panel.localDiff(session, { kind: 'unstaged' }, signal))
      for (let i = 0; i < checkouts.length; i++) assert.equal(diff.includes('only-' + i + '.txt'), i === index)
      item.clean(marker)
      await ctx.workspaceRegistry.archiveSession(session.id)
      const pending = await ctx.worktrees.cleanupOf(session.id, null)
      assert.ok(pending)
      assert.equal((await ctx.worktrees.cleanupOf(session.id, pending.revision)).status, 'removed')
      assert.equal(item.present(), false)
      await ctx.workspaceRegistry.unarchiveSession(session.id)
      await panel.restoreWorktree(session, signal)
      item.verify()
      assert.equal(git('-C', relative, 'branch', '--show-current'), 'parallel')
      assert.doesNotMatch(git('worktree', 'list', '--porcelain'), /prunable/)
    }))
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') {
        console.error('Failed concurrent checkout', targets[index]?.join('/') ?? 'Windows')
        throw result.reason
      }
    }
    console.log('Two WSL2 distributions, two non-root users and Windows in one host: tools, Forge, archive and restore OK')
  } finally {
    for (const cleanup of release.reverse()) cleanup()
  }
}
