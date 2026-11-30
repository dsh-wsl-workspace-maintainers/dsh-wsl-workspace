import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import type { ToolDispatchExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { WslFileSystem } from '../src/fs.ts'

const sessionCwd = (distro: string) => `\\\\wsl.localhost\\${distro}\\home\\user\\project`

test('cwd-blind file tools inherit the calling session distribution', async () => {
  const ctx = new Context()
  await ctx.plugin(WslFileSystem, { distro: 'DefaultDistro' })
  const fs = ctx.fs as WslFileSystem
  // The middleware under test reads one field off the dispatch (`agent?.session.header.cwd`),
  // while `waterfall` types its payload as the registry's complete execution — a full
  // `SessionHeader` here would be noise about the event shape, not about this behaviour.
  const translate = (cwd: string) => ctx.waterfall(
    'tools/execute',
    { agent: { session: { header: { cwd } } } } as unknown as ToolDispatchExecution,
    async () => (fs as unknown as { translate(path: string): { input: string } })
      .translate('/tmp/file').input as unknown as ToolExecutionResult,
  )

  assert.deepEqual(await Promise.all([
    translate(sessionCwd('Ubuntu')),
    translate(sessionCwd('Debian')),
  ]), [
    '\\\\wsl.localhost\\Ubuntu\\tmp\\file',
    '\\\\wsl.localhost\\Debian\\tmp\\file',
  ])
})

test('agentless file calls retain the configured distribution fallback', async () => {
  const ctx = new Context()
  await ctx.plugin(WslFileSystem, { distro: 'ConfiguredDistro' })
  const fs = ctx.fs as WslFileSystem
  const translated = (fs as unknown as { translate(path: string): { input: string } }).translate('/tmp/file')
  assert.equal(translated.input, '\\\\wsl.localhost\\ConfiguredDistro\\tmp\\file')
})

// @risk S-PATH/roundtrip rep=shape:unc role=control
test('a Linux path carrying a backslash is refused rather than re-addressed through the share', async () => {
  const ctx = new Context()
  await ctx.plugin(WslFileSystem, { distro: 'SpellingDistro' })
  const fs = ctx.fs as WslFileSystem
  const translate = (path: string) => (fs as unknown as { translate(path: string): { input: string } }).translate(path).input
  const unspellable = ['/tmp/back\\slash.txt', 'rel\\name.txt', '/mnt/d/back\\slash.txt', '/tmp/a*b.txt', '/tmp/q"x.txt', '/tmp/space ']
  for (const path of unspellable) {
    assert.throws(() => translate(path), /backslash|share/, path)
  }
  assert.equal(translate('/tmp/plain.txt'), '\\\\wsl.localhost\\SpellingDistro\\tmp\\plain.txt')
})
