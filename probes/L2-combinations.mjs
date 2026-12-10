/**
 * L2 combination probe: pairs of dimensions that L1 measured one at a time.
 *
 * Each case is a combination that no single-cell probe could see:
 *   A. a frame cancelled mid-flight, then a new session used        (frame × cancel)
 *   B. a stdin-bearing frame cancelled mid-command                  (stdin × cancel → temp file?)
 *   C. two frames in flight, then the client killed                 (frame × frame × kill)
 *   D. an oversized body from a non-loopback address                (route: which check wins)
 *   E. a timeout and a caller abort in the same tick                (deadline fusion)
 *
 * Usage: node probes/L2-combinations.mjs [distro]
 */
import { spawn } from 'node:child_process'
import { BOOTSTRAP_COMMAND, encodeFrame, readFrame } from '../src/host/wsl-bash-protocol.ts'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function wsl(args, { input } = {}) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const out = []
    const err = []
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    child.stdin.end(input)
    child.on('close', (code, signal) => resolve({ code, signal, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }))
  })
}

/** A frame-speaking session with a handle the probe can kill. */
class Session {
  constructor() {
    this.out = Buffer.alloc(0)
    this.cursor = 0
    this.child = spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '--norc', '-i'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.child.stdout.on('data', chunk => { this.out = Buffer.concat([this.out, chunk]) })
    this.child.stderr.on('data', () => {})
  }

  start(command, opts = {}) {
    const frame = encodeFrame(command, undefined, opts.stdin)
    this.child.stdin.write(frame.line)
    return frame
  }

  async wait(nonce, ms = 15_000) {
    const started = Date.now()
    while (Date.now() - started < ms) {
      const hit = readFrame(this.out, nonce, this.cursor)
      if (hit !== undefined) {
        const stdout = this.out.subarray(this.cursor, hit.recordStart).toString()
        this.cursor = hit.nextOffset
        return { status: hit.status, stdout, ms: Date.now() - started }
      }
      await new Promise(r => setTimeout(r, 20))
    }
    return { timeout: true, ms: Date.now() - started }
  }

  kill() { try { this.child.kill('SIGKILL') } catch { /* gone */ } }
}

const sleep = ms => new Promise(r => setTimeout(r, ms))
const tempFiles = async () => (await wsl(['-e', 'bash', '-c', "ls -1 /tmp | grep -c '^tmp\\.' || true"])).out.trim()

// ---------------------------------------------------------------- A
{
  const session = new Session()
  const boot = session.start(BOOTSTRAP_COMMAND)
  await session.wait(boot.nonce, 30_000)
  const long = session.start('sleep 30')
  await sleep(500)
  session.kill()
  await sleep(300)
  // A fresh session must be unaffected by the killed one.
  const fresh = new Session()
  const boot2 = fresh.start(BOOTSTRAP_COMMAND)
  const boot2Result = await fresh.wait(boot2.nonce, 30_000)
  const echo = fresh.start('echo recovered')
  const echoResult = await fresh.wait(echo.nonce)
  fresh.kill()
  say('A-frame-then-cancel', {
    killedFrame: long.nonce.slice(0, 8),
    freshBootstrap: boot2Result.status ?? 'timeout',
    freshEcho: echoResult.stdout?.trim() ?? 'timeout',
  })
}

// ---------------------------------------------------------------- B
{
  const before = await tempFiles()
  const session = new Session()
  const boot = session.start(BOOTSTRAP_COMMAND)
  await session.wait(boot.nonce, 30_000)
  const frame = session.start('cat; sleep 30', { stdin: 'secret-payload-9c1f\n' })
  await sleep(700)
  session.kill()
  await sleep(500)
  const after = await tempFiles()
  say('B-stdin-then-cancel', { tempFilesBefore: before, tempFilesAfter: after, leaked: before !== after })
}

// ---------------------------------------------------------------- C
{
  const session = new Session()
  const boot = session.start(BOOTSTRAP_COMMAND)
  await session.wait(boot.nonce, 30_000)
  const first = session.start('sleep 25')
  const second = session.start('sleep 25')
  await sleep(400)
  session.kill()
  await sleep(800)
  const survivors = (await wsl(['-e', 'bash', '-c', 'ps -eo comm --no-headers | grep -cw sleep || true'])).out.trim()
  say('C-two-frames-then-kill', { first: first.nonce.slice(0, 8), second: second.nonce.slice(0, 8), survivors })
}

// ---------------------------------------------------------------- D
{
  const { readFileSync } = await import('node:fs')
  const { stripTypeScriptTypes } = await import('node:module')
  const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
  const balanced = (text, from) => {
    const open = text.indexOf('{', from)
    let depth = 0
    for (let i = open; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1
      else if (text[i] === '}') { depth -= 1; if (depth === 0) return text.slice(from, i + 1) }
    }
    return ''
  }
  const declaration = name => balanced(source, source.search(new RegExp(`(?:async )?function ${name}\\(`)))
  const handlerAt = source.indexOf('handler: async (req, res) => {')
  const tsSource = [
    /const MAX_BODY_BYTES = [^\n]+/.exec(source)[0],
    /const LOOPBACK_HOSTNAMES = [^\n]+/.exec(source)[0],
    declaration('hostNameOf'), declaration('isLoopback'), declaration('isLoopbackHost'), declaration('json'), declaration('readBody'),
    `const handler = ${balanced(source, handlerAt).replace(/^handler: /, '')};`,
    'globalThis.__h = handler;',
  ].join('\n')
  new Function('dispatch', 'messageOf', stripTypeScriptTypes(tsSource, { mode: 'strip' }))(
    async () => { throw new Error('dispatch must not be reached') },
    error => (error instanceof Error ? error.message : String(error)),
  )
  const handler = globalThis.__h
  const body = JSON.stringify({ method: 'describe', params: { pad: 'x'.repeat(2 * 1024 * 1024) } })
  const res = { status: null, writeHead(s) { this.status = s }, end() {} }
  await handler({
    method: 'POST',
    headers: { host: 'evil.example.com', 'content-type': 'application/json' },
    socket: { remoteAddress: '10.0.0.7' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(body) },
  }, res)
  say('D-route-order', { status: res.status, note: 'oversized body + non-loopback: which check decides' })
}

// ---------------------------------------------------------------- E
{
  const controller = new AbortController()
  const d = deadline(controller.signal, 50, 'WSL_BASH_TIMEOUT')
  // Read `.signal` immediately (the product's shape), then race the two causes.
  await sleep(50)
  controller.abort(new Error('caller cancelled at the same tick'))
  await sleep(20)
  const timedOut = timeoutOf(d.signal, 'WSL_BASH_TIMEOUT') !== undefined
  say('E-fusion', { aborted: d.signal.aborted, timedOut, abortedFlag: d.signal.aborted && !timedOut, reason: d.signal.reason?.constructor?.name ?? null })
  d[Symbol.dispose]()
}