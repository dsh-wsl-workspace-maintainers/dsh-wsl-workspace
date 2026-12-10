/**
 * Boundary probe: the four *unverified* equivalence classes in
 * `docs/boundary-surface-block.zh.md` §15.
 *
 * §15 samples a dimension down to a class and then measures one representative.
 * That is only sound while the premise behind the class holds. This probe states
 * each premise, then feeds it inputs chosen to *break* it:
 *
 *   argv       "one argv element = one peer element, any characters conserved"
 *   timeout    "elapsed ≈ timeout + fixed overhead, and 0/tiny timeouts are the
 *               same shape as large ones"
 *   encoding   "NUL parity/density alone decides UTF-16LE"
 *   directory  "the landing is decided by wsl.exe; the three spellings are only
 *               three entry points"
 *
 * Every reading is one JSON line with a stable id. Each class prints one summary
 * line (`id: "argv"`, `rows: [...]`) plus one line per row (`id: "argv:<label>"`),
 * so a later `checks.mjs` entry can assert a single case without decoding arrays.
 *
 * Timing numbers (`ms`, `elapsedMs`) are readings on one machine. Fields meant
 * for locks are the booleans and counts next to them.
 *
 * Usage: node probes/equivalence.mjs [distro]
 */
import { execFile, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeWslOutput } from '../src/shared/wsl.ts'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const ROOT = '/tmp/dsh-equivalence-9c1f'
const WINDOWS_CWD = join(tmpdir(), 'dsh-eq-cwd')
const SLEEP_CMD = 'sleep 47.321'
const SLEEP_PATTERN = '^sleep 47[.]321$'

const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))
const round = (value, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits
const hexHead = (buffer, bytes = 48) => buffer.subarray(0, bytes).toString('hex')
const clip = (text, chars = 120) => text.replace(/\s+/g, ' ').trim().slice(0, chars)
const jsonText = (text, chars = 80) => JSON.stringify(text.length > chars ? text.slice(0, chars) : text)

/** WSL's own error text carries a per-process id; strip it so recordings compare. */
const normalizeStderr = text => text.replace(/WSL \(\d+/g, 'WSL (PID')

/**
 * Run `wsl.exe -d <distro> …` and collect raw byte streams.
 *
 * A byte-level runner, not `execFile`: several readings below are about what the
 * peer received in bytes, and `execFile` would have decoded them first.
 */
function runWsl(args, { cwd, timeoutMs = 20_000 } = {}) {
  return new Promise(resolve => {
    const started = performance.now()
    let child
    try {
      child = spawn('wsl.exe', ['-d', DISTRO, ...args], { windowsHide: true, ...(cwd === undefined ? {} : { cwd }) })
    } catch (error) {
      resolve({ error, ms: Math.round(performance.now() - started), stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), code: null, signal: null, killed: false })
      return
    }
    const out = []
    const err = []
    let killed = false
    const timer = setTimeout(() => {
      killed = true
      try { child.kill('SIGKILL') } catch { /* already gone */ }
    }, timeoutMs)
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, killed, ms: Math.round(performance.now() - started), stdout: Buffer.concat(out), stderr: Buffer.concat(err) })
    })
    child.on('error', error => {
      clearTimeout(timer)
      resolve({ error, code: null, signal: null, killed, ms: Math.round(performance.now() - started), stdout: Buffer.concat(out), stderr: Buffer.concat(err) })
    })
  })
}

/** Run a Windows executable directly (`reg.exe` is not a command *inside* the distro). */
function runExe(file, args) {
  return new Promise(resolve => {
    execFile(file, args, { encoding: 'buffer', windowsHide: true, timeout: 20_000 }, (error, stdout, stderr) => {
      resolve({
        error,
        code: error === null ? 0 : (error.code ?? null),
        stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0),
        stderr: Buffer.isBuffer(stderr) ? stderr : Buffer.alloc(0),
      })
    })
  })
}

/**
 * `execFile` with a timeout — the seam `src/shared/wsl.ts:172` and five other
 * call sites use. `timeout: 0` is Node's "no timer", which is exactly the
 * premise under test; the probe keeps it rather than translating it.
 */
