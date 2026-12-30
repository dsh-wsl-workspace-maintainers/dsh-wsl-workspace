/**
 * The terminal-door realm's registry override (issue #70). Runs in `test:node`, which has
 * the pinned host closure; `test:unit` must stay free of `@deepseek-ai/*` imports.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { TerminalSessionService } from '@deepseek-ai/dsh-terminal'
import { Context } from '@deepseek-ai/cordis'
import type { TerminalBackend } from '@deepseek-ai/dsh-terminal'
import type { SubprocessTerminalSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { apply, Config } from '../src/host/wsl-terminal-backend.ts'
import { workspaceStore } from './support/workspace-store.ts'
import WslTerminalService from '../src/host/wsl-terminal-service.ts'

test('the door\'s terminal registry never reports owner activity to the host PTY fence', () => {
  assert.equal(Object.getPrototypeOf(WslTerminalService.prototype), TerminalSessionService.prototype, 'every other terminal behaviour is inherited unchanged')
  assert.notEqual(WslTerminalService.prototype.hasOwnerActivity, TerminalSessionService.prototype.hasOwnerActivity, 'owner activity is the only override')
  assert.equal(WslTerminalService.prototype.hasOwnerActivity.call(null), false, 'the host ensureSandboxModeFence never fires in this realm')
})

test('the real PTY backend binds the owner even outside the checkout and never mutates the host', async t => {
  const a = '//wsl$/Ubuntu/Repo'
  const b = '//wsl.localhost/ubuntu/repo'
  const shared = '//wsl$/ubuntu/shared'
  workspaceStore(t, {
    [a]: { username: 'first' }, [b]: { username: 'second' },
    [shared]: { username: 'other' }, ['d:\\work']: { distro: 'Debian', username: 'third' },
  })
  const ctx = new Context()
  const owners = new Map()
  const calls: SubprocessTerminalSpawnSpec[] = []
  let backend!: TerminalBackend
  const subprocess = {
    async spawnTerminal(spec: SubprocessTerminalSpawnSpec) {
      calls.push(spec)
      throw new Error('spawn recorded')
    },
  }
  ctx.provide('agents', { get: (id: string) => owners.get(id) } as never)
  ctx.provide('terminals', { registerBackend(b: TerminalBackend) { backend = b } } as never)
  ctx.provide('subprocess', subprocess as never)
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access' }) } as never)
  ctx.provide('workingDirectory', { get: (session: { header: { cwd: string } }) => session.header.cwd } as never)
  const options = Config({ backendType: 'wsl', shellPath: 'node', shellArgs: ['wsl-relay.js'] })
  apply(ctx, options)
  function start(id: string, root: string, cwd: string, live = true) {
    const owner = { id, session: { header: { cwd: root } }, ctx }
    if (live) owners.set(id, owner)
    return backend.spawn({ owner, sessionId: 'pty-' + id, cwd } as never)
  }
  await Promise.all([
    assert.rejects(start('one', a, shared), /spawn recorded/),
    assert.rejects(start('two', b, shared), /spawn recorded/),
    assert.rejects(start('three', 'D:\\work', 'D:\\shared'), /spawn recorded/),
    assert.rejects(start('four', '//wsl$/Ubuntu/plain', shared), /spawn recorded/),
    assert.rejects(start('plain', 'D:\\plain', shared), /spawn recorded/),
  ])
  assert.deepEqual(calls.map(({ env, cwd }) =>
    [env?.DSH_SESSION_ID, env?.DSH_WSL_DISTRO, env?.DSH_WSL_USER, env?.DSH_WSL_PTY_BOUND, cwd]), [
    ['one', 'Ubuntu', 'first', '1', shared], ['two', 'ubuntu', 'second', '1', shared],
    ['three', 'Debian', 'third', '1', 'D:\\shared'], ['four', 'Ubuntu', undefined, '1', shared],
    ['plain', 'ubuntu', undefined, '1', shared],
  ])
  await assert.rejects(start('bad', a, '//wsl$/Debian/shared'), /distribution/)
  await assert.rejects(start('gone', a, shared, false), /owner/)
  assert.equal(calls.length, 5)
  assert.equal(ctx.get('subprocess')?.spawnTerminal, subprocess.spawnTerminal)
})
