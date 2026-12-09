/**
 * Boundary probe: the cells the first pass left open and that are cheap to close.
 *
 * stdin that the command never reads · two concurrent execs · two frames back to back ·
 * `--user` in all three shapes · a UNC working directory · a PATH without System32 · the
 * distribution-name guard.
 *
 * Usage: node probes/gaps.mjs [distro]
 */
import { spawn, execFile } from 'node:child_process'
import { BOOTSTRAP_COMMAND, encodeFrame, readFrame } from '../src/host/wsl-bash-protocol.ts'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function run(args, { input, timeoutMs = 30_000, env } = {}) {
  return new Promise(resolve => {
    const started = Date.now()
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(env === undefined ? {} : { env }),
    })
    const out = []
    const err = []
    let killed = false
    const timer = timeoutMs === 0 ? undefined : setTimeout(() => { killed = true; child.kill('SIGKILL') }, timeoutMs)
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    if (input === undefined) child.stdin.end()
    else child.stdin.end(input)
    child.on('close', (code, signal) => {
      if (timer !== undefined) clearTimeout(timer)
      resolve({ code, signal, killed, ms: Date.now() - started, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() })
    })
  })
}

// 1. A command that never reads its stdin, with 256 kB queued.
const unread = await run(['-e', 'bash', '-c', 'true'], { input: Buffer.alloc(262144, 0x61) })
say('stdin-unread', { code: unread.code, ms: unread.ms, killed: unread.killed })

// 2. Two execs at once: do they see each other's bytes?
const started = Date.now()
const [one, two] = await Promise.all([
  run(['-e', 'bash', '-c', 'sleep 0.4; echo A']),
  run(['-e', 'bash', '-c', 'sleep 0.4; echo B']),
])
say('concurrent-exec', { a: one.out.trim(), b: two.out.trim(), aCode: one.code, bCode: two.code, ms: Date.now() - started })

// 3. Two frames written back to back, before the first is read.
const session = spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '--norc', '-i'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
let buf = Buffer.alloc(0)
session.stdout.on('data', chunk => { buf = Buffer.concat([buf, chunk]) })
const boot = encodeFrame(BOOTSTRAP_COMMAND)
session.stdin.write(boot.line)
await new Promise(r => setTimeout(r, 1500))
let cursor = 0
const first = readFrame(buf, boot.nonce)
if (first !== undefined) cursor = first.nextOffset
const f1 = encodeFrame('echo one')
const f2 = encodeFrame('echo two')
session.stdin.write(f1.line)
session.stdin.write(f2.line)
const wait = async (nonce, from, ms) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const hit = readFrame(buf, nonce, from)
    if (hit !== undefined) return hit
    await new Promise(r => setTimeout(r, 20))
  }
  return undefined
}
const h1 = await wait(f1.nonce, cursor, 8000)
const h2 = h1 === undefined ? undefined : await wait(f2.nonce, h1.nextOffset, 8000)
say('double-frame', {
  first: h1 === undefined ? 'missing' : { status: h1.status, out: buf.subarray(cursor, h1.recordStart).toString() },
  second: h2 === undefined ? 'missing' : { status: h2.status, out: buf.subarray(h1.nextOffset, h2.recordStart).toString() },
})
session.kill('SIGKILL')

// 4. `--user` in three shapes.
for (const user of ['root', 'nope_9c1f', '']) {
  const args = ['-e', 'bash', '-c', 'id -un; id -u']
  if (user !== '') args.unshift('--user', user)
  const r = await run(args)
  say('user', { user: user || '(default)', code: r.code, out: r.out.trim().split('\n').join(' '), errBytes: r.err.length })
}

// 5. A UNC working directory for the Windows-side process.
const uncCwd = await new Promise(resolve => {
  execFile('wsl.exe', ['-d', DISTRO, '-e', 'echo', 'ok'], { encoding: 'utf8', cwd: `\\\\wsl.localhost\\${DISTRO}\\tmp`, windowsHide: true }, (error, stdout) => {
    resolve({ code: error?.code ?? 0, out: String(stdout).trim() })
  })
})
say('cwd-unc', uncCwd)

// 6. A PATH without System32: does the absolute fallback carry it?
process.env.PATH = ''
process.env.SystemRoot = process.env.SystemRoot ?? 'C:\\Windows'
const { listDistros } = await import('../src/shared/wsl.ts')
try {
  const distros = await listDistros('wsl.exe')
  say('path-fallback', { ok: true, distros })
} catch (error) {
  say('path-fallback', { ok: false, message: String(error.message).slice(0, 80) })
}

// 7. The distribution-name guard, before any spawn.
const { checkWslConnection } = await import('../src/host/wsl-connection.ts')
for (const name of ['../x', 'a b', '', '-d']) {
  try {
    await checkWslConnection(name, '')
    say('distro-guard', { name, threw: false })
  } catch (error) {
    say('distro-guard', { name, threw: true, message: String(error.message).slice(0, 50) })
  }
}