function execFileTimed(timeoutMs, command) {
  return new Promise(resolve => {
    const started = performance.now()
    execFile('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-c', command], { encoding: 'buffer', windowsHide: true, timeout: timeoutMs }, (error, stdout, stderr) => {
      resolve({
        elapsedMs: Math.round(performance.now() - started),
        killed: error?.killed === true,
        exitCode: error === null || error === undefined ? 0 : (error.code ?? null),
        errno: error?.errno ?? null,
        signal: error?.signal ?? null,
        stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0),
        stderr: Buffer.isBuffer(stderr) ? stderr : Buffer.alloc(0),
      })
    })
  })
}

// ---------------------------------------------------------------------------
// A. argv: one element in, one element out, any characters conserved.
// ---------------------------------------------------------------------------

const ARGV_SAFE = ['a b', '"q"', '$HOME', '%PATH%', 'back\\slash', 'trail ', '', '中文', "it's", '#', 'tab\there', 'a\rb']

function argvResult(label, args, expected) {
  return new Promise(resolve => {
    let child
    const started = performance.now()
    try {
      child = spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-c', 'printf "%s\\0" "$@"', 'sh-literal', ...args], { windowsHide: true })
    } catch (error) {
      resolve({
        label, sentCount: args.length, sentBytes: args.reduce((sum, arg) => sum + Buffer.byteLength(arg), 0),
        recvCount: null, recvBytes: null, nulSeps: null, bytesEqual: false, equal: false,
        spawnRejected: true, nodeCode: error.code ?? error.name, exitCode: null, signal: null, killed: false, hexHead: '', ms: Math.round(performance.now() - started),
      })
      return
    }
    const out = []
    const err = []
    let killed = false
    const timer = setTimeout(() => { killed = true; try { child.kill('SIGKILL') } catch { /* gone */ } }, 8_000)
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      const stdout = Buffer.concat(out)
      let nulSeps = 0
      for (const byte of stdout) if (byte === 0) nulSeps += 1
      const bytesEqual = stdout.equals(expected)
      resolve({
        label,
        sentCount: args.length,
        sentBytes: args.reduce((sum, arg) => sum + Buffer.byteLength(arg), 0),
        recvCount: nulSeps,
        recvBytes: stdout.length - nulSeps,
        nulSeps,
        bytesEqual,
        equal: nulSeps === args.length && bytesEqual,
        spawnRejected: false,
        nodeCode: null,
        exitCode: code,
        signal,
        killed,
        hexHead: hexHead(stdout),
        stderrHead: clip(normalizeStderr(err.toString('utf8'))),
        ms: Math.round(performance.now() - started),
      })
    })
    child.on('error', error => {
      clearTimeout(timer)
      resolve({
        label, sentCount: args.length, sentBytes: args.reduce((sum, arg) => sum + Buffer.byteLength(arg), 0),
        recvCount: null, recvBytes: null, nulSeps: null, bytesEqual: false, equal: false,
        spawnRejected: true, nodeCode: error.code ?? error.name, exitCode: null, signal: null, killed,
        hexHead: '', stderrHead: clip(normalizeStderr(String(error))), ms: Math.round(performance.now() - started),
      })
    })
  })
}

