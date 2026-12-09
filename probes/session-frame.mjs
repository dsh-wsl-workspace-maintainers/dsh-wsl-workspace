/**
 * Boundary probe: the persistent shell (`wsl.exe -e bash --norc -i`) and its frame protocol.
 *
 * B2 in docs/boundary-surface-block.zh.md: one base64 line on stdin, two NUL-delimited records
 * back on stdout, the shell's own echo visible on stderr. Frames are built by the product's own
 * encoder, so what is measured is the product's text against the real shell.
 *
 * Round 2 (2026-12-09): the first version never advanced a cursor, so every reading carried the
 * previous frames' bytes and readFrame could hand back the same record twice. Each send now starts
 * at the offset the previous record ended at.
 *
 * Usage: node probes/session-frame.mjs [distro]
 */
import { spawn } from 'node:child_process'
import { BOOTSTRAP_COMMAND, encodeFrame, readFrame } from '../src/host/wsl-bash-protocol.ts'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

class Session {
  constructor() {
    this.out = Buffer.alloc(0)
    this.cursor = 0
    this.err = ''
    this.exited = false
    this.exitInfo = undefined
    this.child = spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '--norc', '-i'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stdout.on('data', chunk => { this.out = Buffer.concat([this.out, chunk]) })
    this.child.stderr.on('data', chunk => { this.err += chunk.toString('utf8') })
    this.child.on('close', (code, signal) => { this.exited = true; this.exitInfo = { code, signal } })
  }

  /** Write one frame at the current cursor and wait for its two records. */
  async send(command, { stdin, timeoutMs = 20_000 } = {}) {
    const frame = encodeFrame(command, undefined, stdin)
    const errBefore = this.err.length
    const from = this.cursor
    const started = Date.now()
    this.child.stdin.write(frame.line)
    while (Date.now() - started < timeoutMs) {
      const hit = readFrame(this.out, frame.nonce, from)
      if (hit !== undefined) {
        const stdout = this.out.subarray(from, hit.recordStart)
        this.cursor = hit.nextOffset
        const stderr = this.err.slice(errBefore)
        return {
          ms: Date.now() - started,
          status: hit.status,
          stdout: stdout.toString('utf8'),
          stdoutBytes: stdout.length,
          recordBytes: hit.nextOffset - hit.recordStart,
          stateBytes: hit.state.length,
          stderr,
          echoKept: stderr.includes(frame.payload),
          lineBytes: Buffer.byteLength(frame.line),
        }
      }
      if (this.exited) return { ms: Date.now() - started, exited: this.exitInfo, stderr: this.err.slice(errBefore) }
      await new Promise(r => setTimeout(r, 20))
    }
    return { ms: Date.now() - started, timeout: true, stderr: this.err.slice(errBefore) }
  }

  kill() {
    try { this.child.kill('SIGKILL') } catch { /* already gone */ }
  }
}

const session = new Session()

const boot = await session.send(BOOTSTRAP_COMMAND, { timeoutMs: 30_000 })
say('bootstrap', { status: boot.status, ms: boot.ms, stateBytes: boot.stateBytes, recordBytes: boot.recordBytes })

const echo = await session.send('echo hi')
say('echo', { status: echo.status, stdout: echo.stdout, lineBytes: echo.lineBytes, stderrBytes: echo.stderr.length, echoKept: echo.echoKept })

// What shape is the line editor's echo? head/tail, and how many bytes.
say('echo-shape', { bytes: echo.stderr.length, head: echo.stderr.slice(0, 24), tail: JSON.stringify(echo.stderr.slice(-24)) })

const split = await session.send('printf a; printf b >&2')
say('split', { status: split.status, stdout: split.stdout, stderrTail: JSON.stringify(split.stderr.slice(-3)), separate: split.stdout === 'a' && split.stderr.endsWith('b') })

const stdin = await session.send('cat', { stdin: 'hello\nworld\n' })
say('stdin', { status: stdin.status, stdout: stdin.stdout })

const multiline = await session.send('echo one\necho two\nfalse')
say('multiline', { status: multiline.status, stdout: multiline.stdout })

const big = 'x'.repeat(200_000)
const long = await session.send(`printf %s '${big}' | wc -c`, { timeoutMs: 60_000 })
say('long-command', { status: long.status, stdout: String(long.stdout).trim(), lineBytes: long.lineBytes, ms: long.ms })

const cjk = await session.send('for i in $(seq 1 1000); do printf 中; done')
say('cjk', { status: cjk.status, chars: cjk.stdout.length, bytes: cjk.stdoutBytes })

const nul = await session.send("printf 'a\\0b'")
const nulHex = Buffer.from(nul.stdout, 'utf8').toString('hex')
const nulInStdout = nulHex.includes('00')
say('nul', { status: nul.status, stdoutBytes: nul.stdoutBytes, nulSurvived: nulInStdout })

// A command that exits the shell: does anything come back?
const dying = await session.send('exit 3')
say('exit-shell', { status: dying.status ?? null, exited: dying.exited ?? null, timeout: dying.timeout ?? false })

session.kill()