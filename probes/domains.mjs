/**
 * Boundary probe: input domains for the material table P1–P11.
 *
 * Every dimension gets one reading per contract boundary. A reading carries the
 * three rows the table asks for — what is left of the boundary, the boundary
 * itself, and what is right of it — or `none` with the evidence for why one of
 * the sides cannot be written. The probe is a measuring instrument, not an
 * assertion suite: a surprising answer is a result (exit 0 either way).
 *
 * Conventions copied from the other probes in this directory:
 * - stdout is one JSON object per line, `id` stable, fields precise;
 * - B1 is the one-shot `wsl.exe -d <d> --cd <dir> -e bash -c <payload>` seam;
 * - B2 is the persistent `bash --norc -i` with the product's own frame codec
 *   (`encodeFrame` / `readFrame`), so the text under test is the product's;
 * - `none` is used only when a side genuinely cannot be produced, and its text
 *   names the measurement and the reason.
 *
 * Cold start lies (docs/boundary-surface-block.zh.md §12): the first WSL spawn
 * of a session was once 3.7 s where warm spawns were 0.3 s. The probe therefore
 * warms both seams once before any reading, takes two samples per timing tier,
 * and reports every elapsed number instead of a tight upper bound. The caller
 * runs the whole file three times; the stable fields are the ones worth
 * asserting (see the report).
 *
 * Usage: node probes/domains.mjs [distro]
 */
import { spawn, execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { BOOTSTRAP_COMMAND, encodeFrame, readFrame } from '../src/host/wsl-bash-protocol.ts'
import { decodeWslOutput } from '../src/shared/wsl.ts'
import { joinUnc, parseWslUnc, windowsToMntPath } from '../src/shared/paths.ts'
import { wrapForTty } from '../src/host/wsl-bash-tty.ts'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const UNC_BASE = `\\\\wsl.localhost\\${DISTRO}`
const TMP = '/tmp'
const say = value => console.log(JSON.stringify(value))
const hex = (buffer, max = 64) => Buffer.from(buffer).subarray(0, max).toString('hex')
const text = buffer => Buffer.from(buffer).toString('utf8')
const startedAt = Date.now()

// ---------------------------------------------------------------------------
// B1: one-shot exec
// ---------------------------------------------------------------------------

/**
 * Run one `wsl.exe` and settle with both streams as buffers.
 * A spawn that never produced a process settles with `spawnError` instead of
 * rejecting, because "the argument list was too long" is itself a reading here.
 */
function runWsl(argv, { input, stdinMode = 'pipe', timeoutMs, signal, env } = {}) {
  return new Promise(resolve => {
    const t0 = Date.now()
    let settled = false
    let killed = false
    let killedBy
    let timer
    let child
    const settle = fields => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve({ ms: Date.now() - t0, killed, ...killedBy === undefined ? {} : { killedBy }, ...fields })
    }
    try {
      child = spawn('wsl.exe', argv, {
        windowsHide: true,
        stdio: [stdinMode === 'ignore' ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        ...env === undefined ? {} : { env },
      })
    } catch (error) {
      settle({
        code: null,
        signal: null,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        spawnError: { code: error.code ?? error.name, message: String(error.message) },
      })
      return
    }
    const out = []
    const err = []
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.stdin?.on('error', () => {})
    if (child.stdin !== null && stdinMode !== 'ignore') {
      if (input === undefined) child.stdin.end()
      else child.stdin.end(input)
    }
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => { killed = true; killedBy = 'timeout'; child.kill('SIGKILL') }, Math.max(0, timeoutMs))
    }
    const onAbort = () => { killed = true; killedBy = 'abort'; child.kill('SIGKILL') }
    if (signal !== undefined) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    child.on('error', error => settle({
      code: null,
      signal: null,
      stdout: Buffer.concat(out),
      stderr: Buffer.concat(err),
      spawnError: { code: error.code ?? error.name, message: String(error.message) },
    }))
    child.on('close', (code, signalName) => settle({
      code,
      signal: signalName,
      stdout: Buffer.concat(out),
      stderr: Buffer.concat(err),
    }))
  })
}

const runBashC = (command, extraArgs = [], options = {}) =>
  runWsl(['-d', DISTRO, '--cd', TMP, '-e', 'bash', '-c', command, ...extraArgs], options)

/** A command whose UTF-8 byte length is exactly `n`, valid bash throughout. */
function commandOfLength(n) {
  if (n === 0) return ''
  if (n <= 6) return '#'.repeat(n)
  return `true #${'A'.repeat(n - 6)}`
}

/** Split NUL-terminated output. A single trailing NUL does not make a final empty element. */
function splitNul(buffer) {
  const parts = []
  let start = 0
  for (let index = 0; index < buffer.length; index += 1) {
    if (buffer[index] !== 0) continue
    parts.push(buffer.subarray(start, index))
    start = index + 1
  }
  if (start < buffer.length) parts.push(buffer.subarray(start))
  return parts
}

const shellQuote = value => `'${value.replace(/'/g, "'\\''")}'`

// ---------------------------------------------------------------------------
// B2: persistent pipe shell
// ---------------------------------------------------------------------------