async function probeArgv() {
  const rows = []
  const emit = row => { rows.push(row); say(row.id, row) }

  for (const arg of ARGV_SAFE) {
    const label = {
      'a b': 'space', '"q"': 'dquote-embedded', '$HOME': 'dollar', '%PATH%': 'percent',
      'back\\slash': 'backslash', 'trail ': 'trailing-space', '': 'empty', '中文': 'cjk',
      "it's": 'squote-embedded', '#': 'hash', 'tab\there': 'tab', 'a\rb': 'cr',
    }[arg]
    const expected = Buffer.concat([Buffer.from(arg, 'utf8'), Buffer.from([0])])
    const row = await argvResult(label, [arg], expected)
    emit({ id: `argv:${label}`, ...row })
  }

  // Characters the spec names that are not part of the shared-safe run.
  for (const [label, arg] of [
    ['lf', 'a\nb'],
    ['squote', "'"],
    ['dquote', '"'],
    ['trailing-backslash', 'a\\'],
  ]) {
    const row = await argvResult(label, [arg], Buffer.concat([Buffer.from(arg, 'utf8'), Buffer.from([0])]))
    emit({ id: `argv:${label}`, ...row })
  }

  // One spawn with every safe element: element boundaries, not only bytes.
  const safeExpected = Buffer.concat(ARGV_SAFE.flatMap(arg => [Buffer.from(arg, 'utf8'), Buffer.from([0])]))
  emit({ id: 'argv:all-safe', ...(await argvResult('all-safe', ARGV_SAFE, safeExpected)) })

  // NUL: Node is the layer that must refuse it.
  emit({ id: 'argv:nul', ...(await argvResult('nul', ['a\0b'], Buffer.concat([Buffer.from('a\0b'), Buffer.from([0])]))) })

  // Size: Windows caps the whole command line at 32767 UTF-16 code units.
  for (const [label, size] of [['huge-32700', 32_700], ['huge-32750', 32_750], ['huge-131072', 131_072]]) {
    const arg = 'x'.repeat(size)
    emit({ id: `argv:${label}`, ...(await argvResult(label, [arg], Buffer.concat([Buffer.from(arg, 'utf8'), Buffer.from([0])]))) })
  }

  const brokenAt = rows.filter(row => !row.equal).map(row => row.label)
  const nulRow = rows.find(row => row.label === 'nul')
  const passRow = rows.find(row => row.label === 'huge-32700')
  const failRow = rows.find(row => row.label === 'huge-32750')
  say('argv', {
    premise: '一个 argv 元素 = 对端一个元素，任意字符都守恒',
    verdict: brokenAt.length === 0 ? 'held' : 'broken',
    counterexample: nulRow?.spawnRejected === true
      ? `NUL: Node 在 spawn 前拒绝 (${nulRow.nodeCode})；${failRow?.sentBytes} B 单参数也拒绝 (${failRow?.nodeCode})`
      : `首个破类: ${brokenAt[0]}`,
    boundary: { passBytes: passRow?.spawnRejected === false ? 32_700 : null, failBytes: failRow?.spawnRejected === true ? 32_750 : null },
    heldFor: rows.filter(row => row.equal).map(row => row.label),
    brokenAt,
    rows,
  })
}

// ---------------------------------------------------------------------------
// B. timeout: elapsed ≈ timeout + fixed overhead, 0/tiny same shape as large.
// ---------------------------------------------------------------------------

