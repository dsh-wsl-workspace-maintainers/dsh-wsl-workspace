import { test } from 'node:test'
import assert from 'node:assert/strict'
import { denyWorktreeOn9p, worktreeRefusalForRoot } from '../src/host/wsl-worktree-guard.ts'

const NINE_P = '\\\\wsl.localhost\\Ubuntu\\home\\ruler\\project'
const createWorktree = { name: 'create_worktree', arguments: { name: 'fix-login-retry' } }
const enterWorktree = { name: 'enter_worktree', arguments: { name: 'fix-login-retry' } }

// The failing shape from #146/#153: a WSL workspace root makes Windows git write UNC metadata.
test('the guard refuses create_worktree on a WSL 9P root', () => {
  const reason = denyWorktreeOn9p(createWorktree, { workspaceRoot: NINE_P })
  assert.equal(typeof reason, 'string')
  assert.match(reason ?? '', /not a git repository/)
  assert.match(reason ?? '', /prunable/)
  assert.match(reason ?? '', /git worktree add/)
  assert.match(reason ?? '', /#153/)
  assert.ok((reason ?? '').includes(NINE_P), 'the sentence quotes the root it tested')
})

// Legacy share spelling is the same 9P boundary and must be refused too.
test('the legacy wsl$ spelling is refused as well', () => {
  assert.equal(typeof denyWorktreeOn9p(createWorktree, { workspaceRoot: '\\\\wsl$\\Ubuntu\\home\\ruler\\project' }), 'string')
})

// Everything that does not cross the realm boundary keeps working, so the guard takes no capability away.
test('it stays silent for roots the Windows worktree runtime can handle', () => {
  assert.equal(denyWorktreeOn9p(createWorktree, { workspaceRoot: 'C:\\Users\\ruler\\project' }), undefined)
  assert.equal(denyWorktreeOn9p(createWorktree, { workspaceRoot: '\\\\fileserver\\share\\project' }), undefined)
  assert.equal(denyWorktreeOn9p(createWorktree, { workspaceRoot: '/home/ruler/project' }), undefined)
  assert.equal(denyWorktreeOn9p(createWorktree, { workspaceRoot: '\\\\wsl.localhost' }), undefined)
})

test('it speaks only for the worktree tools', () => {
  for (const name of ['bash', 'read', 'write', 'edit', 'grep', 'glob', 'run_code', 'wsl_terminal']) {
    assert.equal(denyWorktreeOn9p({ name, arguments: {} }, { workspaceRoot: NINE_P }), undefined, name)
  }
})

// 0.3.x hosts fold creation into enter_worktree; the same boundary applies there.
test('enter_worktree is refused on a WSL 9P root too', () => {
  assert.equal(typeof denyWorktreeOn9p(enterWorktree, { workspaceRoot: NINE_P }), 'string')
  assert.equal(typeof denyWorktreeOn9p(enterWorktree, { workspaceRoot: '\\\\wsl$\\Ubuntu\\x' }), 'string')
  assert.equal(denyWorktreeOn9p(enterWorktree, { workspaceRoot: 'C:\\Users\\ruler\\project' }), undefined)
})

test('exit_worktree is never blocked', () => {
  assert.equal(denyWorktreeOn9p({ name: 'exit_worktree', arguments: {} }, { workspaceRoot: NINE_P }), undefined)
})

test('a policy that could not be read is not a refusal', () => {
  assert.equal(denyWorktreeOn9p(createWorktree, undefined), undefined)
  assert.equal(denyWorktreeOn9p(createWorktree, {}), undefined)
})

// The refusal is one paragraph and names the working alternative before the upstream pointer.
test('the sentence is one paragraph and names the alternative before the upstream fix', () => {
  const text = worktreeRefusalForRoot(NINE_P)
  assert.doesNotMatch(text, /\n/)
  const alternative = text.indexOf('bash tool')
  const upstream = text.indexOf('16831')
  assert.ok(alternative >= 0 && upstream > alternative, 'a reader learns what to do before where the fix lives')
})
