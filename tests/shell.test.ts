import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { WslShellExecutor } from '../src/shell.ts'
import { workspaceStore } from './support/workspace-store.ts'

type Spawn = { cwd: string; argv: readonly string[]; env: Record<string, string> }

const config = {
  distro: 'Ubuntu',
  wslPath: 'wsl.exe',
  loginShell: true,
  timeoutMs: 120_000,
  maxTimeoutMs: 600_000,
  maxOutputBytes: 64_000,
  maxSpillBytes: 64_000,
  graceMs: 1_000,
}

const session = { DSH_WSL_DISTRO: 'Debian', DSH_WSL_USER: 'worker' }

function startShell(reply: { stdout: string; stderr: string }, workdir = '/tmp', loginShell = true,
  dshEnv: Record<string, string> = session) {
  const ctx = new Context()
  const requests: Spawn[] = []
  const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
  const subprocess = {
    spawn(spec: Spawn) {
      requests.push(spec)
      return {
        done: Promise.resolve({ exitCode: 0, signal: null }),
        terminate: () => true,
        collected: { stdout: reader(reply.stdout), stderr: reader(reply.stderr) },
      }
    },
  }
  ;(ctx as unknown as { subprocess: unknown }).subprocess = subprocess
  const executor = new WslShellExecutor(ctx, { ...config, loginShell })
  const proc = executor.start(executor.resolve({ command: 'printf "$PWD"', workdir, dshEnv }))
  return { proc, requests }
}

// The session overrides the configured distro. An explicit UNC share overrides both.
const drive = 'R:\\Release Notes\\子目录'
for (const login of [true, false]) {
  for (const [kind, workdir, host, distro, linux, quoted] of [
    ['Linux', "/tmp/a'b", process.cwd(), 'Debian', "/tmp/a'b", "'/tmp/a'\\''b'"],
    ['drive', drive, drive, 'Debian', '/mnt/r/Release Notes/子目录', "'/mnt/r/Release Notes/子目录'"],
    ['UNC', '\\\\wsl.localhost\\Alpine\\repo', process.env.SystemRoot ?? process.cwd(), 'Alpine', '/repo', "'/repo'"],
  ] as const) {
    test('shell workdir at spawn: ' + kind + ', loginShell=' + login, t => {
      if (kind === 'UNC') workspaceStore(t)
      const { requests } = startShell({ stdout: '', stderr: '' }, workdir, login)
      assert.equal(requests.length, 1)
      const { cwd, argv, env } = requests[0]!
      assert.equal(cwd, host, 'Windows process cwd')
      const user = kind === 'UNC' ? undefined : 'worker'
      const prefix = ['wsl.exe', '-d', distro, ...(user ? ['-u', user] : [])]
      assert.deepEqual(argv.slice(0, prefix.length), prefix, 'launch target')
      assert.deepEqual(argv.slice(prefix.length, -1), ['--cd', linux, '-e', 'bash', login ? '-lc' : '-c'], 'Linux cwd and shell')
      assert.equal(env.DSH_WSL_DISTRO, distro)
      assert.equal(env.DSH_WSL_USER, user)
      assert.equal(env.WSLENV!.split(':').includes('DSH_WSL_USER'), !!user)
      assert.equal(argv.at(-1), (login ? 'cd ' + quoted + ' && ' : '') + 'printf "$PWD"', 'command after profile startup')
    })
  }
}

test('one-shot shell uses the target workspace user unless the session user applies', t => {
  const cwd = '\\\\wsl.localhost\\Debian\\home\\Repo'
  workspaceStore(t, { [cwd]: { username: 'stored' } })
  for (const [source, user] of [
    [{ DSH_WSL_DISTRO: 'Ubuntu', DSH_WSL_USER: 'foreign' }, 'stored'],
    [{ DSH_WSL_DISTRO: 'debian', DSH_WSL_USER: 'worker' }, 'worker'],
    [{ DSH_WSL_USER: 'unscoped' }, 'unscoped'],
    [{ DSH_WSL_USER: '-bad' }, 'stored'],
    [{}, 'stored'],
  ] as const) {
    const dshEnv = { ...source, DSH_SESSION_ID: 'test-shell' }
    const { requests } = startShell({ stdout: '', stderr: '' }, cwd, false, dshEnv)
    const { argv, env } = requests[0]!
    assert.deepEqual(argv.slice(1, 5), ['-d', 'Debian', '-u', user])
    assert.equal(env.DSH_WSL_DISTRO, 'Debian')
    assert.equal(env.DSH_WSL_USER, user)
    assert.equal(env.DSH_SESSION_ID, 'test-shell')
    assert.deepEqual(dshEnv, { ...source, DSH_SESSION_ID: 'test-shell' })
  }
})

test('a background process carries the observed readers the host contract requires', () => {
  // `ShellProcess.observed` is declared **non-optional** by `@deepseek-ai/dsh-shell`, and the host
  // spells out its purpose: independent observers read at their own offsets without stealing bytes
  // from `readOutput`. `dsh-jobs-local@0.2.x` drains a job's ring through exactly these readers and
  // never calls `readOutput`, so an executor that omits them ships an empty `job_output` — issue #56,
  // measured on a real 0.2.0-rc.2 host.
  //
  // The assertion is on the **shape**, so it fails if the field is missing, null, or not a pair of
  // functions; and it is written against the host's type rather than a hand-copied field name, so a
  // rename upstream breaks this loudly instead of quietly.
  const { proc } = startShell({ stdout: '', stderr: '' })
  assert.notEqual(proc.observed, undefined, 'the executor returned a process with no observed readers')
  assert.equal(typeof proc.observed?.stdout?.readFrom, 'function', 'observed.stdout must be an offset reader')
  assert.equal(typeof proc.observed?.stderr?.readFrom, 'function', 'observed.stderr must be an offset reader')
})

test('the observed readers return the real captured bytes, per stream', () => {
  const { proc } = startShell({ stdout: 'OUT-1\n', stderr: 'ERR-1\n' })
  assert.equal(proc.observed?.stdout?.readFrom(0)?.text, 'OUT-1\n')
  assert.equal(proc.observed?.stderr?.readFrom(0)?.text, 'ERR-1\n')
})

test('observed readers do not steal bytes from readOutput, and neither steals from the other', () => {
  // The property that makes `observed` usable **alongside** `readOutput` rather than instead of it:
  // three cursors over two streams. A shared offset would hand the second reader an empty string and
  // the host would record a job that ran and produced nothing — the exact shape of #56.
  const { proc } = startShell({ stdout: 'S\n', stderr: 'E\n' })

  assert.equal(proc.observed?.stdout?.readFrom(0)?.text, 'S\n', 'stdout observer reads its own stream')
  // `readOutput` drains both and prefixes stderr; it must still see everything.
  const viaReadOutput = proc.readOutput()
  assert.match(viaReadOutput.delta, /S/, 'readOutput still sees stdout after an observer read it')
  assert.match(viaReadOutput.delta, /E/, 'readOutput still sees stderr after an observer read it')
  // And the stderr observer is unaffected by the consuming read above.
  assert.equal(proc.observed?.stderr?.readFrom(0)?.text, 'E\n', 'stderr observer keeps its own cursor')
})
