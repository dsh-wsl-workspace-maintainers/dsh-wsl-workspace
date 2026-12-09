/**
 * Boundary probe: cancellation (`AbortSignal`) at the two layers that matter.
 *
 * Layer 1 — the deadline arithmetic this plugin actually imports (`@deepseek-ai/dsh-timeout`):
 * a timeout and a caller abort both surface as `signal.aborted`, and only {@link timeoutOf} can tell
 * them apart. `shell.ts` classifies `timedOut` from that, and everything else as `aborted`.
 *
 * Layer 2 — what a cancelled `wsl.exe` run leaves behind: exit code, partial output, Linux
 * survivors. Layer 2 needs WSL; when it is down the case is reported as skipped, never as a pass.
 *
 * Usage: node probes/cancel.mjs [distro] [--layer1-only]
 */
import { spawn } from 'node:child_process'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const LAYER1_ONLY = process.argv.includes('--layer1-only')
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

// ---------------------------------------------------------------- layer 1

/** Wait for a signal's abort, or time out the wait itself. */
const aborted = (signal, ms = 2_000) => new Promise(resolve => {
  if (signal.aborted) { resolve('already'); return }
  const timer = setTimeout(() => resolve('never'), ms)
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve('aborted') }, { once: true })
})

// 1. Timeout alone: the reason names the capability code.
{
  const d = deadline(undefined, 120, 'WSL_BASH_TIMEOUT')
  const when = await aborted(d.signal)
  say('deadline-timeout', {
    when,
    aborted: d.signal.aborted,
    reason: d.signal.reason?.constructor?.name ?? String(d.signal.reason),
    code: d.signal.reason?.code ?? null,
    classified: timeoutOf(d.signal, 'WSL_BASH_TIMEOUT') !== undefined,
    asOtherCode: timeoutOf(d.signal, 'OTHER') !== undefined,
  })
  d[Symbol.dispose]()
}

// 2. Caller abort alone: no timeout reason, so it must classify as "aborted", not "timedOut".
{
  const upstream = new AbortController()
  const d = deadline(upstream.signal, 5_000, 'WSL_BASH_TIMEOUT')
  upstream.abort(new Error('user cancelled'))
  const when = await aborted(d.signal)
  say('deadline-caller-abort', {
    when,
    reason: d.signal.reason?.message ?? String(d.signal.reason),
    classifiedAsTimeout: timeoutOf(d.signal, 'WSL_BASH_TIMEOUT') !== undefined,
  })
  d[Symbol.dispose]()
}

// 3. Already-aborted upstream: the deadline must not wait.
{
  const upstream = new AbortController()
  upstream.abort(new Error('pre-aborted'))
  const t0 = Date.now()
  const d = deadline(upstream.signal, 5_000, 'WSL_BASH_TIMEOUT')
  const immediate = d.signal.aborted
  say('deadline-pre-aborted', { immediate, ms: Date.now() - t0, classifiedAsTimeout: timeoutOf(d.signal, 'WSL_BASH_TIMEOUT') !== undefined })
  d[Symbol.dispose]()
}

// 4. Both at once: whoever fires first owns the reason; the product maps that to one flag only.
{
  const upstream = new AbortController()
  const d = deadline(upstream.signal, 100, 'WSL_BASH_TIMEOUT')
  await new Promise(r => setTimeout(r, 150))
  const firedFirst = { aborted: d.signal.aborted, reason: d.signal.reason?.constructor?.name ?? null }
  upstream.abort(new Error('late cancel'))
  const timedOut = timeoutOf(d.signal, 'WSL_BASH_TIMEOUT') !== undefined
  say('deadline-both', {
    firedFirst,
    reason: d.signal.reason?.constructor?.name ?? String(d.signal.reason),
    msg: d.signal.reason?.message ?? null,
    timedOut,
    abortedFlagWouldBe: d.signal.aborted && !timedOut,
    note: 'timeout fired first, so a later caller abort is invisible in the two flags',
  })
  d[Symbol.dispose]()
}

// ---------------------------------------------------------------- layer 2

// 5. The same race without touching `.signal` before the abort: this is the shape that reported the
//    caller's reason instead of the timeout's (see docs §20 #4).
{
  const upstream = new AbortController()
  const d = deadline(upstream.signal, 100, 'WSL_BASH_TIMEOUT')
  await new Promise(r => setTimeout(r, 150))
  upstream.abort(new Error('late cancel, no prior read'))
  const timedOut = timeoutOf(d.signal, 'WSL_BASH_TIMEOUT') !== undefined
  say('deadline-both-no-read', { timedOut, reason: d.signal.reason?.constructor?.name ?? null, msg: d.signal.reason?.message ?? null })
  d[Symbol.dispose]()
}

if (LAYER1_ONLY) process.exit(0)

const probe = spawn('wsl.exe', ['-d', DISTRO, '-e', 'echo', 'alive'], { stdio: 'ignore', windowsHide: true })
const up = await new Promise(resolve => {
  probe.on('close', code => resolve(code === 0))
  probe.on('error', () => resolve(false))
})
if (!up) {
  say('wsl', { skipped: true, reason: 'wsl.exe cannot start on this machine right now' })
  process.exit(0)
}

const start = (script, opts = {}) => {
  const child = spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-c', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const out = []
  const err = []
  child.stdout.on('data', d => out.push(d))
  child.stderr.on('data', d => err.push(d))
  return { child, out, err }
}

// 5. Cancel in flight: does the Linux side die with the Windows client, and is partial output kept?
{
  const run = start('echo before; sleep 20; echo after')
  await new Promise(r => setTimeout(r, 800))
  run.child.kill('SIGKILL')
  const code = await new Promise(resolve => run.child.on('close', (c, s) => resolve({ c, s })))
  await new Promise(r => setTimeout(r, 500))
  const survivors = spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-c', 'ps -eo comm --no-headers | grep -cw sleep || true'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  const count = []
  survivors.stdout.on('data', d => count.push(d))
  await new Promise(resolve => survivors.on('close', resolve))
  say('cancel-in-flight', {
    exit: code,
    keptStdout: Buffer.concat(run.out).toString().trim(),
    survivors: Buffer.concat(count).toString().trim(),
  })
}

// 6. Cancel before the command starts: no wsl.exe ever ran, so nothing to kill and nothing to read.
{
  const controller = new AbortController()
  controller.abort(new Error('cancelled before spawn'))
  say('cancel-before-spawn', { alreadyAborted: controller.signal.aborted, note: 'the seam must not spawn; a spawn here is the red sample' })
}

await new Promise(r => setTimeout(r, 200))