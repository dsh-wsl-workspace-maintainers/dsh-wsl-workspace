import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../src/index.ts'

test('a host without webServer loads cleanly, names the skipped route, and keeps other registrations', () => {
  const ctx = new Context()
  let shellEnvRegistered = 0
  ctx.provide('shellEnv', { register: () => { shellEnvRegistered += 1; return () => {} } })
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
  try {
    apply(ctx, {})
  } finally {
    console.warn = originalWarn
  }
  assert.equal(shellEnvRegistered, 1, 'expected the shellEnv registration before the route block to survive')
  assert.ok(warnings.some(line => line.includes('webServer') && line.includes('dialog data route')),
    `expected a named webServer absence warning, got ${JSON.stringify(warnings)}`)
})

test('[invariant] apply mounts a guard that refuses run_code writes on 9P roots and passes local roots', () => {
  // Mounting invariant on the real apply() entry: the guard's own unit tests passing says nothing about
  // whether apply() ever registers it. Drive the registered callbacks, not the source text.
  const roots = [
    { root: String.raw`\\wsl.localhost\Ubuntu\repo`, refused: true },
    { root: String.raw`\\wsl$\Ubuntu\repo`, refused: true },
    { root: 'D:/work/project', refused: false },
  ]
  for (const { root, refused } of roots) {
    const ctx = new Context()
    const guards: Array<(exec: { name?: string; arguments?: Record<string, unknown> }) => string | undefined> = []
    ctx.provide('tools', { guard: (fn: (typeof guards)[number]) => { guards.push(fn); return () => {} } } as never)
    ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write', workspaceRoot: root }) } as never)
    apply(ctx, { route: '/wsl-workspace/api' })
    const refusals = guards.filter(fn => fn({ name: 'run_code', arguments: {} }) !== undefined).length
    assert.ok(refused ? refusals > 0 : refusals === 0, `apply() guard behaviour mismatch for ${root} (refusals=${refusals})`)
  }
})

test('[invariant] apply wires skill budget warnings to console.warn without dropping control fields', () => {
  interface SkillControl { signal: AbortSignal; invalidate: () => void; warn?: (message: string) => void }
  const ctx = new Context()
  const creators: Array<(control: SkillControl) => unknown> = []
  ctx.provide('skills', {
    registerProvider: (create: (control: SkillControl) => unknown) => {
      creators.push(create)
      return () => {}
    },
  })
  apply(ctx, {})
  assert.equal(creators.length, 1, 'apply must register exactly one skills provider when skills exists')
  const signal = new AbortController().signal
  const invalidate = (): void => {}
  const provider = creators[0]!({ signal, invalidate })
  const providerControl = (provider as { control: SkillControl }).control
  assert.equal(providerControl.signal, signal, 'host signal passed through')
  assert.equal(providerControl.invalidate, invalidate, 'host invalidate passed through')
  assert.equal(typeof providerControl.warn, 'function', 'host warning sink wired')

  const logged: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
  try {
    providerControl.warn!('partial catalog')
  } finally {
    console.warn = originalWarn
  }
  assert.deepEqual(logged, ['partial catalog'])
})