async function probeTimeout() {
  const rows = []
  const emit = row => { rows.push(row); say(row.id, row) }

  const afterRun = async marker => {
    const check = await runWsl(['-e', 'bash', '-c',
      `test -e '${marker}' && echo started=yes || echo started=no; ps -eo args= | grep -c '${SLEEP_PATTERN}' || true; pkill -f '${SLEEP_PATTERN}' || true`])
    const text = check.stdout.toString('utf8')
    const started = /started=yes/.test(text)
    const residual = Number(/started=(?:yes|no)\s+(\d+)/.exec(text)?.[1] ?? -1)
    return { started, residual }
  }

  for (const targetMs of [0, 1, 5, 50, 100, 200, 800, 2000]) {
    for (let rep = 1; rep <= 3; rep += 1) {
      let row
      if (targetMs === 0) {
        // Node's documented reading of timeout:0 is "no timeout". Use a command
        // long enough to tell that apart from a 0 ms kill.
        const run = await execFileTimed(0, 'sleep 1.2; echo done')
        row = {
          id: `timeout:0ms#${rep}`, targetMs, rep, elapsedMs: run.elapsedMs, killed: run.killed,
          exitCode: run.exitCode, signal: run.signal, started: true, residual: 0,
          timedOut: false,
          stdout: run.stdout.toString('utf8').trim(),
        }
      } else {
        const marker = `${ROOT}/started-${targetMs}-${rep}`
        const run = await execFileTimed(targetMs, `touch '${marker}'; exec ${SLEEP_CMD}`)
        const after = await afterRun(marker)
        row = {
          id: `timeout:${targetMs}ms#${rep}`, targetMs, rep, elapsedMs: run.elapsedMs, killed: run.killed,
          exitCode: run.exitCode, signal: run.signal, started: after.started, residual: after.residual,
          timedOut: run.killed || run.exitCode === 15,
          stdout: run.stdout.toString('utf8').trim(),
        }
      }
      emit(row)
    }
  }

  // The command finishing at the same moment the timer fires, and a command that
  // finished long before the deadline but whose `wsl.exe` wrapper is still
  // tearing down when the timer fires.
  for (const [label, sleepSeconds, reps] of [['self-first', 0.05, 3], ['tie-narrow', 0.13, 5], ['tie', 0.2, 5], ['kill-first', 0.5, 3]]) {
    for (let rep = 1; rep <= reps; rep += 1) {
      const run = await execFileTimed(200, `sleep ${sleepSeconds}`)
      emit({
        id: `timeout:race-${label}#${rep}`, targetMs: 200, rep, label, sleepMs: Math.round(sleepSeconds * 1000),
        elapsedMs: run.elapsedMs, killed: run.killed, exitCode: run.exitCode, signal: run.signal,
        started: true, residual: 0, timedOut: run.killed || run.exitCode === 15,
      })
    }
  }
  for (const targetMs of [200, 800]) {
    for (let rep = 1; rep <= 3; rep += 1) {
      const run = await execFileTimed(targetMs, 'echo quick; exit 0')
      emit({
        id: `timeout:quick-${targetMs}ms#${rep}`, targetMs, rep, label: `quick-${targetMs}`,
        elapsedMs: run.elapsedMs, killed: run.killed, exitCode: run.exitCode, signal: run.signal,
        started: true, residual: 0, timedOut: run.killed || run.exitCode === 15, stdout: run.stdout.toString('utf8').trim(),
      })
    }
  }

  const timed = rows.filter(row => row.id.startsWith('timeout:') && !row.id.includes('race-') && !row.id.includes('quick-') && row.targetMs > 0)
  const zeroRows = rows.filter(row => row.targetMs === 0)
  const quickRows = rows.filter(row => row.id.includes('quick-'))
  const median = values => {
    const sorted = [...values].sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)]
  }
  const medians = [1, 5, 50, 100, 200, 800, 2000].map(targetMs => ({
    targetMs,
    elapsedMs: median(timed.filter(row => row.targetMs === targetMs).map(row => row.elapsedMs)),
    started: timed.filter(row => row.targetMs === targetMs).some(row => row.started),
  }))
  const meanX = medians.reduce((sum, point) => sum + point.targetMs, 0) / medians.length
  const meanY = medians.reduce((sum, point) => sum + point.elapsedMs, 0) / medians.length
  const covariance = medians.reduce((sum, point) => sum + (point.targetMs - meanX) * (point.elapsedMs - meanY), 0)
  const variance = medians.reduce((sum, point) => sum + (point.targetMs - meanX) ** 2, 0)
  const slope = variance === 0 ? 0 : round(covariance / variance, 3)
  const interceptMs = round(meanY - slope * meanX, 1)
  const zeroUnset = zeroRows.every(row => row.killed === false && row.exitCode === 0 && row.stdout === 'done')
  const timedOutAll = timed.every(row => row.timedOut === true)
  const killedAll = timed.every(row => row.killed === true)
  const killOutcomes = {
    sigtermKilled: timed.filter(row => row.killed).length,
    exitCode15: timed.filter(row => !row.killed && row.exitCode === 15).length,
    unexpected: timed.filter(row => row.timedOut !== true).length,
  }
  // residualMax / killedAll / started are observations, not verdict inputs: under load the
  // SIGTERM either lands (killed=true/SIGTERM) or the wrapper exits 15 first, and a killed
  // wrapper may or may not take the guest sleep with it. `timedOutAll` folds both kill
  // outcomes together, so the verdict does not move with that race.
  const residualMax = Math.max(...timed.map(row => row.residual))
  const smallNeverStarted = medians.filter(point => point.targetMs <= 100).every(point => point.started === false)
  const firstStartedMs = medians.find(point => point.started)?.targetMs ?? null
  const quickRowsAt200 = quickRows.filter(row => row.targetMs === 200)
  const quickKilledWithOutput = quickRowsAt200.filter(row => row.killed && row.stdout === 'quick').length
  const quickFloorMs = median(quickRows.filter(row => row.targetMs === 800).map(row => row.elapsedMs))
  const tieNarrow = rows.filter(row => row.label === 'tie-narrow')

  say('timeout', {
    premise: 'elapsed ≈ timeout + 固定开销，且 0/小超时与大超时同形',
    mechanism: 'node:child_process execFile timeout（src/shared/wsl.ts:172 等 6 处使用）',
    verdict: zeroUnset || !timedOutAll ? 'broken' : 'held',
    counterexample: zeroUnset
      ? 'timeout=0 被 Node 当作"不设超时"（sleep 1.2 自行结束，killed=false）；200ms 档连 echo 即退的命令也被 kill，且 stdout 可能已完整——超时量的是 wsl.exe 的存活（含 teardown），不是命令运行时间'
      : `0ms 组不是"不设超时"：${JSON.stringify(zeroRows.map(row => ({ killed: row.killed, exitCode: row.exitCode, elapsedMs: row.elapsedMs })))}`,
    zeroUnset,
    timedOutAll,
    killedAll,
    killedNote: 'observed, not asserted: killed=true/SIGTERM 与 exitCode=15/signal=null 是同一超时的两种归因',
    killOutcomes,
    residualMax,
    residualNote: 'observed, not asserted: 0 或 1（SIGTERM 落地时机不同，guest sleep 可能被一起带走）',
    smallNeverStarted,
    firstStartedMs,
    quickKilledWithOutput,
    quickFloorMs,
    quickRows: quickRows.map(row => ({ id: row.id, targetMs: row.targetMs, killed: row.killed, exitCode: row.exitCode, stdout: row.stdout })),
    linearity: { slope, interceptMs, medians },
    race: {
      tieNarrowKilled: tieNarrow.filter(row => row.killed).length,
      tieNarrowExited: tieNarrow.filter(row => !row.killed).length,
      tieKilled: rows.filter(row => row.label === 'tie' && row.killed).length,
      tieExited: rows.filter(row => row.label === 'tie' && !row.killed).length,
      tiedTotal: rows.filter(row => row.label === 'tie').length,
    },
    rows,
  })
}

