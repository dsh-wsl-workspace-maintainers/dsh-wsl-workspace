/**
 * Pairwise boundary combinations on the one-shot exec surface.
 *
 * §30 measures each dimension alone; §31 shows why "each dimension is fine" does not compose.
 * This probe takes the pairs where a real line can fail while both halves are individually green:
 * max command × large stdin, max command × timeout, BOM × stdin, NUL × NUL, env × stdin,
 * multi-line × stdin, and concurrency × cancellation. It is a finite, auditable target — every
 * pair below is named, and the set is deliberately small (not a combinatorial explosion).
 *
 * Usage: node probes/pairwise.mjs [distro]
 */
import { spawn } from 'node:child_process'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

/**
 * One `wsl.exe` spawn with optional stdin, timeout and abort.
 * @returns the exit code/signal, captured output, and whether this call aborted or timed out.
 */
function run(args, { input, timeoutMs = 20_000, signal, env } = {}) {
  return new Promise(resolve => {
    const started = Date.now()
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
      windowsHide: true,
    })
    const out = []
    const err = []
    let aborted = false
    let timedOut = false
    const kill = () => { try { child.kill('SIGKILL') } catch { /* gone */ } }
    const timer = setTimeout(() => { timedOut = true; kill() }, timeoutMs)
    const onAbort = () => { aborted = true; kill() }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('close', (code, sig) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({
        code,
        signal: sig,
        aborted,
        timedOut,
        ms: Date.now() - started,
        out: Buffer.concat(out),
        err: Buffer.concat(err).toString(),
      })
    })
    child.on('error', error => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ code: null, signal: null, aborted, timedOut, ms: Date.now() - started, out: Buffer.alloc(0), err: String(error) })
    })
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

const textOf = result => result.out.toString()

// 1. Biggest argv element + 1 MiB stdin: both were measured alone; together the write can deadlock.
{
  const arg = 'x'.repeat(32_700)
  const result = await run(['-e', 'bash', '-c', 'wc -c', arg], { input: Buffer.alloc(1024 * 1024, 0x61), timeoutMs: 20_000 })
  say('payload-stdin', { code: result.code, stdinCounted: textOf(result).trim(), complete: textOf(result).trim() === '1048576' })
}

// 2/3. Biggest argv element + a timer shorter than startup, and one that lets it finish.
{
  const arg = 'x'.repeat(32_700)
  const early = await run(['-e', 'bash', '-c', 'sleep 0.2; echo done', arg], { timeoutMs: 50 })
  const late = await run(['-e', 'bash', '-c', 'sleep 0.2; echo done', arg], { timeoutMs: 5_000 })
  say('payload-timeout', {
    early: { killed: early.signal === 'SIGKILL' || early.timedOut, output: textOf(early).trim() },
    late: { code: late.code, output: textOf(late).trim() },
  })
}

// 4. BOM at the start of the command + a 256 KiB stdin: the command never runs, the write must not hang.
{
  const result = await run(['-e', 'bash', '-c', '\uFEFFprintf hi'], { input: Buffer.alloc(256 * 1024, 0x61), timeoutMs: 20_000 })
  say('bom-stdin', { code: result.code, hung: result.timedOut, stderrHasNotFound: /not found/i.test(result.err), stdinBytes: 256 * 1024 })
}

// 5. NUL in the command's output + NUL in stdin: neither may truncate the other.
{
  const result = await run(['-e', 'bash', '-c', "printf 'a\\0b' | od -An -tx1; cat | wc -c"], { input: Buffer.from('x\u0000y'), timeoutMs: 20_000 })
  const output = textOf(result)
  say('nul-both', {
    code: result.code,
    stdoutHex: (output.split('\n')[0] ?? '').trim(),
    nulSurvived: /61\s+00\s+62/.test(output),
    stdinCounted: (output.trim().split('\n').at(-1) ?? '').trim(),
  })
}

// 6. A named environment variable + a 256 KiB stdin: env visibility and stdin share the spawn.
{
  const result = await run(['-e', 'bash', '-c', 'printf "%s" "$FOO"; wc -c'], {
    input: Buffer.alloc(256 * 1024, 0x62),
    env: { FOO: 'bar', WSLENV: 'FOO' },
    timeoutMs: 20_000,
  })
  const output = textOf(result)
  say('env-stdin', { code: result.code, envVisible: output.startsWith('bar'), stdinCounted: output.slice(3).trim() })
}

// 7. Multi-line (CR/LF) command + 128 KiB stdin: the script is still one argv element.
{
  const result = await run(['-e', 'bash', '-c', "printf 'one\\ntwo\\n'; wc -c"], { input: Buffer.alloc(128 * 1024, 0x63), timeoutMs: 20_000 })
  const output = textOf(result)
  say('multiline-stdin', { code: result.code, bothLines: output.startsWith('one\ntwo\n'), stdinCounted: output.split('\n').at(-2)?.trim() })
}

// 8. Three concurrent calls, the middle one cancelled: the other two keep their own output.
{
  const controller = new AbortController()
  const settled = Promise.all([
    run(['-e', 'bash', '-c', 'sleep 0.4; echo A'], { timeoutMs: 20_000 }),
    run(['-e', 'bash', '-c', 'sleep 5; echo C'], { timeoutMs: 20_000, signal: controller.signal }),
    run(['-e', 'bash', '-c', 'sleep 0.4; echo B'], { timeoutMs: 20_000 }),
  ])
  setTimeout(() => controller.abort(), 200)
  const [first, middle, third] = await settled
  say('concurrent-cancel', {
    a: textOf(first).trim(),
    b: textOf(third).trim(),
    cancelled: middle.aborted === true && middle.code === null,
    eachOwn: textOf(first).trim() === 'A' && textOf(third).trim() === 'B',
  })
}

// 9. Five concurrent calls, the second and fourth cancelled: beyond the 1/2/3 boundary.
{
  const controller = new AbortController()
  const calls = [
    run(['-e', 'bash', '-c', 'sleep 0.3; echo ONE'], { timeoutMs: 20_000 }),
    run(['-e', 'bash', '-c', 'sleep 5; echo TWO'], { timeoutMs: 20_000, signal: controller.signal }),
    run(['-e', 'bash', '-c', 'sleep 0.3; echo THREE'], { timeoutMs: 20_000 }),
    run(['-e', 'bash', '-c', 'sleep 5; echo FOUR'], { timeoutMs: 20_000, signal: controller.signal }),
    run(['-e', 'bash', '-c', 'sleep 0.3; echo FIVE'], { timeoutMs: 20_000 }),
  ]
  setTimeout(() => controller.abort(), 200)
  const [one, two, three, four, five] = await Promise.all(calls)
  say('concurrent-five', {
    outputs: [one, two, three, four, five].map(result => textOf(result).trim()),
    cancelled: two.aborted === true && four.aborted === true,
    eachOwn: textOf(one).trim() === 'ONE' && textOf(three).trim() === 'THREE' && textOf(five).trim() === 'FIVE',
  })
}