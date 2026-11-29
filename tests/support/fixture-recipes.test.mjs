import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  createAbortScope,
  createManualClock,
  createTempDir,
  shellQuote,
  windowsGitRepo,
  wslGitRepo,
  writeLegacyPreset,
  writePresetSources,
} from './fixture-recipes.mjs'

test('shellQuote preserves spaces, quotes and dollar signs', () => {
  assert.equal(shellQuote('plain'), "'plain'")
  assert.equal(shellQuote("a'b"), "'a'\\''b'")
  assert.equal(shellQuote('$HOME `whoami`'), "'$HOME `whoami`'")
})

test('preset source and legacy recipes write the same directory shape', t => {
  const home = createTempDir('dsh-preset-fixture-')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  writePresetSources(home, {
    standard: { text: '- id: standard\n', preset: 'name: Standard\n' },
    custom: { dir: 'src-custom', text: '- id: custom\n', assets: { 'data/probe.bin': 'opaque' } },
  })
  writeLegacyPreset(home, 'wsl', '# stale\n')
  assert.equal(readFileSync(join(home, 'src-standard', 'agent.cordis.yml'), 'utf8'), '- id: standard\n')
  assert.equal(readFileSync(join(home, 'src-standard', 'preset.yml'), 'utf8'), 'name: Standard\n')
  assert.equal(readFileSync(join(home, 'src-custom', 'data', 'probe.bin'), 'utf8'), 'opaque')
  assert.equal(readFileSync(join(home, '.agent-presets', 'wsl', 'agent.cordis.yml'), 'utf8'), '# stale\n')
})

test('windowsGitRepo creates the requested files and branches and cleans up', t => {
  const repo = windowsGitRepo({ files: { 'probe.txt': 'ok\n' }, branches: ['feature'] })
  t.after(repo.cleanup)
  assert.ok(existsSync(join(repo.cwd, 'probe.txt')))
  const branches = spawnSync('git', ['branch', '--format=%(refname:short)'], { cwd: repo.cwd, encoding: 'utf8' })
  assert.equal(branches.status, 0)
  assert.deepEqual(branches.stdout.trim().split('\n').sort(), ['feature', 'main'])
})

test('wslGitRepo builds a bounded Linux scratch repo through the injected runner', async () => {
  const calls = []
  const repo = wslGitRepo({
    distro: 'Ubuntu',
    files: { 'nested/probe.txt': 'ok' },
    branches: ['feature'],
    runner: (_distro, args) => { calls.push(args); return { status: 0 } },
  })
  assert.match(repo.cwd, /^\\\\wsl\.localhost\\Ubuntu\\tmp\\dsh-wsl-repo-/)
  assert.match(calls[0].at(-1), /git -C "\$root" branch 'feature'/)
  assert.match(calls[0].at(-1), /nested\/probe\.txt/)
  await repo.cleanup()
  assert.match(calls[1].at(-1), /case "\$root" in \/tmp\/dsh-wsl-repo-\*/)
})

test('manual clock and abort scope expose deterministic state', () => {
  const clock = createManualClock(10)
  clock.advance(5)
  assert.equal(clock.now(), 15)
  clock.set(3)
  assert.equal(clock.now(), 3)
  const scope = createAbortScope()
  assert.equal(scope.signal.aborted, false)
  scope.abort('stop')
  assert.equal(scope.signal.aborted, true)
  assert.throws(() => scope.throwIfAborted(), /stop/)
})