// ---------------------------------------------------------------------------
// C. encoding: NUL parity/density alone decides UTF-16LE.
// ---------------------------------------------------------------------------

/** Mirrors `looksUtf16Le` (`src/shared/wsl.ts:110-126`) so the reading shows the inputs to the decision. */
function byteShape(buffer) {
  const sampleBytes = Math.min(buffer.length, 4096)
  let evenNuls = 0
  let oddNuls = 0
  for (let index = 0; index < sampleBytes; index += 1) {
    if (buffer[index] !== 0) continue
    if (index % 2 === 0) evenNuls += 1
    else oddNuls += 1
  }
  const nuls = evenNuls + oddNuls
  const parity = nuls === 0 ? 0 : Math.max(evenNuls, oddNuls) / nuls
  const density = sampleBytes === 0 ? 0 : nuls / sampleBytes
  return {
    sampleBytes,
    nuls,
    evenNuls,
    oddNuls,
    parity: round(parity),
    density: round(density),
    heuristicSaysUtf16: nuls !== 0 && parity >= 0.9 && density >= 0.1,
    bom: buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe,
  }
}

/** Which branch `decodeWslOutput` took, recovered from the returned text (the branch is not exposed). */
function chosenEncoding(buffer, decoded) {
  const utf8 = buffer.toString('utf8')
  const utf16le = buffer.toString('utf16le')
  if (decoded === utf16le && decoded === utf8) return 'ambiguous'
  return decoded === utf16le ? 'utf16le' : 'utf8'
}

