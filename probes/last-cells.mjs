/**
 * Boundary probe: the last three cells that are reachable from outside.
 *
 * B2 #12 (which user does the session run as) · B4 #5 (does execFile pass the environment through
 * WSLENV) · B3 #1 / B1 #7 (does an argv element containing LF survive the hand-off, which is what
 * the session's own short-lived processes rely on).
 *
 * Usage: node probes/last-cells.mjs [distro]
 */
import { spawn, execFile } from 'node:child_process'
import { BOOTSTRAP_COMMAND, encodeFrame, readFrame } from '../src/host/wsl-bash-protocol.ts'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function run(args, { input } = {}) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const out = []
    const err = []
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    child.stdin.end(input)
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }))
  })
}

// B2 #12: a session opened as root must report root.
const session = spawn('wsl.exe', ['-d', DISTRO, '--user', 'root', '-e', 'bash', '--norc', '-i'], {
  windowsHide: true,
  stdio: ['pipe', 'pipe', 'pipe'],
})
let buf = Buffer.alloc(0)
session.stdout.on('data', chunk => { buf = Buffer.concat([buf, chunk]) })
const send = async (command, from = 0, ms = 15_000) => {
  const frame = encodeFrame(command)
  session.stdin.write(frame.line)
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const hit = readFrame(buf, frame.nonce, from)
    if (hit !== undefined) return { hit, from }
    await new Promise(r => setTimeout(r, 20))
  }
  return undefined
}
const boot = await send(BOOTSTRAP_COMMAND)
const who = boot === undefined ? undefined : await send('id -un; id -u', boot.hit.nextOffset)
say('session-user', {
  bootStatus: boot?.hit.status ?? null,
  who: who === undefined ? null : buf.subarray(who.from, who.hit.recordStart).toString().trim().split('\n').join(' '),
})
session.kill('SIGKILL')

// B4 #5: execFile inherits the environment; WSLENV decides what crosses.
const envCase = (extra) => new Promise(resolve => {
  execFile(
    'wsl.exe',
    ['-d', DISTRO, '-e', 'bash', '-c', 'printf "[%s]" "$FOO"'],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, FOO: 'bar', ...extra } },
    (error, stdout) => resolve({ code: error?.code ?? 0, out: String(stdout) }),
  )
})
say('execfile-env', {
  named: (await envCase({ WSLENV: 'FOO' })).out,
  bare: (await envCase({ WSLENV: '' })).out,
})

// B3 #1 / B1 #7: an argv element that contains a real LF.
const lf = await run(['-e', 'bash', '-c', 'printf "[%s]" "$1"', 'sh', 'a\nb'])
say('argv-lf', { code: lf.code, out: JSON.stringify(lf.out), preserved: lf.out === '[a\nb]' })