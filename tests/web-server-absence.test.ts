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