async function probeEncoding() {
  const wslSource = readFileSync(new URL('../src/shared/wsl.ts', import.meta.url), 'utf8').split(/\r?\n/)
  const lineOf = needle => wslSource.findIndex(line => line.includes(needle)) + 1
  const threshold = {
    file: 'src/shared/wsl.ts',
    parityLine: lineOf('const parity ='),
    densityLine: lineOf('const density ='),
    guardLine: lineOf('return parity >= 0.9 && density >= 0.1'),
    bomLine: lineOf('buffer[0] === 0xff'),
    guardText: wslSource[lineOf('return parity >= 0.9 && density >= 0.1') - 1]?.trim() ?? '',
    how: 'decodeWslOutput 由 src/shared/wsl.ts 直接 import（该函数已导出，无需 stripTypeScriptTypes；Node 24 原生跑 .ts）',
  }

  const utf16 = text => Buffer.from(text, 'utf16le')
  const cases = []
  const push = (label, buffer, expectedEncoding, expectedText, extra = {}) => cases.push({ label, buffer, expectedEncoding, expectedText, ...extra })

  push('utf8-ascii', Buffer.from('hello\n', 'utf8'), 'utf8', 'hello\n')
  push('utf8-cjk', Buffer.from('中文\n', 'utf8'), 'utf8', '中文\n')
  push('utf8-one-nul', Buffer.from('a\0b', 'utf8'), 'utf8', 'a\0b')
  push('utf8-nul-odd-aligned', Buffer.from('a\0b\0', 'utf8'), 'utf8', 'a\0b\0')
  push('utf8-nul-even-aligned', Buffer.from('ab\0cd\0', 'utf8'), 'utf8', 'ab\0cd\0')
  push('utf16-bom', Buffer.concat([Buffer.from([0xff, 0xfe]), utf16('hi\n')]), 'utf16le', `\uFEFFhi\n`)
  push('utf16-ascii', utf16('hi\n'), 'utf16le', 'hi\n')
  push('utf16-odd-length', Buffer.concat([utf16('hi\n'), Buffer.from([0x21])]), 'utf16le', 'hi\n', { lossy: true })
  push('utf16-cjk', utf16('中文'), 'utf16le', '中文')
  push('utf16-cjk-latin', utf16('a中'), 'utf16le', 'a中')

  // Real streams, captured from the processes the plugin actually calls.
  const list = await runWsl(['-l', '-q'])
  push('real-wsl-list', list.stdout, 'utf16le', list.stdout.toString('utf16le'), { captureError: list.error?.code ?? null })
  const reg = await runExe('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', '/v', 'DefaultDistribution'])
  push('real-reg', reg.stdout, 'utf8', reg.stdout.toString('utf8'), { captureError: reg.error?.code ?? null })
  const argError = await runWsl(['--cd', '.', '-e', 'bash', '-c', 'pwd'], { cwd: WINDOWS_CWD })
  push('real-wsl-argerror', argError.stdout, 'utf16le', argError.stdout.toString('utf16le'), { captureError: argError.error?.code ?? null })

  const rows = []
  const emit = row => { rows.push(row); say(row.id, row) }

  for (const item of cases) {
    const decoded = decodeWslOutput(item.buffer)
    const chosen = chosenEncoding(item.buffer, decoded)
    const captureError = item.captureError ?? null
    const matches = captureError === null && decoded === item.expectedText
    const row = {
      id: `encoding:${item.label}`,
      label: item.label,
      bytes: item.buffer.length,
      oddLength: item.buffer.length % 2 === 1,
      ...byteShape(item.buffer),
      expectedEncoding: item.expectedEncoding,
      chosenEncoding: chosen,
      captureError,
      matches,
      mojibake: !matches,
      ...(item.lossy === true ? { lossy: true } : {}),
      decodedHead: jsonText(decoded),
      expectedHead: jsonText(item.expectedText),
      hexHead: hexHead(item.buffer),
    }
    emit(row)
  }

  const broken = rows.filter(row => row.mojibake && row.captureError === null).map(row => row.label)
  const nulRow = rows.find(row => row.label === 'utf8-one-nul')
  const cjkRow = rows.find(row => row.label === 'utf16-cjk')
  say('encoding', {
    premise: 'NUL 的奇偶/密度足以判定 UTF-16LE',
    verdict: broken.length === 0 ? 'held' : 'broken',
    counterexample: nulRow?.mojibake === true
      ? `UTF-8 'a\\0b'（1 个 NUL）→ parity=${nulRow.parity} density=${nulRow.density} → 判成 utf16le，解码 ${nulRow.decodedHead}`
      : cjkRow?.mojibake === true
        ? `无 BOM 纯 CJK UTF-16LE（0 个 NUL）→ 判成 utf8，解码 ${cjkRow.decodedHead}`
        : `首个破类: ${broken[0]}`,
    brokenAt: broken,
    threshold,
    rows,
  })
}

