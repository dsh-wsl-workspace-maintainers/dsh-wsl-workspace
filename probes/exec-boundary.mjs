/**
 * Boundary probe: the one-shot `wsl.exe -d <distro> -e bash -c …` seam.
 *
 * Every case prints one JSON line: what we sent, what came back, and the raw
 * numbers. It is deliberately not an assertion suite: this file exists to
 * *measure the contract*, so a surprising answer is a result, not a failure.
 *
 * Round 2 (2026-12-09): the first round's `pgrep -f "sleep 20"` counted its own
 * wrapper — the pattern sat in the wrapper's own command line. Survivor checks
 * now use `pgrep -x sleep`, and the pattern-matching lesson is kept in
 * `docs/boundary-surface-block.zh.md`.
 *
 * Usage: node probes/exec-boundary.mjs [distro]
 */
import { spawn } from 'node:child_process'

const DISTRO = process.argv[2] ?? 'Ubuntu'

function run(args, { input, timeoutMs, env, cwd } = {}) {
  return new Promise(resolve => {
    const started = Date.now()
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
      ...(cwd === undefined ? {} : { cwd }),
    })
    const out = []
    const err = []
    let killed = false
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      killed = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    if (input === undefined) child.stdin.end()
    else child.stdin.end(input)
    child.on('close', (code, signal) => {
      if (timer !== undefined) clearTimeout(timer)
      resolve({ code, signal, killed, ms: Date.now() - started, stdout: Buffer.concat(out), stderr: Buffer.concat(err) })
    })
    child.on('error', error => {
      if (timer !== undefined) clearTimeout(timer)
      resolve({ code: null, signal: null, killed, ms: Date.now() - started, stdout: Buffer.concat(out), stderr: Buffer.from(String(error)) })
    })
  })
}

const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))
const hex = chunk => chunk.toString('hex').slice(0, 200)

const cases = {
  // argv: does one Windows argv element stay exactly one Linux argv element?
  async argv() {
    const handed = ['a b', '"q"', '$HOME', 'back\\slash', 'trail ', '', '中文', "it's", 'ends\\', '"', 'tab\there']
    const r = await run(['-e', 'bash', '-c', 'printf "[%s]" "$@"', 'sh-literal', ...handed])
    say('argv', { sent: handed, code: r.code, out: r.stdout.toString(), stderr: r.stderr.toString().slice(0, 200) })
  },

  // an LF inside the -c payload: is "one line" a property of bash, or of us?
  async newline() {
    const r = await run(['-e', 'bash', '-c', 'echo one\necho two\nexit 7'])
    say('newline', { code: r.code, out: r.stdout.toString(), lines: r.stdout.toString().split('\n').filter(Boolean).length })
  },

  // stdin: how many bytes survive, and what does each size cost?
  async stdin() {
    for (const size of [32768, 32769, 65536, 262144]) {
      const r = await run(['-e', 'bash', '-c', 'wc -c'], { input: Buffer.alloc(size, 0x61) })
      say('stdin', { size, code: r.code, counted: r.stdout.toString().trim(), ms: r.ms })
    }
  },

  // exit: can a signal death be told apart from the same numeric exit code?
  async exit() {
    for (const script of ['exit 9', 'exit 137', 'exit 1', 'kill -9 $$', 'kill -15 $$', 'kill -2 $$']) {
      const r = await run(['-e', 'bash', '-c', script])
      say('exit', { script, code: r.code, signal: r.signal })
    }
  },

  // output: bytes are not characters; does a NUL survive the pipe?
  async output() {
    const cjk = await run(['-e', 'bash', '-c', 'for i in $(seq 1 1000); do printf 中; done'])
    say('cjk', { chars: cjk.stdout.toString('utf8').length, bytes: cjk.stdout.length, code: cjk.code })
    const nul = await run(['-e', 'bash', '-c', "printf 'a\\0b'"])
    say('nul', { bytes: nul.stdout.length, hex: hex(nul.stdout), code: nul.code })
  },

  // environment: a Windows value reaches Linux only when WSLENV names it
  async env() {
    const bare = await run(['-e', 'bash', '-c', 'printf "[%s]" "$FOO"'], { env: { FOO: 'bar' } })
    const named = await run(['-e', 'bash', '-c', 'printf "[%s]" "$FOO"'], { env: { FOO: 'bar', WSLENV: 'FOO' } })
    const translated = await run(['-e', 'bash', '-c', 'printf "[%s]" "$BAR"'], { env: { BAR: 'C:\\Temp', WSLENV: 'BAR/p' } })
    say('env', { bare: bare.stdout.toString(), named: named.stdout.toString(), translated: translated.stdout.toString() })
  },

  // directory: which spellings does --cd accept, and what does a miss look like?
  async cd() {
    for (const dir of ['/tmp', 'C:\\Windows', '\\\\wsl.localhost\\Ubuntu\\tmp', '/nope', 'C:\\nope']) {
      const r = await run(['--cd', dir, '-e', 'bash', '-c', 'pwd'])
      say('cd', { dir, code: r.code, out: r.stdout.toString().trim(), stderr: r.stderr.toString().trim().slice(0, 160) })
    }
  },

  // timeout: kill the wsl.exe — does the Linux child go with it?
  async timeout() {
    const r = await run(['-e', 'bash', '-c', 'sleep 20; echo done'], { timeoutMs: 1000 })
    const survivors = await run(['-e', 'bash', '-c', 'pgrep -x sleep | wc -l'])
    say('timeout', { killed: r.killed, code: r.code, signal: r.signal, ms: r.ms, out: r.stdout.toString(), survivors: survivors.stdout.toString().trim() })
    const detached = await run(['-e', 'bash', '-c', 'setsid sleep 21 >/dev/null 2>&1 & echo started'], { timeoutMs: 1500 })
    const left = await run(['-e', 'bash', '-c', 'ps -eo comm --no-headers | grep -cw sleep || true'])
    say('timeout-detached', { killed: detached.killed, out: detached.stdout.toString().trim(), survivors: left.stdout.toString().trim() })
    await run(['-e', 'bash', '-c', 'pkill -x sleep || true'])
  },
}

console.log(JSON.stringify({ probe: 'exec-boundary', distro: DISTRO, at: new Date().toISOString() }))
for (const [name, fn] of Object.entries(cases)) {
  try {
    await fn()
  } catch (error) {
    say(name, { error: String(error) })
  }
}