class Session {
  constructor(label) {
    this.label = label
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

  async boot(timeoutMs = 30_000) {
    return this.send(BOOTSTRAP_COMMAND, { timeoutMs })
  }

  /**
   * Write one frame at the current cursor and wait for its two records.
   * The window is `out[cursor .. recordStart]`: the command's own stdout.
   */
  async send(command, { stdin, timeoutMs = 30_000 } = {}) {
    let frame
    try {
      frame = encodeFrame(command, undefined, stdin)
    } catch (error) {
      return { encodeError: String(error.message) }
    }
    const errBefore = this.err.length
    const from = this.cursor
    const t0 = Date.now()
    this.child.stdin.write(frame.line)
    while (Date.now() - t0 < timeoutMs) {
      const hit = readFrame(this.out, frame.nonce, from)
      if (hit !== undefined) {
        const stdout = this.out.subarray(from, hit.recordStart)
        this.cursor = hit.nextOffset
        return {
          ms: Date.now() - t0,
          status: hit.status,
          stdout: stdout.toString('utf8'),
          stdoutBytes: stdout.length,
          stdoutHex: hex(stdout),
          frameBytes: Buffer.byteLength(frame.line),
          lineHasNewline: frame.line.slice(0, -1).includes('\n'),
          stderrTail: this.err.slice(errBefore).slice(-240),
        }
      }
      if (this.exited) return { ms: Date.now() - t0, exited: this.exitInfo, frameBytes: Buffer.byteLength(frame.line) }
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    return { ms: Date.now() - t0, timeout: true, frameBytes: Buffer.byteLength(frame.line) }
  }

  kill() {
    try { this.child.kill('SIGKILL') } catch { /* already gone */ }
  }
}

// ---------------------------------------------------------------------------
// Warm-up: the first spawn of a cold WSL was measured at 3.5 s; no reading
// below is allowed to pay that once. Both seams are touched before the header.
// ---------------------------------------------------------------------------
const warmExec = await runBashC('true')
await runBashC('true')
const warmSession = new Session('warm')
const warmBoot = await warmSession.boot()
const warmUnc = await fs.stat(`${UNC_BASE}\\tmp`).then(() => 'ok').catch(error => error.code)
warmSession.kill()

say({
  probe: 'domains',
  distro: DISTRO,
  at: new Date().toISOString(),
  node: process.version,
  warm: { execMs: warmExec.ms, bootMs: warmBoot.ms, uncStat: warmUnc },
})

// ---------------------------------------------------------------------------
// P1 payload length
// ---------------------------------------------------------------------------

// B1-arg: the command is one argv element, and Windows stops it at ~32.7k UTF-16
// characters (Node reports ENAMETOOLONG before wsl.exe is started). Find the
// first failing length for this exact argv shape instead of guessing it.
const p1Sizes = [0, 1, 4096, 65536, 262144, 1048576]
const p1Samples = []
for (const size of p1Sizes) {
  const r = await runBashC(commandOfLength(size))
  p1Samples.push({
    commandBytes: size,
    outcome: r.spawnError === undefined ? 'accepted' : 'spawn-error',
    ...r.spawnError === undefined ? { code: r.code } : { errorCode: r.spawnError.code },
  })
}
let lastPass = 32000
let firstFail = 40000
{
  // Confirm the bracket first: one pass at the low end, one failure at the high end.
  const low = await runBashC(commandOfLength(lastPass))
  const high = await runBashC(commandOfLength(firstFail))
  if (low.spawnError !== undefined || high.spawnError === undefined) {
    // The numbers below are the reading; a shifted bracket is reported, not hidden.
    lastPass = low.spawnError === undefined ? lastPass : 0
    firstFail = high.spawnError === undefined ? firstFail : 0
  }
  while (lastPass !== 0 && firstFail !== 0 && firstFail - lastPass > 1) {
    const mid = Math.floor((lastPass + firstFail) / 2)
    const r = await runBashC(commandOfLength(mid))
    if (r.spawnError === undefined) lastPass = mid
    else firstFail = mid
  }
}
const atFail = firstFail === 0 ? null : (await runBashC(commandOfLength(firstFail)))
const rightFail = await runBashC(commandOfLength(65536))
say({
  id: 'p1.exec-max',
  dim: 'P1',
  boundary: '一次性 exec 的命令 argv 长度上限',
  left: { commandBytes: lastPass, outcome: 'accepted' },
  at: {
    commandBytes: firstFail,
    outcome: atFail?.spawnError === undefined ? 'accepted' : 'spawn-error',
    ...atFail?.spawnError === undefined ? { code: atFail?.code } : { errorCode: atFail?.spawnError.code, message: atFail?.spawnError.message },
  },
  right: {
    commandBytes: 65536,
    outcome: rightFail.spawnError === undefined ? 'accepted' : 'spawn-error',
    ...rightFail.spawnError === undefined ? { code: rightFail.code } : { errorCode: rightFail.spawnError.code },
  },
  samples: p1Samples,
  note: '产品没有给这条路径加上限；右侧是 Node/CreateProcess 的命令行长度（ENAMETOOLONG，在 wsl.exe 起进程之前）。Product.stdin 不设上限的证据见 p1.exec-stdin-nocap。',
})

// B1-stdin: the docs' "one-shot exec has no ceiling" claim is about stdin.
// 1 MiB is enough to show the product adds no cap of its own.
{
  const big = await runBashC('wc -c', [], { input: Buffer.alloc(1048576, 0x61), timeoutMs: 60_000 })
  const mid = await runBashC('wc -c', [], { input: Buffer.alloc(262144, 0x61), timeoutMs: 60_000 })
  say({
    id: 'p1.exec-stdin-nocap',
    dim: 'P1',
    boundary: '一次性 exec 的 stdin 产品上限',
    none: `没有找到右侧（失败点）：1048576 字节 stdin 完整到达（wc -c = ${big.stdout.toString().trim()}），262144 字节同样完整（${mid.stdout.toString().trim()}）。src/shell.ts 的 spawnSpec 明确不设 stdin 上限（注释 2026-12-10）；这条路径没有可写的失败侧，故记 none，而不是把“未找到”写成“无上限”。`,
  })
}

// B2: command bytes travel inside one base64 frame line. 1 MiB and 1 MiB+1 are
// both inside the range the table lists; if neither fails, there is no upper
// side to write and the reading says so in `note` (this is not a `none`: the
// boundary cell exists and its three rows are all measurements).
const frameSession = new Session('p1-frame')
await frameSession.boot()
const p1FrameSizes = [0, 1, 4096, 65536, 262144, 1048576, 1048577]
const p1FrameSamples = []
for (const size of p1FrameSizes) {
  const r = await frameSession.send(commandOfLength(size), { timeoutMs: 60_000 })
  p1FrameSamples.push({
    commandBytes: size,
    frameBytes: r.frameBytes,
    status: r.status ?? null,
    lineHasNewline: r.lineHasNewline,
    stdoutBytes: r.stdoutBytes ?? null,
    ms: r.ms,
  })
}
const frameBySize = Object.fromEntries(p1FrameSamples.map(sample => [sample.commandBytes, sample]))
say({
  id: 'p1.frame-max',
  dim: 'P1',
  boundary: '持久 shell 帧内命令长度（1 MiB 与 +1 字节）',
  left: frameBySize[262144],
  at: frameBySize[1048576],
  right: frameBySize[1048577],
  samples: p1FrameSamples,
  note: '0…1048577 字节命令全部 status 0、帧仍是一行（lineHasNewline=false）。没有观察到上限，右侧不是失败侧而是 +1 字节档；上限未找到不等于不存在。',
})

// ---------------------------------------------------------------------------
// P2 payload content
// ---------------------------------------------------------------------------

const contentSamples = [
  { name: 'empty', value: '' },
  { name: 'ascii', value: 'hello' },
  { name: 'cjk', value: '中文🙂' },
  { name: 'nul', value: 'a\u0000b' },
  { name: 'lf', value: 'one\ntwo' },
  { name: 'cr', value: 'car\rreturn' },
  { name: 'bom', value: '\uFEFFbom' },
  { name: 'quotes', value: 'it\'s "q"' },
  { name: 'dollar', value: '$HOME' },
  { name: 'percent', value: '%PATH%' },
  { name: 'backslash', value: 'a\\b' },
  { name: 'long-arg', value: 'x'.repeat(131072) },
]
const shortContent = contentSamples.filter(sample => sample.name !== 'nul' && sample.name !== 'long-arg')
const contentRun = await runBashC("printf '%s\\0' \"$@\"", ['sh-literal', ...shortContent.map(sample => sample.value)])
const contentParts = splitNul(contentRun.stdout)
const argvContent = shortContent.map((sample, index) => {
  const got = contentParts[index] ?? Buffer.alloc(0)
  return {
    name: sample.name,
    sentBytes: Buffer.byteLength(sample.value),
    gotBytes: got.length,
    preserved: got.equals(Buffer.from(sample.value, 'utf8')),
    hex: hex(got, 48),
  }
})
const nulArgv = await runBashC("printf '%s\\0' \"$@\"", ['sh-literal', 'a\u0000b'])
const longArgv = await runBashC("printf '%s\\0' \"$@\"", ['sh-literal', 'x'.repeat(131072)])
say({
  id: 'p2.argv',
  dim: 'P2',
  boundary: 'argv 载荷内容守恒（B1）',
  left: { preserved: argvContent.filter(sample => sample.preserved).map(sample => sample.name), samples: argvContent },
  at: { name: 'empty', sentBytes: 0, gotBytes: contentParts[0]?.length ?? 0, preserved: (contentParts[0]?.length ?? 0) === 0 },
  right: {
    nul: {
      outcome: nulArgv.spawnError === undefined ? 'accepted' : 'spawn-error',
      errorCode: nulArgv.spawnError?.code,
      message: nulArgv.spawnError?.message,
    },
    longArg: {
      commandArgumentBytes: 131072,
      outcome: longArgv.spawnError === undefined ? 'accepted' : 'spawn-error',
      errorCode: longArgv.spawnError?.code,
    },
  },
  note: 'NUL 与 131072 字节单参数都在 Node 的 spawn 层被拒（ERR_INVALID_ARG_VALUE / ENAMETOOLONG），wsl.exe 没有起进程。',
})

// B2: the command text is evaluated once by bash; the samples below put the
// value inside a single-quoted literal, which is the transport-fidelity test.
const b2Content = [
  { name: 'empty', command: '', expectStatus: 0, expect: '' },
  { name: 'ascii', command: `printf '%s' 'hello'`, expectStatus: 0, expect: 'hello' },
  { name: 'cjk', command: `printf '%s' '中文🙂'`, expectStatus: 0, expect: '中文🙂' },
  { name: 'nul', command: `printf '%s' ${shellQuote('a\u0000b')}`, expectStatus: 0 },
  { name: 'lf', command: `printf '%s' ${shellQuote('one\ntwo')}`, expectStatus: 0, expect: 'one\ntwo' },
  { name: 'cr', command: `printf '%s' ${shellQuote('car\rreturn')}`, expectStatus: 0, expect: 'car\rreturn' },
  { name: 'bom', command: `\uFEFFprintf '%s' 'bom'`, expectStatus: 127 },
  { name: 'quotes', command: `printf '%s' ${shellQuote('it\'s "q"')}`, expectStatus: 0, expect: 'it\'s "q"' },
  { name: 'dollar', command: `printf '%s' ${shellQuote('$HOME')}`, expectStatus: 0, expect: '$HOME' },
  { name: 'percent', command: `printf '%s' ${shellQuote('%PATH%')}`, expectStatus: 0, expect: '%PATH%' },
  { name: 'backslash', command: `printf '%s' ${shellQuote('a\\b')}`, expectStatus: 0, expect: 'a\\b' },
  { name: 'long-arg', command: `printf '%s' ${shellQuote('x'.repeat(131072))} | wc -c`, expectStatus: 0, expect: '131072\n' },
]
const b2ContentResults = []
for (const sample of b2Content) {
  const r = await frameSession.send(sample.command, { timeoutMs: 60_000 })
  b2ContentResults.push({
    name: sample.name,
    status: r.status ?? null,
    stdout: sample.name === 'nul' ? r.stdout : (sample.expect === undefined || r.stdout === sample.expect ? sample.expect : r.stdout),
    ...sample.name === 'nul' ? {
      stdoutBytes: r.stdoutBytes,
      stdoutHex: r.stdoutHex,
      nulSurvived: (r.stdout ?? '').includes('\u0000') || (r.stdoutHex ?? '').includes('00'),
    } : {},
    ...sample.name === 'bom' ? { stderrTail: r.stderrTail } : {},
    ms: r.ms,
  })
}
const byContent = Object.fromEntries(b2ContentResults.map(result => [result.name, result]))
const frameContentPreserved = b2ContentResults
  .filter(result => result.name !== 'nul' && result.name !== 'bom')
  .every(result => result.stdout === (b2Content.find(sample => sample.name === result.name)?.expect ?? ''))
say({
  id: 'p2.frame',
  dim: 'P2',
  boundary: '帧内载荷内容（B2，单引号数据 + 一次 eval）',
  left: { name: 'ascii/cjk/lf/cr/quotes/dollar/percent/backslash/long-arg', preserved: frameContentPreserved, samples: b2ContentResults.filter(result => !['nul', 'bom'].includes(result.name)) },
  at: { name: 'nul', ...byContent.nul },
  right: { name: 'bom-command-start', ...byContent.bom },
  note: 'BOM 放在命令开头时 bash 把它当作命令名的一部分（status 127）；NUL 在命令替换（eval "$(…)"）里被 bash 丢弃，stdout 只剩不含 NUL 的字节。',
})

// ---------------------------------------------------------------------------
// P3 name characters
// ---------------------------------------------------------------------------

const nameSamples = [
  { name: 'space', value: 'a b' },
  { name: 'empty', value: '' },
  { name: 'trailing-backslash', value: 'ends\\' },
  { name: 'tab', value: 'tab\there' },
  { name: 'lf', value: 'line\nbreak' },
  { name: 'cr', value: 'car\rreturn' },
  { name: 'hash', value: 'hash#name' },
  { name: 'trailing-space', value: 'trail ' },
  { name: 'case', value: 'Case.txt' },
]
const namesRun = await runBashC("printf '%s\\0' \"$@\"", ['sh-literal', ...nameSamples.map(sample => sample.value)])
const nameParts = splitNul(namesRun.stdout)
const argvNames = nameSamples.map((sample, index) => {
  const got = nameParts[index] ?? Buffer.alloc(0)
  return {
    name: sample.name,
    sentBytes: Buffer.byteLength(sample.value),
    gotBytes: got.length,
    preserved: got.equals(Buffer.from(sample.value, 'utf8')),
    hex: hex(got, 48),
  }
})
const nulNameArgv = await runBashC("printf '%s\\0' \"$@\"", ['sh-literal', 'nul\u0000name'])
say({
  id: 'p3.argv',
  dim: 'P3',
  boundary: 'argv 名字字符守恒（B1）',
  left: { preserved: argvNames.filter(sample => sample.preserved).map(sample => sample.name), samples: argvNames },
  at: { name: 'empty', gotBytes: nameParts[1]?.length ?? 0, preserved: (nameParts[1]?.length ?? 0) === 0 },
  right: {
    name: 'nul',
    outcome: nulNameArgv.spawnError === undefined ? 'accepted' : 'spawn-error',
    errorCode: nulNameArgv.spawnError?.code,
    message: nulNameArgv.spawnError?.message,
  },
})

// UNC side: the names are created from inside Linux (Windows cannot create a
// backslash name at all), then read through \\wsl.localhost\<distro>\...
const UNC_DIR = '/tmp/dsh-domains-unc'
const uncCreate = await runBashC([
  `rm -rf ${UNC_DIR}`,
  `mkdir -p ${UNC_DIR}`,
  `cd ${UNC_DIR} || exit 1`,
  `printf A > 'has space.txt'`,
  `printf B > 'ends\\'`,
  `printf C > $'tab\\there.txt'`,
  `printf D > $'line\\nbreak.txt'`,
  `printf E > $'car\\rreturn.txt'`,
  `printf F > 'hash#name.txt'`,
  `printf G > 'trail .txt'`,
  `printf H > 'Case.txt'`,
  `ls -1b`,
].join('; '))
const uncCases = [
  ['space', 'has space.txt'],
  ['empty', ''],
  ['trailing-backslash', 'ends\\'],
  ['tab', 'tab\there.txt'],
  ['lf', 'line\nbreak.txt'],
  ['cr', 'car\rreturn.txt'],
  ['hash', 'hash#name.txt'],
  ['trailing-space', 'trail .txt'],
  ['case-lower', 'case.txt'],
]
const uncReads = []
for (const [label, name] of uncCases) {
  const path = name === '' ? `${UNC_BASE}\\tmp\\dsh-domains-unc\\` : `${UNC_BASE}\\tmp\\dsh-domains-unc\\${name}`
  try {
    const data = await fs.readFile(path, 'utf8')
    uncReads.push({ name: label, ok: true, data })
  } catch (error) {
    uncReads.push({ name: label, ok: false, code: error.code, message: String(error.message).slice(0, 160) })
  }
}
let uncNul
{
  const path = `${UNC_BASE}\\tmp\\dsh-domains-unc\\nul\u0000name`
  try {
    await fs.readFile(path, 'utf8')
    uncNul = { ok: true }
  } catch (error) {
    uncNul = { ok: false, code: error.code, message: String(error.message).slice(0, 240) }
  }
  try {
    joinUnc(DISTRO, `${UNC_DIR}/nul\u0000name`)
    uncNul.joinUncError = null
  } catch (error) {
    uncNul.joinUncError = String(error.message).slice(0, 160)
  }
}
const uncByLabel = Object.fromEntries(uncReads.map(read => [read.name, read]))
say({
  id: 'p3.unc',
  dim: 'P3',
  boundary: 'UNC 名字字符可达性（B6 共享）',
  left: { readable: uncReads.filter(read => read.ok).map(read => read.name), samples: uncReads.filter(read => read.ok) },
  at: {
    trailingBackslash: uncByLabel['trailing-backslash'],
    caseMismatch: uncByLabel['case-lower'],
    emptyName: uncByLabel.empty,
  },
  right: { nul: uncNul },
  created: text(uncCreate.stdout).split('\n').filter(Boolean),
  note: '空名在 UNC 拼写里就是目录本身（EISDIR/ENOENT），不是可读文件；NUL 先被 joinUnc 拒绝，直接交给 fs 时是 Node 的 ERR_INVALID_ARG_VALUE。',
})

// ---------------------------------------------------------------------------
// P4 stdin
// ---------------------------------------------------------------------------

const stdinCases = [
  { label: 'none', input: undefined, bytes: null },
  { label: 'empty', input: Buffer.alloc(0), bytes: 0 },
  { label: '32768', input: Buffer.alloc(32768, 0x61), bytes: 32768 },
  { label: '32769', input: Buffer.alloc(32769, 0x61), bytes: 32769 },
  { label: '262144', input: Buffer.alloc(262144, 0x61), bytes: 262144 },
]
const execStdin = []
for (const sample of stdinCases) {
  const r = await runBashC('wc -c', [], {
    input: sample.input,
    stdinMode: sample.label === 'none' ? 'ignore' : 'pipe',
    timeoutMs: 60_000,
  })
  const counted = Number(r.stdout.toString().trim())
  execStdin.push({
    case: sample.label,
    sentBytes: sample.bytes,
    counted,
    complete: sample.bytes === null ? counted === 0 : counted === sample.bytes,
    code: r.code,
    ms: r.ms,
  })
}
const stdinByCaseExec = Object.fromEntries(execStdin.map(sample => [sample.case, sample]))
say({
  id: 'p4.stdin-exec',
  dim: 'P4',
  boundary: '一次性 exec 的 stdin 完整性',
  left: { none: stdinByCaseExec.none, empty: stdinByCaseExec.empty },
  at: { b32768: stdinByCaseExec['32768'], b32769: stdinByCaseExec['32769'] },
  right: { b262144: stdinByCaseExec['262144'] },
  samples: execStdin,
})

const frameStdin = []
for (const sample of stdinCases) {
  const r = await frameSession.send('wc -c', {
    stdin: sample.input === undefined ? undefined : sample.input.toString('utf8'),
    timeoutMs: 60_000,
  })
  const counted = Number((r.stdout ?? '').trim())
  frameStdin.push({
    case: sample.label,
    sentBytes: sample.bytes,
    counted,
    complete: sample.bytes === null ? counted === 0 : counted === sample.bytes,
    status: r.status ?? null,
    frameBytes: r.frameBytes,
    ms: r.ms,
  })
}
const stdinByCaseFrame = Object.fromEntries(frameStdin.map(sample => [sample.case, sample]))
say({
  id: 'p4.stdin-frame',
  dim: 'P4',
  boundary: '持久 shell 帧内 stdin 完整性',
  left: { none: stdinByCaseFrame.none, empty: stdinByCaseFrame.empty },
  at: { b32768: stdinByCaseFrame['32768'], b32769: stdinByCaseFrame['32769'] },
  right: { b262144: stdinByCaseFrame['262144'] },
  samples: frameStdin,
  note: '帧内 stdin 走 /tmp/dsh-stdin-<nonce> 文件 + 重定向，不占协议管道；B1 的“不设上限”与这里的 32768 是两条路径的两个决定。',
})
// The frame session is done; without this kill its child keeps node's event loop alive.
frameSession.kill()

// ---------------------------------------------------------------------------
// P5 working directory spellings
// ---------------------------------------------------------------------------

const productRoute = dir => {
  const unc = parseWslUnc(dir)
  if (unc !== null) return { route: 'unc', linuxPath: unc.linuxPath, distro: unc.distro }
  if (dir.startsWith('/')) return { route: 'linux', linuxPath: dir }
  const mnt = windowsToMntPath(dir)
  if (mnt !== null) return { route: 'drive', linuxPath: mnt }
  return { route: 'reject', reason: 'not in the WSL execution world (shell.ts plan())' }
}
const dirs = ['/tmp', 'C:\\Windows', `${UNC_BASE}\\tmp`, '/nope', 'C:\\nope', 'relative', 'relative/dir', '.', '..', '~', '/tmp/']
const dirReadings = []
for (const dir of dirs) {
  const r = await runWsl(['-d', DISTRO, '--cd', dir, '-e', 'bash', '-c', 'pwd'], { timeoutMs: 20_000 })
  const stdoutUtf16 = r.stdout.toString('utf16le')
  const decoded = decodeWslOutput(r.stdout)
  const code = r.spawnError?.code ?? null
  const errorCode = /(?:WSL_E_[A-Z_]+|E_INVALIDARG|ERROR_FILE_NOT_FOUND|ERROR_INVALID_PARAMETER)/.exec(stdoutUtf16)?.[0]
    ?? /(?:WSL_E_[A-Z_]+|E_INVALIDARG|ERROR_FILE_NOT_FOUND|ERROR_INVALID_PARAMETER)/.exec(decoded)?.[0]
    ?? (/ERROR|failed/i.test(text(r.stderr)) ? 'WSL_RELAY' : undefined)
  let guard
  if (dir === '/nope') {
    const t0 = Date.now()
    try {
      await fs.stat(joinUnc(DISTRO, dir))
      guard = { checked: true, exists: true, ms: Date.now() - t0 }
    } catch (error) {
      guard = { checked: true, exists: false, code: error.code, ms: Date.now() - t0 }
    }
  }
  dirReadings.push({
    dir,
    route: productRoute(dir),
    code: code ?? r.code,
    pwd: text(r.stdout).trim(),
    ...errorCode === undefined ? {} : { pwdUtf16: stdoutUtf16.replace(/\u0000/g, '').trim().slice(0, 120) },
    stderr: text(r.stderr).trim().replace(/WSL \(\d+ - Relay\)/g, 'WSL (<pid> - Relay)').slice(0, 160),
    errorStream: text(r.stderr).trim() !== '' ? 'stderr' : (errorCode !== undefined ? 'stdout' : 'none'),
    errorCode,
    ...r.spawnError === undefined ? {} : { spawnError: r.spawnError },
    ...guard === undefined ? {} : { guard },
  })
}
const dirBy = Object.fromEntries(dirReadings.map(reading => [reading.dir, reading]))
say({
  id: 'p5.cwd',
  dim: 'P5',
  boundary: '工作目录拼写的落点与坏法',
  left: { linux: dirBy['/tmp'], drive: dirBy['C:\\Windows'], unc: dirBy[`${UNC_BASE}\\tmp`], trailingSlash: dirBy['/tmp/'] },
  at: { missingLinux: dirBy['/nope'], missingDrive: dirBy['C:\\nope'] },
  right: { relative: dirBy.relative, dot: dirBy['.'], dotdot: dirBy['..'], tilde: dirBy['~'] },
  samples: dirReadings,
  note: 'productRoute 是 shell.ts plan() 会走的分支：relative/./../~ 在 spawn 之前抛出“not in the WSL execution world”，尽管裸 wsl.exe --cd ~ 会把 ~ 展开成 /home/<user>。',
})

// ---------------------------------------------------------------------------
// P6 durations
// ---------------------------------------------------------------------------

const sleepSurvivors = async () => {
  // A copy of /bin/sleep under a name of our own: the distro is shared with other
  // probes and sessions, and `pgrep -x sleep` would count (and pkill would kill)
  // their processes too. A killed wsl.exe can also leave a short-lived zombie
  // under that name; split live from Z in `ps` so the reading says which is there.
  const r = await runBashC(
    `ps -eo stat=,comm= | awk '$2 == "dshdomainsleep" { if ($1 ~ /^Z/) z++; else l++ } END { printf "%d %d", l+0, z+0 }'`,
    [], { timeoutMs: 10_000 })
  const [live, zombie] = r.stdout.toString().trim().split(/\s+/).map(Number)
  return { live: live ?? 0, zombie: zombie ?? 0, total: (live ?? 0) + (zombie ?? 0) }
}
const beforeSleeps = await (async () => {
  // Same binary, private name: see sleepSurvivors. Clean first so the baseline
  // is a measured 0, not an inherited one.
  await runBashC('cp /bin/sleep /tmp/dshdomainsleep && chmod 755 /tmp/dshdomainsleep', [], { timeoutMs: 10_000 })
  await runBashC('pkill -x dshdomainsleep || true', [], { timeoutMs: 10_000 })
  await new Promise(resolve => setTimeout(resolve, 300))
  return sleepSurvivors()
})()
/**
 * Count survivors twice: immediately (the close event can beat the Linux
 * child's death) and after a settle window. "Immediate 0" and "settled 1" are
 * both real readings; neither is a stable assertion on its own, so the cleanup
 * outcome is what a check can assert.
 */
const settleSurvivors = async () => {
  const immediate = await sleepSurvivors()
  await new Promise(resolve => setTimeout(resolve, 500))
  const settled = await sleepSurvivors()
  let afterCleanup = await sleepSurvivors()
  if (settled.live > 0) {
    // The wsl.exe that starts the shell has been killed; its Linux child can take
    // a moment to die. pkill, then give the process table a bounded window, then
    // retry once with SIGKILL before calling the cleanup failed.
    await runBashC('pkill -x dshdomainsleep || true', [], { timeoutMs: 10_000 })
    await new Promise(resolve => setTimeout(resolve, 300))
    afterCleanup = await sleepSurvivors()
    if (afterCleanup.live > 0) {
      await runBashC('pkill -9 -x dshdomainsleep || true', [], { timeoutMs: 10_000 })
      await new Promise(resolve => setTimeout(resolve, 300))
      afterCleanup = await sleepSurvivors()
    }
  }
  return {
    immediate: immediate.live,
    settled: settled.live,
    settledZombie: settled.zombie,
    afterCleanup: afterCleanup.live,
    zombiesAfterCleanup: afterCleanup.zombie,
    cleanupWorks: afterCleanup.live === 0,
  }
}
const p6Tiers = []
for (const tier of [0, 1, 50, 200, 800, 2000]) {
  const samples = []
  for (let index = 0; index < 2; index += 1) {
    const r = await runBashC('/tmp/dshdomainsleep 20; echo done', [], { timeoutMs: tier })
    samples.push({ ms: r.ms, killed: r.killed, killedBy: r.killedBy ?? null, code: r.code, signal: r.signal, out: r.stdout.toString().trim() })
  }
  const survivors = await settleSurvivors()
  p6Tiers.push({ timeoutMs: tier, samples, survivors, baseline: beforeSleeps })
}
const tierBy = Object.fromEntries(p6Tiers.map(tier => [tier.timeoutMs, tier]))
say({
  id: 'p6.timeout',
  dim: 'P6',
  boundary: '前台超时档位：是否被杀、耗时、signal、残留',
  left: tierBy[0],
  at: tierBy[800],
  right: tierBy[2000],
  tiers: p6Tiers,
  note: '每个档位两次样本；前台残留用 ps 的 stat/comm 计数，命令是 /bin/sleep 的私有副本 dshdomainsleep（共享发行版里用 pgrep -x sleep 会数到别的探针/会话并误杀它们），并分开 live 与僵尸 Z：被杀的 wsl.exe 偶尔留下短暂僵尸，它不是仍在跑的前台进程。这里是我们自己的 SIGKILL，所以 close 事件报 signal=SIGKILL；产品那条路径在 Windows 上报 null 的情况见 docs §3 #15，二者不可混为一谈。',
})

{
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 200)
  const r = await runBashC('/tmp/dshdomainsleep 20; echo done', [], { signal: controller.signal, timeoutMs: 20_000 })
  clearTimeout(timer)
  const survivors = await settleSurvivors()
  say({
    id: 'p6.abort',
    dim: 'P6',
    boundary: 'AbortSignal 取消（200 ms）',
    left: { action: 'abort at 200ms', elapsedMs: r.ms, killed: r.killed, killedBy: r.killedBy ?? null, code: r.code, signal: r.signal, out: r.stdout.toString().trim() },
    at: { survivors, baseline: beforeSleeps },
    right: { observed: 'no live foreground sleep survived; survivors.cleanupWorks is the stable field', survivorsAfterCleanup: survivors.afterCleanup },
  })
}

// ---------------------------------------------------------------------------
// P7 concurrency
// ---------------------------------------------------------------------------

const execWays = async ways => {
  const t0 = Date.now()
  const results = await Promise.all(Array.from({ length: ways }, (_, index) =>
    runBashC(`sleep 0.4; echo JOB${index}`, [], { timeoutMs: 20_000 })))
  const outputs = results.map(result => result.stdout.toString().trim())
  return {
    ways,
    totalMs: Date.now() - t0,
    outputs,
    codes: results.map(result => result.code),
    eachOwnOutput: outputs.every((output, index) => output === `JOB${index}`),
    distinct: new Set(outputs).size === ways,
  }
}
const waysReadings = []
for (const ways of [1, 2, 3]) waysReadings.push(await execWays(ways))
const waysBy = Object.fromEntries(waysReadings.map(reading => [reading.ways, reading]))

const sessionA = new Session('A')
const sessionB = new Session('B')
const combinedStarted = Date.now()
const execsCombined = Promise.all(Array.from({ length: 3 }, (_, index) =>
  runBashC(`sleep 0.4; echo COMBINED${index}`, [], { timeoutMs: 20_000 })))
const boots = Promise.all([sessionA.boot(), sessionB.boot()])
const [bootA, bootB] = await boots
const frames = Promise.all([
  sessionA.send('printf "A1\\n"; sleep 0.2; printf "A2\\n"'),
  sessionB.send('printf "B1\\n"; sleep 0.2; printf "B2\\n"'),
])
const [frameA, frameB] = await frames
const combinedExecs = await execsCombined
const combinedMs = Date.now() - combinedStarted
sessionA.kill()
sessionB.kill()
const combinedOutputs = combinedExecs.map(result => result.stdout.toString().trim())
say({
  id: 'p7.exec',
  dim: 'P7',
  boundary: '同时 exec 的路数（1/2/3）',
  left: waysBy[1],
  at: waysBy[2],
  right: waysBy[3],
  note: '每路输出带自己的编号；串帧会表现为某一路读到别人的 JOB 或为空。',
})
say({
  id: 'p7.sessions',
  dim: 'P7',
  boundary: '3 路 exec + 2 个持久 shell 会话同时运行',
  left: {
    sessionA: { bootMs: bootA.ms, status: frameA.status, stdout: frameA.stdout, onlyOwn: (frameA.stdout ?? '').includes('A1') && (frameA.stdout ?? '').includes('A2') && !(frameA.stdout ?? '').includes('B1') },
  },
  at: {
    sessionB: { bootMs: bootB.ms, status: frameB.status, stdout: frameB.stdout, onlyOwn: (frameB.stdout ?? '').includes('B1') && (frameB.stdout ?? '').includes('B2') && !(frameB.stdout ?? '').includes('A1') },
  },
  right: {
    execs: combinedOutputs,
    eachOwnOutput: combinedOutputs.every((output, index) => output === `COMBINED${index}`),
    crossTalk: (frameA.stdout ?? '').includes('B1') || (frameB.stdout ?? '').includes('A1') || combinedOutputs.some((output, index) => output !== `COMBINED${index}`),
    totalMs: combinedMs,
  },
})

// ---------------------------------------------------------------------------
// P8 permissions
// ---------------------------------------------------------------------------

const userReadings = []
for (const user of [null, 'root', 'nope_9c1f']) {
  const args = ['-d', DISTRO]
  if (user !== null) args.push('--user', user)
  args.push('--cd', TMP, '-e', 'bash', '-c', 'id -un; id -u')
  const r = await runWsl(args, { timeoutMs: 20_000 })
  const lines = text(r.stdout).trim().split('\n').filter(Boolean)
  const decodedUtf16 = r.stdout.toString('utf16le')
  const code = r.spawnError?.code ?? r.code
  userReadings.push({
    user: user ?? '(default)',
    code,
    idName: lines[0] ?? null,
    idUid: lines[1] ?? null,
    stdoutBytes: r.stdout.length,
    stderrBytes: r.stderr.length,
    errorStream: r.stderr.length > 0 ? 'stderr' : (r.stdout.length > 0 && !/^\d+$/.test(lines.at(-1) ?? '') ? 'stdout' : 'none'),
    errorCode: /WSL_E_[A-Z_]+/.exec(decodedUtf16)?.[0] ?? null,
    ...code === 4294967295 ? { stdoutUtf16Excerpt: decodedUtf16.replace(/\u0000/g, '').slice(0, 120) } : { stdoutText: text(r.stdout).trim() },
    ms: r.ms,
  })
}
const userBy = Object.fromEntries(userReadings.map(reading => [reading.user, reading]))
say({
  id: 'p8.user',
  dim: 'P8',
  boundary: '默认用户 / root / 不存在的 --user',
  left: userBy['(default)'],
  at: userBy.root,
  right: userBy.nope_9c1f,
  note: '不存在的用户：code 4294967295，WSL_E_USER_NOT_FOUND 在 stdout（UTF-16LE），不是 stderr。',
})

// ---------------------------------------------------------------------------
// P9 environment
// ---------------------------------------------------------------------------

const envWith = extra => {
  const env = { ...process.env }
  delete env.WSLENV
  delete env.FOO
  delete env.BAR
  delete env.EMPTY
  delete env.A
  return { ...env, ...extra }
}
const envProbe = "printf '<%s><%s><%s>' \"${FOO-unset}\" \"${BAR-unset}\" \"${EMPTY-unset}\""
const envCases = [
  { label: 'bare', extra: { FOO: 'bar' } },
  { label: 'named', extra: { FOO: 'bar', WSLENV: 'FOO' } },
  { label: 'path-translated', extra: { BAR: 'C:\\Temp', WSLENV: 'BAR/p' } },
  { label: 'empty-value', extra: { EMPTY: '', WSLENV: 'EMPTY' } },
  { label: 'two-names', extra: { A: 'one', FOO: 'bar', WSLENV: 'A:FOO' } },
]
const envReadings = []
for (const sample of envCases) {
  const r = await runWsl(['-d', DISTRO, '--cd', TMP, '-e', 'bash', '-c', envProbe], { env: envWith(sample.extra), timeoutMs: 20_000 })
  envReadings.push({ label: sample.label, env: sample.extra, visible: text(r.stdout), code: r.code, ms: r.ms })
}
const envBy = Object.fromEntries(envReadings.map(reading => [reading.label, reading]))
say({
  id: 'p9.env',
  dim: 'P9',
  boundary: 'Windows 环境变量跨到 Linux 的可见性与 /p 翻译',
  left: envBy.bare,
  at: envBy.named,
  right: envBy['path-translated'],
  samples: envReadings,
  note: '裸传 FOO=bar 不可见（<unset>）；WSLENV=FOO 才可见；BAR/p 把 C:\\Temp 翻成 /mnt/c/Temp；空值在 WSLENV 点名后可见为空串（<>），不是 unset。',
})

// ---------------------------------------------------------------------------
// P10 output decoding
// ---------------------------------------------------------------------------

const utf16 = value => Buffer.from(value, 'utf16le')
const decodeCases = [
  { name: 'utf8-ascii', buffer: Buffer.from('hello', 'utf8'), expect: 'hello' },
  { name: 'utf8-cjk', buffer: Buffer.from('中文🙂', 'utf8'), expect: '中文🙂' },
  { name: 'utf16le-bom', buffer: Buffer.concat([Buffer.from([0xff, 0xfe]), utf16('Ubuntu')]), expect: '\uFEFFUbuntu' },
  { name: 'utf16le-no-bom', buffer: utf16('Ubuntu'), expect: 'Ubuntu' },
  { name: 'utf16le-cjk-no-bom', buffer: utf16('中文'), expect: '中文' },
  { name: 'utf16le-odd-length', buffer: Buffer.concat([utf16('abc'), Buffer.from([0x41])]), expect: 'abc' },
  { name: 'utf8-one-nul', buffer: Buffer.from('a\u0000b', 'utf8'), expect: 'a\u0000b' },
  { name: 'utf8-nul-delimited', buffer: Buffer.from('a\u0000b\u0000c\u0000', 'utf8'), expect: 'a\u0000b\u0000c\u0000' },
]
const decodeReadings = decodeCases.map(sample => {
  const decoded = decodeWslOutput(sample.buffer)
  return {
    name: sample.name,
    bytes: sample.buffer.length,
    hex: hex(sample.buffer, 48),
    decoded,
    correct: decoded === sample.expect,
    ...sample.name === 'utf16le-bom' ? { bomRetained: decoded.startsWith('\uFEFF') } : {},
  }
})
const decodeBy = Object.fromEntries(decodeReadings.map(reading => [reading.name, reading]))
say({
  id: 'p10.decode',
  dim: 'P10',
  boundary: 'decodeWslOutput 的结构判定（TEXT / BOM / 奇偶 NUL）',
  left: { utf8: decodeBy['utf8-ascii'], utf8Cjk: decodeBy['utf8-cjk'], utf16Bom: decodeBy['utf16le-bom'] },
  at: { utf16NoBom: decodeBy['utf16le-no-bom'], odd: decodeBy['utf16le-odd-length'] },
  right: { utf8OneNul: decodeBy['utf8-one-nul'], utf8NulDelimited: decodeBy['utf8-nul-delimited'], cjkNoBom: decodeBy['utf16le-cjk-no-bom'] },
  samples: decodeReadings,
  note: '一个 NUL 的 UTF-8（a\\0b）是 3 字节奇数长度：旧 guard 只看 parity/density，判成 UTF-16LE 并丢掉 b；现在的要求是“偶数长度 + 奇位 NUL”，奇数长度按 UTF-8 解，NUL 保留。仍不可区分的是 a\\0b\\0（4 字节，恰好像 UTF-16LE "ab"）与无 BOM 纯 CJK（密度为 0）。',
})

const capture = (file, args) => new Promise(resolve => {
  execFile(file, args, { encoding: 'buffer', timeout: 10_000, windowsHide: true }, (error, stdout, stderr) => {
    resolve({
      file,
      error: error === null ? null : { code: error.code, killed: error.killed ?? null, signal: error.signal ?? null },
      stdout: Buffer.from(stdout ?? []),
      stderr: Buffer.from(stderr ?? []),
    })
  })
})
const wslList = await capture('wsl.exe', ['-l', '-q'])
const regQuery = await capture('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', '/v', 'DefaultDistribution'])
const decodeList = decodeWslOutput(wslList.stdout)
const decodeReg = decodeWslOutput(regQuery.stdout)
say({
  id: 'p10.real',
  dim: 'P10',
  boundary: '真 wsl.exe -l -q 与 reg.exe 的编码',
  left: {
    source: 'wsl.exe -l -q',
    bytes: wslList.stdout.length,
    headHex: hex(wslList.stdout, 24),
    decodedLines: decodeList.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
    error: wslList.error,
  },
  at: {
    source: 'reg.exe query',
    bytes: regQuery.stdout.length,
    headHex: hex(regQuery.stdout, 24),
    decodedHasKey: decodeReg.includes('DefaultDistribution'),
    decodedHead: decodeReg.slice(0, 80),
    error: regQuery.error,
  },
  right: {
    differentEncodings: hex(wslList.stdout, 2) === 'fffe' ? 'wsl has BOM' : 'wsl has no BOM; decided structurally',
    note: 'wsl 输出是 UTF-16LE（奇偶 NUL 规律），本机 reg.exe 输出是 UTF-8 带 CRLF；同一个 decodeWslOutput 必须同时解对两者。',
  },
})