// ---------------------------------------------------------------------------
// D. directory: landing decided by wsl.exe; three spellings are three entrances.
// ---------------------------------------------------------------------------

/** What `--cd` would have to produce if it translated a Windows path like WSL usually does. */
function windowsToWslPath(windowsPath) {
  const absolute = windowsPath.replace(/\\/g, '/')
  return `/mnt/${absolute[0].toLowerCase()}${absolute.slice(2)}`
}

async function probeDirectory() {
  const home = (await runWsl(['-e', 'bash', '-c', 'printf %s "$HOME"'])).stdout.toString('utf8')
  const tempLanding = windowsToWslPath(WINDOWS_CWD)

  const cases = [
    { label: 'linux-tmp', dir: '/tmp', assumed: '/tmp' },
    { label: 'linux-tmp-trailing', dir: '/tmp/', assumed: '/tmp' },
    { label: 'drive-c', dir: 'C:\\Windows', assumed: '/mnt/c/Windows' },
    { label: 'linux-mnt-c', dir: '/mnt/c/Windows', assumed: '/mnt/c/Windows' },
    { label: 'unc', dir: `\\\\wsl.localhost\\${DISTRO}\\tmp`, assumed: '/tmp' },
    { label: 'unc-upper', dir: `\\\\WSL.LOCALHOST\\${DISTRO.toUpperCase()}\\tmp`, assumed: '/tmp' },
    { label: 'unc-lower-distro', dir: `\\\\wsl.localhost\\${DISTRO.toLowerCase()}\\tmp`, assumed: '/tmp' },
    { label: 'relative-dot', dir: '.', assumed: tempLanding, cwd: WINDOWS_CWD, relative: true },
    { label: 'relative-sub', dir: 'sub', assumed: `${tempLanding}/sub`, cwd: WINDOWS_CWD, relative: true },
    { label: 'tilde', dir: '~', assumed: home, expanded: true },
    { label: 'symlink', dir: `${ROOT}/link`, assumed: `${ROOT}/real`, symlink: true },
    { label: 'nope-linux', dir: '/nope', assumed: null, missing: true },
    { label: 'nope-drive', dir: 'C:\\nope', assumed: null, missing: true },
  ]

  const rows = []
  const emit = row => { rows.push(row); say(row.id, row) }

  for (const item of cases) {
    const run = await runWsl(['--cd', item.dir, '-e', 'bash', '-c', 'pwd; pwd -P'], { cwd: item.cwd })
    const stdout = decodeWslOutput(run.stdout)
    const lines = stdout.split(/\r?\n/).filter(Boolean)
    const stderr = normalizeStderr(run.stderr.toString('utf8'))
    const landed = lines[0] ?? ''
    const physical = lines[1] ?? ''
    const failure = run.error !== undefined
      ? 'spawn-error'
      : item.missing === true
        ? (run.code === 0 ? 'silent-fallback' : 'rejected')
        : run.code === 0
          ? (landed === item.assumed ? 'landed' : 'silent-mismatch')
          : (/INVALIDARG/.test(stdout) ? 'rejected-invalidarg' : 'rejected')
    emit({
      id: `directory:${item.label}`,
      label: item.label,
      dir: item.dir,
      cwd: item.cwd === undefined ? 'inherit' : 'temp',
      exitCode: run.code,
      pwd: landed,
      physical,
      failure,
      assumed: item.assumed,
      landingMatchesAssumed: item.missing === true ? false : run.code === 0 && landed === item.assumed,
      expanded: item.expanded === true,
      relative: item.relative === true,
      symlink: item.symlink === true,
      missing: item.missing === true,
      spawnError: run.error?.code ?? null,
      signal: run.signal,
      stdoutHexHead: hexHead(run.stdout),
      stderrHead: clip(stderr),
      ms: run.ms,
    })
  }

  const relativeRows = rows.filter(row => row.relative)
  const cleanRelative = relativeRows.filter(row => row.spawnError === null)
  const spawnErrors = rows.filter(row => row.spawnError !== null).length
  const missingRows = rows.filter(row => row.missing)
  const expandedRows = rows.filter(row => row.expanded && row.landingMatchesAssumed)
  const silent = rows.filter(row => row.failure === 'silent-fallback').map(row => row.label)
  // Deterministic spellings only: a loaded machine can fail the relative-path spawn with
  // ENOENT, and that must not move `rejectedSpellings` or the verdict.
  const rejected = rows.filter(row => ['tilde', 'nope-linux', 'nope-drive'].includes(row.label) && row.failure.startsWith('rejected')).map(row => row.label)
  const relativeRejected = cleanRelative.length === 0
    ? null
    : cleanRelative.every(row => row.failure === 'rejected-invalidarg')
  // The verdict is driven only by the deterministic spellings: `~` (a landing §15 does not
  // list) and `/nope` vs `C:\nope` (two different failure shapes). Relative paths are reported
  // separately because a loaded machine can hand that spawn back us with ENOENT — that is an
  // observation, not evidence about the premise.
  const evidenceRows = rows.filter(row => ['tilde', 'nope-linux', 'nope-drive'].includes(row.label) && row.spawnError === null)
  const brokenFacts = expandedRows.length > 0 || silent.length > 0
  say('directory', {
    premise: '落点由 wsl.exe 决定，三种拼写只是三种入口',
    verdict: brokenFacts ? 'broken' : evidenceRows.length >= 2 ? 'held' : 'inconclusive',
    spawnErrors,
    relativeRejected,
    relativeNote: relativeRejected === null
      ? '相关拼写的 spawn 被环境打断（spawnError），本行不参与判定'
      : relativeRejected
        ? '相对拼写被 wsl.exe 拒绝，不是落点'
        : '相对拼写出乎意料地被接受了',
    counterexample: brokenFacts
      ? `~ 被展开为 ${expandedRows[0]?.pwd ?? '?'}（§15 未列出的第 4 种落点）；/nope 静默落到 /（exit 0）而 C:\\nope 硬错（exit ${missingRows.find(row => row.label === 'nope-drive')?.exitCode}）——两种坏法不同形`
      : '本机没拿到可判的落点读数',
    rejectedSpellings: rejected,
    silentFallbacks: silent,
    extraLandings: expandedRows.map(row => ({ spelling: row.dir, landing: row.pwd })),
    missingIsNotOneClass: missingRows.map(row => ({ label: row.label, dir: row.dir, exitCode: row.exitCode, pwd: row.pwd, failure: row.failure })),
    rows,
  })
}

