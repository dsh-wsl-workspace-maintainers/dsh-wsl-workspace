/**
 * The WSL world's `subprocess` runtime (issue #146).
 *
 * Two halves are pinned here. The mapping half is pure and always runs: which
 * distribution a cwd names, what `wsl.exe` is asked to do, and how the child's
 * environment is scrubbed. The execution half needs a real distribution, so it
 * runs only with a distribution and is a named skip everywhere else — a
 * skip is never a pass.
 *
 * @module dsh-wsl-workspace/tests/wsl-subprocess
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

import { Context } from '@deepseek-ai/cordis'
import { decodeWslOutput } from '../src/shared/wsl.ts'

import {
  TailCollector,
  WslSubprocessRuntime,
  buildWslArgv,
  childEnvironment,
  launchTargetOf,
} from '../src/host/wsl-subprocess.ts'

// Windows runners can have wsl.exe and a successful, empty list. A runner
// provisioned for a specific distro must try that distro even if discovery
// would fail, so a missing or broken provision remains an execution failure.
function firstDistro (out: Buffer): string | undefined {
  return decodeWslOutput(out).split(/\r?\n/).map(line => line.trim())
    .find(name => name !== '' && !/^docker-desktop(?:-data)?$/i.test(name))
}

function executionDistro (): string | undefined {
  if (process.platform !== 'win32') return undefined
  if (process.env.DSH_DRILL_DISTRO) return process.env.DSH_DRILL_DISTRO
  try {
    return firstDistro(execFileSync('wsl.exe', ['-l', '-q'], {
      stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 15_000,
    }))
  } catch {
    return undefined
  }
}

const distro = executionDistro()
const realWsl = { skip: distro ? false : 'no WSL test distribution available' }

test('an empty WSL list is distinct from a registered test distribution', () => {
  assert.equal(firstDistro(Buffer.alloc(0)), undefined)
  for (const encoding of ['utf16le', 'utf8'] as const) {
    assert.equal(firstDistro(Buffer.from(' \r\n', encoding)), undefined)
    assert.equal(firstDistro(Buffer.from('docker-desktop\r\ndocker-desktop-data\r\n', encoding)), undefined)
    assert.equal(firstDistro(Buffer.from('docker-desktop\r\nUbuntu-24.04\r\nDebian\r\n', encoding)), 'Ubuntu-24.04')
  }
})

test('a cwd names its distribution: UNC says it, a drive path needs the fallback', () => {
  const unc = launchTargetOf('\\\\wsl.localhost\\Ubuntu\\home\\ruler\\repo', undefined)
  assert.deepEqual(unc, { distro: 'Ubuntu', linuxCwd: '/home/ruler/repo' })

  const drive = launchTargetOf('D:\\projects\\demo', 'Debian')
  assert.deepEqual(drive, { distro: 'Debian', linuxCwd: '/mnt/d/projects/demo' })

  const linux = launchTargetOf('/home/ruler/repo', 'Ubuntu')
  assert.deepEqual(linux, { distro: 'Ubuntu', linuxCwd: '/home/ruler/repo' })

  // No distribution anywhere is a refusal, not a guess at the default.
  assert.throws(() => launchTargetOf('D:\\projects\\demo', ''), /no distribution for D:/)
  assert.throws(() => launchTargetOf('relative/path', 'Ubuntu'), /outside the WSL execution world/)
})

test('the wsl argv carries the distribution, the Linux cwd, and the caller argv verbatim', () => {
  const argv = buildWslArgv('wsl.exe', { distro: 'Ubuntu', linuxCwd: '/home/ruler/repo' }, ['git', 'status', '--short'])
  assert.deepEqual(argv, ['wsl.exe', '-d', 'Ubuntu', '--cd', '/home/ruler/repo', '--', 'git', 'status', '--short'])
})

test('the child environment is the scrubbed base plus the caller entries, with tombstones removed', () => {
  const environment = childEnvironment({ KEEP: 'yes', DROP: undefined })
  assert.equal(environment.KEEP, 'yes')
  assert.equal(Object.hasOwn(environment, 'DROP'), false)
  // The base never leaks harness identity or credential-shaped names.
  for (const name of Object.keys(environment)) {
    assert.ok(!name.startsWith('DSH_'), `${name} must not survive the scrub`)
    assert.ok(!/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(name), `${name} looks credential-shaped`)
  }
})

test('a collector keeps the tail, remembers the whole length, and reports a lossy read', () => {
  const collector = new TailCollector(8)
  collector.push(Buffer.from('abcdefghij'))
  assert.equal(collector.length, 10)
  const first = collector.readFrom(0)
  assert.deepEqual(first, { text: 'cdefghij', nextOffset: 10, lossy: true }, 'the head is gone, the tail is not')
  collector.push(Buffer.from('kl'))
  const second = collector.readFrom(10)
  assert.deepEqual(second, { text: 'kl', nextOffset: 12, lossy: false }, 'an offset inside the tail reads its delta')
  const contiguous = collector.readFrom(2)
  assert.deepEqual(contiguous, { text: 'efghijkl', nextOffset: 12, lossy: true },
    'an offset that slid out returns the whole retained tail and says so')
})

test('the runtime runs a child inside the distribution (real WSL)', realWsl, async () => {
  assert.ok(distro, 'wsl.exe listed no distribution')
  const ctx = new Context()
  const runtime = new WslSubprocessRuntime(ctx, { distro })
  const uncCwd = `\\\\wsl.localhost\\${distro}\\tmp`

  const handle = runtime.spawn({
    argv: ['sh', '-lc', 'pwd; printf "hello-from-distro"'],
    cwd: uncCwd,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
    graceMs: 5_000,
  })
  const outcome = await handle.done
  assert.equal(outcome.exitCode, 0)
  const stdout = handle.collected.stdout?.readFrom(0)
  assert.ok(stdout !== undefined)
  assert.match(stdout.text, /\/tmp/)
  assert.match(stdout.text, /hello-from-distro/)
})

test('a Windows executable is refused by name instead of being looked up in the distribution', async () => {
  const ctx = new Context()
  const runtime = new WslSubprocessRuntime(ctx, { distro: 'Ubuntu' })
  await assert.rejects(runtime.resolveExecutable('C:\\Windows\\notepad.exe'), /Windows path/)
})

test('terminal allocation is delegated to the host runtime, and refuses when there is none', async () => {
  const ctx = new Context()
  const runtime = new WslSubprocessRuntime(ctx, { distro: 'Ubuntu' })
  // A bare context has no root `subprocess` service to delegate to: the refusal names the contract
  // (the world's PTY door is the host registry driving our relay), it does not pretend to allocate.
  await assert.rejects(
    runtime.spawnTerminal({
      argv: ['bash'], cwd: '\\\\wsl.localhost\\Ubuntu\\tmp', rows: 24, cols: 80,
      terminalType: 'xterm-256color', graceMs: 1_000,
    }),
    /delegated to the host runtime/,
  )
})

test('[invariant] cancelled stdin frames leave no staged file in the distribution /tmp (real WSL)', realWsl, async () => {
  type SpawnHost = import('../src/host/wsl-bash-session.ts').WslBashSpawnHost
  const { default: LocalSubprocessRuntime } = await import('@deepseek-ai/dsh-subprocess-local')
  const { WslBashSession } = await import('../src/host/wsl-bash-session.ts')
  const { buildSessionSpec, PROBE_CONFIG } = await import('../src/host/wsl-bash-tool.ts')
  assert.ok(distro, 'stdin cleanup requires a distribution')
  const ctx = new Context()
  const fiber = await ctx.plugin(LocalSubprocessRuntime)
  const subprocess = ctx.get('subprocess')
  assert.ok(subprocess !== undefined, 'LocalSubprocessRuntime provides a subprocess service')
  const host = { subprocess } as unknown as SpawnHost

  const lsStaged = (): string[] => execFileSync(
    'wsl.exe', ['-d', distro, '-e', 'bash', '-c', 'ls -1 /tmp/dsh-stdin-* 2>/dev/null || true'],
    { encoding: 'utf8', timeout: 20_000 },
  ).split('\n').map(line => line.trim()).filter(line => line.startsWith('/tmp/dsh-stdin-'))

  const before = new Set(lsStaged())
  const spec = buildSessionSpec({ ...PROBE_CONFIG, distro }, `\\\\wsl.localhost\\${distro}\\tmp`)
  assert.ok(spec !== undefined, 'buildSessionSpec resolves a distribution for the UNC cwd')
  const session = new WslBashSession(host, spec)
  try {
    await session.start()
    const okRun = await session.run('cat', 15_000, undefined, false, 'stdin-roundtrip-body')
    assert.match(okRun.stdout, /stdin-roundtrip-body/, 'stdin reaches the command on the real shell')
    assert.deepEqual(lsStaged().filter(path => !before.has(path)), [], 'a completed frame removed its own staged file')

    const controller = new AbortController()
    const pending = session.run('sleep 60', 30_000, controller.signal, false, 'staged-before-cancel-secret')
    let stagedDuringRun: string[] = []
    for (let i = 0; i < 60; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 100))
      stagedDuringRun = lsStaged().filter(path => !before.has(path))
      if (stagedDuringRun.length > 0) break
    }
    assert.ok(stagedDuringRun.length >= 1, 'positive control: stdin file really existed on /tmp before cancelling')
    controller.abort()
    const cancelled = await pending
    assert.equal(cancelled.aborted, true)
    assert.deepEqual(lsStaged().filter(path => !before.has(path)), [],
      `every staged file created by this session must be removed after cancel (staged were ${stagedDuringRun.join(', ')})`)
  } finally {
    await session.dispose().catch(() => undefined)
    await fiber?.dispose()
  }
})
