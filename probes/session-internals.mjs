/**
 * Boundary probe: the session's own short-lived `wsl.exe` calls (B3).
 *
 * Those four spawns are not reachable from outside the product, but the *text* they run is: the probe
 * text comes from `wsl-bash-starve.ts`, and the reaper text is a template literal in
 * `wsl-bash-session.ts`. This probe imports the first and executes the second straight out of the
 * source file, so what is measured is the shipped text, not a copy that can drift away from it.
 *
 * B3 #1 script shape · #2 working directory · #3 bounded runtime · #4 kills only token-matched
 * processes.
 *
 * Usage: node probes/session-internals.mjs [distro]
 */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseProbe, probeScript, stopScript, PROBE_DONE_SENTINEL } from '../src/host/wsl-bash-starve.ts'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function run(args, { cwd } = {}) {
  return new Promise(resolve => {
    const started = Date.now()
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...(cwd === undefined ? {} : { cwd }),
    })
    const out = []
    const err = []
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    child.on('close', (code, signal) => resolve({
      code,
      signal,
      ms: Date.now() - started,
      out: Buffer.concat(out).toString(),
      err: Buffer.concat(err).toString(),
    }))
    child.on('error', error => resolve({ code: null, error: String(error.message), ms: Date.now() - started, out: '', err: '' }))
  })
}

// A shell with one sleeping child, left running while the probe looks at it.
const tree = run(['-e', 'bash', '-c', 'echo $$; sleep 40 & sleep 40'])
await new Promise(r => setTimeout(r, 700))
const pids = (await run(['-e', 'bash', '-c', 'pgrep -x bash | while read p; do echo "$p $(cat /proc/$p/comm 2>/dev/null)"; done'])).out.trim()
const shellPid = Number(tree.out === '' ? 0 : pids.split('\n').map(l => l.split(' ')[0]).filter(Boolean)[0])

// #1/#3: the probe text is one argv element and finishes inside its own budget.
const text = probeScript(shellPid)
say('probe-script-shape', { bytes: text.length, hasNewline: text.includes('\n') })
const pass1 = await run(['-e', 'bash', '-c', text])
const sample = parseProbe(pass1.out, pass1.ms)
say('probe-pass', {
  code: pass1.code,
  ms: pass1.ms,
  sentinel: pass1.out.includes(PROBE_DONE_SENTINEL),
  rows: sample.rows.length,
  comms: [...new Set(sample.rows.map(r => r.comm))].slice(0, 6),
  errorBytes: pass1.err.length,
})

// #2: what a spawn does when the Windows-side working directory is gone.
const badCwd = await run(['-e', 'true'], { cwd: 'C:\\definitely-not-here-9c1f' })
say('spawn-bad-cwd', { code: badCwd.code, signal: badCwd.signal, error: badCwd.error ?? null, ms: badCwd.ms })

// #4: the reaper text, taken straight out of the source file.
const source = readFileSync(new URL('../src/host/wsl-bash-session.ts', import.meta.url), 'utf8')
const match = /const script = (`[^`]*`)/.exec(source)
if (match === null) {
  say('reaper', { error: 'template literal not found — the source moved' })
} else {
  const token = 'dsh-boundary-token-9c1f'
  const raw = match[1].replace(/\$\{this\.spec\.sessionToken\}/g, '${token}')
  const script = new Function('token', `return ${raw};`)(token)
  await run(['-e', 'bash', '-c', 'pkill -x sleep || true'])
  // A detached process does not survive its launcher here (measured), so the two sleepers are held
  // open by their own `wsl.exe` and killed at the end of this case.
  const hold = (withToken) => spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-c', 'sleep 60'], {
    stdio: 'ignore',
    windowsHide: true,
    env: withToken ? { ...process.env, DSH_WSL_SESSION: token, WSLENV: 'DSH_WSL_SESSION' } : process.env,
  })
  const tainted = hold(true)
  const clean = hold(false)
  await new Promise(r => setTimeout(r, 1200))
  const before = (await run(['-e', 'bash', '-c', 'pgrep -x sleep | wc -l'])).out.trim()
  const reaped = await run(['-e', 'bash', '-c', script])
  const after = (await run(['-e', 'bash', '-c', 'pgrep -x sleep | wc -l'])).out.trim()
  const survivors = await run(['-e', 'bash', '-c', 'for p in $(pgrep -x sleep); do tr "\\0" "\\n" < /proc/$p/environ | grep -c DSH_WSL_SESSION; done | paste -sd, -'])
  say('reaper', {
    before,
    after,
    reported: reaped.out.trim().split('\n').filter(Boolean).slice(-1)[0],
    ms: reaped.ms,
    survivorsCarryToken: survivors.out.trim(),
  })
  try { tainted.kill('SIGKILL') } catch { /* gone */ }
  try { clean.kill('SIGKILL') } catch { /* gone */ }
}

await run(['-e', 'bash', '-c', 'pkill -x sleep || true'])