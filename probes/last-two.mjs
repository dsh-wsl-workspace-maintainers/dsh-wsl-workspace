/**
 * Boundary probe: how big a frame can be, and why.
 *
 * B2 #2 in docs/boundary-surface-block.zh.md. The first attempt at 1 MiB timed out at 60 s — but the
 * probe was not draining stderr, and an interactive bash writes its echo of the frame there. So the
 * question split in two: a frame with stderr drained, and a frame whose echo nobody reads.
 *
 * Usage: node probes/last-two.mjs [distro]
 */
import { spawn } from 'node:child_process'
import { BOOTSTRAP_COMMAND, encodeFrame, readFrame } from '../src/host/wsl-bash-protocol.ts'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

/** Open a session; `drainStderr` decides whether the echo is consumed or left to fill its pipe. */
function open(drainStderr) {
  const child = spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '--norc', '-i'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const state = { child, out: Buffer.alloc(0), err: 0 }
  child.stdout.on('data', chunk => { state.out = Buffer.concat([state.out, chunk]) })
  if (drainStderr) child.stderr.on('data', chunk => { state.err += chunk.length })
  return state
}

async function send(state, command, from = 0, ms = 60_000) {
  const frame = encodeFrame(command)
  const t0 = Date.now()
  state.child.stdin.write(frame.line)
  while (Date.now() - t0 < ms) {
    const hit = readFrame(state.out, frame.nonce, from)
    if (hit !== undefined) return { hit, from, ms: Date.now() - t0, lineBytes: Buffer.byteLength(frame.line) }
    await new Promise(r => setTimeout(r, 20))
  }
  return { timeout: true, lineBytes: Buffer.byteLength(frame.line), ms: Date.now() - t0 }
}

// A: 1 MiB command, stderr drained.
const drained = open(true)
const bootA = await send(drained, BOOTSTRAP_COMMAND)
const a = await send(drained, `printf %s '${'y'.repeat(1_048_576)}' | wc -c`, bootA.hit?.nextOffset ?? 0, 60_000)
say('mib-drained', {
  lineBytes: a.lineBytes,
  ms: a.ms,
  timeout: a.timeout ?? false,
  status: a.hit?.status ?? null,
  out: a.hit === undefined ? null : drained.out.subarray(a.from, a.hit.recordStart).toString().trim(),
  echoBytes: drained.err,
})
drained.child.kill('SIGKILL')

// B: 300 kB command, stderr NOT drained — the echo fills the pipe and the shell stops reading.
const blocked = open(false)
const bootB = await send(blocked, BOOTSTRAP_COMMAND, 0, 30_000)
const b = await send(blocked, `printf %s '${'y'.repeat(300_000)}' | wc -c`, bootB.hit?.nextOffset ?? 0, 20_000)
say('300k-undrained', { lineBytes: b.lineBytes, ms: b.ms, timeout: b.timeout ?? false, status: b.hit?.status ?? null })
blocked.child.kill('SIGKILL')

// C: two execs at once, one killed — does the other finish?
const start = (script) => {
  const child = spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-c', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const out = []
  child.stdout.on('data', d => out.push(d))
  const done = new Promise(resolve => child.on('close', (code, signal) => resolve({ code, signal, out: Buffer.concat(out).toString().trim() })))
  return { child, done }
}
const first = start('sleep 5; echo survived')
const second = start('sleep 0.2; echo other')
await new Promise(r => setTimeout(r, 400))
first.child.kill('SIGKILL')
say('concurrent-kill', { killed: await first.done, other: await second.done })