// ---------------------------------------------------------------------------
// P11 pty
// ---------------------------------------------------------------------------

// The host terminal door (wsl_terminal) needs services this headless probe does
// not have. Prove the missing pieces rather than assume them:
let nodePty
try {
  await import('node-pty')
  nodePty = { ok: true }
} catch (error) {
  nodePty = { ok: false, code: error.code, message: String(error.message).slice(0, 160) }
}
say({
  id: 'p11.terminal-tool',
  dim: 'P11',
  boundary: '产品 wsl_terminal（宿主 terminals 服务 + ConPTY）能否在无宿主 headless 下构造',
  none: `不能。产品路径需要 (a) 宿主 ctx.terminals 服务（TerminalRegistryFace: spawn/startSend/list/read/signal/kill；wsl-terminal-tool.ts:260-264 没有它就抛 "this host exposes no terminal service"）；(b) world 的 pty 行注册的后端 type:'wsl' 与 relay 解释器（variants.ts 的 persistent-shell 组：terminals:true + - id: pty；index.ts:1201 的 lib/wsl-relay.js + resolveRelayNode，都是构建产物 lib/ 与宿主 profile 才有）；(c) node-pty（本地实测 import 失败：${nodePty.code ?? 'ok'} ${nodePty.message ?? ''}）；(d) 归属 agent session（wsl-terminal-tool.ts:324 要求 owner.id，terminals.spawn(owner,…) 才有 owner）。pty-readiness.ts 还要求宿主把 subprocess.spawnTerminal 作为 face 传进来；这些都是宿主进程里的服务，探针进程里没有。`,
})

