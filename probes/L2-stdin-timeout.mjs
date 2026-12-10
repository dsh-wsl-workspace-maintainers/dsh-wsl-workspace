/**
 * L2: a stdin-bearing frame that times out — does the staged file survive?
 *
 * The other half of §23 B. A timeout kills the command, not the shell, so the frame keeps running and
 * its own `rm -f` should still execute; only a killed shell needs the session-side cleanup. This probe
 * pins that boundary so a future change to the timeout path cannot quietly turn a timeout into a leak.
 *
 * Usage: node probes/L2-stdin-timeout.mjs [distro]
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
  sessionToken: 'probe-timeout-9c1f',
  reaperArgv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '-c'],
  witnessArgv: [],
}

const mod = await import('../src/host/wsl-bash-session.ts')
const before = await countStaged()
const session = new mod.WslBashSession(host, spec)
await session.start()
const run = await Promise.race([
  session.run('cat; sleep 30', 1_200, undefined, false, 'secret\n').then(value => ({ timedOut: value.timedOut, aborted: value.aborted, exitCode: value.exitCode })),
  new Promise(resolve => setTimeout(() => resolve({ timeout: true }), 25_000)),
])
say('timeout-run', { ...run, before })
await Promise.race([session.dispose(), new Promise(resolve => setTimeout(resolve, 8_000))])
await new Promise(resolve => setTimeout(resolve, 900))
let after = await countStaged()
for (let attempt = 0; attempt < 8 && Number(after) > Number(before); attempt += 1) {
  await new Promise(resolve => setTimeout(resolve, 300))
  after = await countStaged()
}
say('timeout-cleanup', { before, after, leaked: Number(after) > Number(before) })
// The pending frame's poll loop keeps the event loop alive after the readings are printed; the locks
// only care about the readings, so the probe exits once it has said its piece.
process.exit(0)