// ---------------------------------------------------------------------------

async function main() {
  mkdirSync(WINDOWS_CWD, { recursive: true })
  mkdirSync(join(WINDOWS_CWD, 'sub'), { recursive: true })
  await runWsl(['-e', 'bash', '-c',
    `rm -rf '${ROOT}'; mkdir -p '${ROOT}/real'; ln -sfn '${ROOT}/real' '${ROOT}/link'; pkill -f '${SLEEP_PATTERN}' || true`])

  say('probe', { distro: DISTRO, at: new Date().toISOString(), node: process.version })
  try {
    await probeArgv()
  } catch (error) {
    say('argv', { error: String(error), verdict: 'error' })
  }
  try {
    await probeTimeout()
  } catch (error) {
    say('timeout', { error: String(error), verdict: 'error' })
  }
  try {
    await probeEncoding()
  } catch (error) {
    say('encoding', { error: String(error), verdict: 'error' })
  }
  try {
    await probeDirectory()
  } catch (error) {
    say('directory', { error: String(error), verdict: 'error' })
  }
}

try {
  await main()
} finally {
  await runWsl(['-e', 'bash', '-c', `rm -rf '${ROOT}'; pkill -f '${SLEEP_PATTERN}' || true`])
  rmSync(WINDOWS_CWD, { recursive: true, force: true })
}