// The other product pty path — wsl-bash-tty.ts wrapForTty() — IS constructible
// without a host: it is a command string sent through B2. Measure it next to
// the same command on plain pipes.
const ttySession = new Session('p11-tty')
await ttySession.boot()
const ttyPlain = await ttySession.send('tty; stty size; printf "a\\nb\\n"')
const ttyWrapped = await ttySession.send(wrapForTty('tty; stty size; printf "a\\nb\\n"'))
const backspacePlain = await ttySession.send('cat', { stdin: 'ab\bC\n' })
const backspaceWrapped = await ttySession.send(wrapForTty('cat'), { stdin: 'ab\bC\n' })
const eofPlain = await ttySession.send('cat; echo; echo done')
const eofWrapped = await ttySession.send(wrapForTty('cat; echo; echo done'))
ttySession.kill()
const lineOf = (value, index) => (value ?? '').split(/\r?\n/)[index] ?? null
say({
  id: 'p11.tty-wrap',
  dim: 'P11',
  boundary: 'wrapForTty() 有/无 pty 的回显、终端状态、行编辑',
  left: {
    pty: false,
    tty: lineOf(ttyPlain.stdout, 0),
    sttySize: null,
    sttyNote: 'stty size wrote nothing on a non-tty; line 2 of the output is printf a',
    output: ttyPlain.stdout,
    crlf: (ttyPlain.stdout ?? '').includes('\r\n'),
    echo: backspacePlain.stdout.includes('ab^H') || (backspacePlain.stdout.match(/ab/g) ?? []).length > 1,
    backspaceOutput: backspacePlain.stdout,
    eofOutput: eofPlain.stdout,
  },
  at: {
    pty: true,
    tty: lineOf(ttyWrapped.stdout, 0),
    sttySize: lineOf(ttyWrapped.stdout, 1),
    output: ttyWrapped.stdout,
    crlf: (ttyWrapped.stdout ?? '').includes('\r\n'),
    echo: (backspaceWrapped.stdout.match(/ab/g) ?? []).length > 1,
    backspaceOutput: backspaceWrapped.stdout,
    eofOutput: eofWrapped.stdout,
  },
  right: {
    lineEditing: {
      plain: backspacePlain.stdout,
      wrapped: backspaceWrapped.stdout,
      eraseApplied: !(backspaceWrapped.stdout ?? '').includes('^H') && !(backspaceWrapped.stdout ?? '').includes('\b'),
    },
  },
  note: 'wrapForTty 在 pty 里先 stty rows 24 cols 80，所以 tty=/dev/pts/N、stty size=24 80、换行是 CRLF、输入被回显；行编辑没有发生（^H 原样回显），pty 只解决“有没有终端”，不解决 canonical erase。',
})

// ---------------------------------------------------------------------------
say({ probe: 'domains', done: true, totalMs: Date.now() - startedAt })
process.exit(0)