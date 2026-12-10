/**
 * L2, extended: combinations that need a live session to see.
 *
 * L1 measured "a frame works" and "cancel leaves no process" separately; L2-B measured "a killed
 * stdin frame leaks its file". These three ask what happens *after* the trouble:
 *
 *   1. cancel a running frame, then reuse the same session        (cancel × recovery)
 *   2. a timeout, then reuse the same session                    (timeout × recovery)
 *   3. two sessions, each with its own stdin, at the same time    (stdin × concurrency)
 *
 * Usage: node probes/L2-extended.mjs [distro]
 */
import { spawn } from 'node:child_process'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function wsl(args) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const out = []
    child.stdout.on('data', chunk => out.push(chunk))
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString() }))
  })
}

const modeOf = entry => (typeof entry === 'object' && entry !== null ? 'pipe' : (entry ?? 'ignore'))
const host = {
  subprocess: {
    spawn({ argv, cwd, env, stdio }) {
      const modes = [modeOf(stdio?.stdin), modeOf(stdio?.stdout), modeOf(stdio?.stderr)]
      const child = spawn(argv[0], argv.slice(1), { cwd, env, windowsHide: true, stdio: modes })
      return {
        stdin: modes[0] === 'pipe' ? { write: text => child.stdin.write(text), end: () => child.stdin.end() } : undefined,
        stdout: modes[1] === 'pipe' ? child.stdout : undefined,
        stderr: modes[2] === 'pipe' ? child.stderr : undefined,
        done: new Promise(resolve => child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))),
        terminate: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
        kill: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
      }
    },
  },
}

const spec = {
  argv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '--norc', '-i'],
  cwd: process.env.SystemRoot ?? process.cwd(),
  env: { ...process.env },
  graceMs: 2_000,
  bootTimeoutMs: 30_000,
  maxOutputBytes: 64_000,
  sessionToken: 'probe-l2x',
  reaperArgv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '-c'],
  witnessArgv: [],
}

const mod = await import('../src/host/wsl-bash-session.ts')
const stagedCount = async () => (await wsl(['-e', 'bash', '-c', "ls -1 /tmp | grep -c '^dsh-stdin-' || true"])).out.trim()
const withDeadline = (promise, ms, label) => Promise.race([
  promise,
  new Promise(resolve => setTimeout(() => resolve({ timeout: label }), ms)),
])

// ---- 1. cancel, then reuse the same session
{
  const session = new mod.WslBashSession(host, spec)
  await session.start()
  const controller = new AbortController()
  const pending = withDeadline(
    session.run('sleep 20', 20_000, controller.signal).then(value => ({ aborted: value.aborted, timedOut: value.timedOut })).catch(error => ({ error: String(error.message).slice(0, 60) })),
    15_000,
    'run',
  )
  await new Promise(resolve => setTimeout(resolve, 700))
  controller.abort(new Error('probe cancel'))
  const cancelled = await pending
  const after = await withDeadline(
    session.run('echo after-cancel', 15_000).then(value => ({ stdout: String(value.stdout).trim(), exitCode: value.exitCode })).catch(error => ({ error: String(error.message).slice(0, 60) })),
    25_000,
    'reuse',
  )
  await withDeadline(session.dispose(), 8_000, 'dispose')
  say('cancel-then-reuse', { cancelled, after })
}

// ---- 2. a timeout, then reuse
{
  const session = new mod.WslBashSession(host, spec)
  await session.start()
  const slow = await withDeadline(
    session.run('sleep 5; echo never', 800).then(value => ({ timedOut: value.timedOut })).catch(error => ({ error: String(error.message).slice(0, 60) })),
    25_000,
    'run',
  )
  const after = await withDeadline(
    session.run('echo after-timeout', 15_000).then(value => ({ stdout: String(value.stdout).trim() })).catch(error => ({ error: String(error.message).slice(0, 60) })),
    25_000,
    'reuse',
  )
  await withDeadline(session.dispose(), 8_000, 'dispose')
  say('timeout-then-reuse', { slow, after })
}

// ---- 3. two sessions, each with its own stdin, at the same time
{
  const before = await stagedCount()
  const [a, b] = [new mod.WslBashSession(host, spec), new mod.WslBashSession(host, spec)]
  await Promise.all([a.start(), b.start()])
  const [ra, rb] = await Promise.all([
    withDeadline(a.run('cat', 20_000, undefined, false, 'session-A\n').then(value => String(value.stdout).trim()), 25_000, 'a'),
    withDeadline(b.run('cat', 20_000, undefined, false, 'session-B\n').then(value => String(value.stdout).trim()), 25_000, 'b'),
  ])
  const during = await stagedCount()
  await Promise.all([withDeadline(a.dispose(), 8_000, 'a'), withDeadline(b.dispose(), 8_000, 'b')])
  await new Promise(resolve => setTimeout(resolve, 600))
  say('parallel-stdin', { a: ra, b: rb, before, during, after: await stagedCount() })
}

// Pending frame poll loops keep the loop alive; the readings are all in.
process.exit(0)