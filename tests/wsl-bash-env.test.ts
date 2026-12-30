// The host PTY exports DSH_SHELL and the owner session id to scripts in
// the guest. Verify both the values and their transport through WSLENV.
import { fakeContext } from './support/fake-context.ts'
import { testEnv } from './support/scratch.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSessionSpec, PROBE_CONFIG } from '../src/host/wsl-bash-tool.ts'
import { jobDirectory, sessionDirectory } from '../src/shared/session-directory.ts'

// Keep the fixture's smaller output cap and longer boot budget.
const CONFIG = { ...PROBE_CONFIG, distro: '', username: '', maxOutputBytes: 64_000, bootTimeoutMs: 30_000 }
const UNC = '\\\\wsl.localhost\\Ubuntu\\home\\ubuntu'

test('shell and jobs follow live checkout moves without changing the immutable header', () => {
  const session = { header: { cwd: UNC } }
  const tree = UNC + '\\.agents\\worktrees\\review'
  let current = UNC
  const ctx = fakeContext({ workingDirectory: { get(owner: unknown) {
    assert.equal(owner, session)
    return current
  } } })
  for (current of [UNC, tree, UNC]) {
    const checkout = sessionDirectory(ctx, session)
    assert.equal(checkout, current)
    const spec = buildSessionSpec(CONFIG, session.header.cwd, 'review', checkout)!
    assert.equal(spec.argv[spec.argv.indexOf('--cd') + 1],
      current === UNC ? '/home/ubuntu' : '/home/ubuntu/.agents/worktrees/review')
    assert.equal(jobDirectory(checkout, 'docs'), current + '\\docs')
    assert.equal(jobDirectory(checkout), current)
    assert.equal(jobDirectory(checkout, '/tmp'), '/tmp')
  }
  current = tree.replace('Ubuntu', 'Debian')
  assert.throws(() => sessionDirectory(ctx, session), /distribution or user/)
  assert.equal(sessionDirectory(fakeContext({}), session), UNC)
  assert.throws(() => sessionDirectory({ get: () => ({ get() { throw new Error('projection unavailable') } }) } as never, session),
    /projection unavailable/)
})

test('the persistent shell states the host PTY contract', () => {
  const spec = buildSessionSpec(CONFIG, UNC, 'session-abc')
  assert.ok(spec !== undefined, 'the UNC workspace resolves a distribution')
  assert.equal(spec.env.DSH_SHELL, '1', 'the shell says it is a harness shell')
  assert.equal(spec.env.DSH_SESSION_ID, 'session-abc', 'and which session owns it')
})

test('both facts are named in WSLENV, which is what carries them across', () => {
  const spec = buildSessionSpec(CONFIG, UNC, 'session-abc')
  const named = (spec?.env.WSLENV ?? '').split(':')
  assert.ok(named.includes('DSH_SHELL'), 'DSH_SHELL is imported into the distribution')
  assert.ok(named.includes('DSH_SESSION_ID'), 'DSH_SESSION_ID too')
  assert.equal(named.filter(entry => entry === 'DSH_SHELL').length, 1, 'named once')
})

test('a call without an owning session does not invent an id', () => {
  const spec = buildSessionSpec(CONFIG, UNC)
  assert.equal(spec?.env.DSH_SHELL, '1', 'the shell fact is unconditional')
  assert.equal('DSH_SESSION_ID' in (spec?.env ?? {}), false, 'nothing to name, so nothing is named')
  assert.ok(!(spec?.env.WSLENV ?? '').split(':').includes('DSH_SESSION_ID'))
})

test('an empty session id is treated as absent', () => {
  const spec = buildSessionSpec(CONFIG, UNC, '')
  assert.equal('DSH_SESSION_ID' in (spec?.env ?? {}), false)
})

test('an ambient WSLENV entry is preserved and never duplicated', t => {
  testEnv(t, { WSLENV: 'DSH_SHELL:/p' })
  const spec = buildSessionSpec(CONFIG, UNC, 'session-abc')
  const named = (spec?.env.WSLENV ?? '').split(':')
  assert.equal(named.filter(entry => entry.replace(/\/[plu]$/, '') === 'DSH_SHELL').length, 1,
    'the ambient spelling is kept rather than named twice')
  assert.ok(named.includes('DSH_SESSION_ID'), 'the new fact is still added')
})
