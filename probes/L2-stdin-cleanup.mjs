/**
 * Verification probe: the staged-stdin fix (docs §23 B).
 *
 * Drives a real `WslBashSession` through a delegating subprocess adapter. The adapter honours the
 * caller's `stdio` spec — the session's cleanup spawn passes `ignore` for all three streams, and an
 * open stdin pipe would keep that child from ever reporting `close` (this is what made the first
 * version of this probe hang).
 *
 * Usage: node probes/L2-stdin-cleanup.mjs [distro]
 */
import { spawn } from 'node:child_process'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function wsl(args) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const out = []
    child.stdout.on('data', d => out.push(d))
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString() }))
  })
}

const countStaged = async () => (await wsl(['-e', 'bash', '-c', "ls -1 /tmp | grep -c '^dsh-stdin-' || true"])).out.trim()

/** Turn one stdio entry into a spawn mode. */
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
  sessionToken: 'probe-token-9c1f',
  reaperArgv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '-c'],
  witnessArgv: [],
}

const mod = await import('../src/host/wsl-bash-session.ts')
const withDeadline = (promise, ms, label) => Promise.race([
  promise,
  new Promise(resolve => setTimeout(() => resolve({ timeout: label }), ms)),
])

// ---- 1. a normal stdin call: the shell removes the file, the session forgets it
{
  const before = await countStaged()
  const session = new mod.WslBashSession(host, spec)
  await session.start()
  const run = await withDeadline(session.run('cat', 20_000, undefined, false, 'hello-normal\n'), 25_000, 'run')
  const after = await withDeadline(session.dispose(), 8_000, 'dispose')
  say('normal-stdin', {
    stdout: typeof run.stdout === 'string' ? run.stdout.trim() : null,
    before,
    after: await countStaged(),
    dispose: after?.timeout ?? 'ok',
  })
}

// ---- 2. a stdin call killed mid-command: dispose must remove the staged file
{
  const before = await countStaged()
  const session = new mod.WslBashSession(host, spec)
  await session.start()
  const pending = session.run('cat; sleep 12', 20_000, undefined, false, 'secret-payload\n').catch(error => ({ error: String(error.message) }))
  await new Promise(resolve => setTimeout(resolve, 1_500))
  const during = await countStaged()
  const mode = (await wsl(['-e', 'bash', '-c', "ls -l /tmp/dsh-stdin-* 2>/dev/null | awk '{print $1}' | head -1"])).out.trim()
  const disposed = await withDeadline(session.dispose(), 8_000, 'dispose')
  // dispose waits for its own bounded cleanup; poll a little for a slow spawn to land.
  let after = await countStaged()
  for (let attempt = 0; attempt < 10 && Number(after) > Number(before); attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 300))
    after = await countStaged()
  }
  void pending
  say('killed-stdin', {
    before,
    during,
    modeDuring: mode,
    after,
    dispose: disposed?.timeout ?? 'ok',
    fileExistedDuringCommand: Number(during) > Number(before),
    leaked: Number(after) > Number(before),
  })
}
// The pending frame's poll loop keeps the event loop alive after the readings are printed; the locks
// only care about the readings, so the probe exits once it has said its piece.
process.exit(0)
