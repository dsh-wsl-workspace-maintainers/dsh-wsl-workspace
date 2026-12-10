/**
 * State accumulation: what a long run leaves behind.
 *
 * 200 sequential frames on one persistent shell, then 20 short-lived sessions. The readings are the
 * things a leak shows up in: staged stdin files in /tmp, the probe process's live handles and RSS,
 * and whether every frame still answers with its own output after the hundredth call.
 *
 * `--long` runs the same loop for 10 minutes (600 s) instead; it is deliberately not part of
 * `run-all` (the suite budget is ~90 s), and its reading is recorded in the docs.
 *
 * Usage: node probes/state-accumulation.mjs [distro] [--runs=200] [--long]
 */
import { spawn } from 'node:child_process'

const DISTRO = process.argv.slice(2).find(value => !value.startsWith('--')) ?? 'Ubuntu'
const RUNS = Number(process.argv.find(value => value.startsWith('--runs='))?.split('=')[1] ?? '200')
const LONG = process.argv.includes('--long')
const DURATION_MS = LONG ? 600_000 : 0
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function wsl(args) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const out = []
    child.stdout.on('data', chunk => out.push(chunk))
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString() }))
  })
}

const countStaged = async () => (await wsl(['-e', 'bash', '-c', "ls -1 /tmp | grep -c '^dsh-stdin-' || true"])).out.trim()
const handles = () => process.getActiveResourcesInfo().length
const rssMb = () => Math.round(process.memoryUsage().rss / 1024 / 1024)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Turn one stdio entry into a spawn mode. */
const modeOf = entry => (typeof entry === 'object' && entry !== null ? 'pipe' : (entry ?? 'ignore'))

const host = {
  subprocess: {
    spawn({ argv, cwd, env, stdio }) {
      const modes = [modeOf(stdio?.stdin), modeOf(stdio?.stdout), modeOf(stdio?.stderr)]
      const child = spawn(argv[0], argv.slice(1), { cwd, env, windowsHide: true, stdio: modes })
      return {
        stdin: modes[0] === 'pipe' ? { write: text => child.stdin.write(text), end: () => child.stdin.end() } : undefined,
        stdout: modes[1] === 'pipe' ? child.stdout : undefined,
        stderr: modes[2] === 'pipe' ? child.stderr : undefined,
        done: new Promise(resolve => child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))),
        terminate: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
        kill: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
      }
    },
  },
}

const spec = {
  argv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '--norc', '-i'],
  cwd: process.env.SystemRoot ?? process.cwd(),
  env: { ...process.env },
  graceMs: 2_000,
  bootTimeoutMs: 30_000,
  maxOutputBytes: 64_000,
  sessionToken: 'state-accum-token-9c1f',
  reaperArgv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '-c'],
  witnessArgv: [],
}

const { WslBashSession } = await import('../src/host/wsl-bash-session.ts')

const stagedBefore = Number(await countStaged())
const handlesBefore = handles()
const rssBefore = rssMb()
const started = Date.now()
let failures = 0
let mismatches = 0
let sampledHandles = handlesBefore

const session = new WslBashSession(host, spec)
await session.start()

if (LONG) {
  // Time-boxed: one frame per second, so the reading spans ten minutes without a 600-run burst.
  let index = 0
  while (Date.now() - started < DURATION_MS) {
    const result = await session.run(`echo long-${index}`, 20_000, undefined, false)
    if (result.exitCode !== 0 || !String(result.stdout ?? '').includes(`long-${index}`)) failures += 1
    index += 1
    await sleep(1_000)
  }
  const handlesDuring = handles()
  await Promise.race([session.dispose(), sleep(10_000)])
  let handlesAfter = handles()
  for (let attempt = 0; attempt < 20 && handlesAfter > handlesBefore + 2; attempt += 1) {
    await sleep(750)
    handlesAfter = handles()
  }
  say('long-run', {
    runs: index,
    failures,
    ms: Date.now() - started,
    rssMbBefore: rssBefore,
    rssMbAfter: rssMb(),
    handlesBefore,
    handlesDuring,
    handlesAfter,
    stagedBefore,
    stagedAfter: Number(await countStaged()),
    handlesBounded: handlesAfter <= handlesBefore + 2,
  })
} else {
  for (let index = 0; index < RUNS; index += 1) {
    const result = await session.run(`printf 'r${index}-%s' ok`, 20_000, undefined, false)
    if (result.exitCode !== 0) failures += 1
    if (!String(result.stdout ?? '').includes(`r${index}-ok`)) mismatches += 1
    if (index === Math.floor(RUNS / 2)) sampledHandles = handles()
  }
  const duringHandles = handles()
  const disposed = await Promise.race([session.dispose(), sleep(10_000).then(() => 'timeout')])
  // Child close events land on later ticks; give them a bounded window to settle.
  let handlesAfter = handles()
  for (let attempt = 0; attempt < 20 && handlesAfter > handlesBefore + 2; attempt += 1) {
    await sleep(750)
    handlesAfter = handles()
  }
  say('many-frames', {
    runs: RUNS,
    failures,
    mismatches,
    ms: Date.now() - started,
    dispose: disposed === 'timeout' ? 'timeout' : 'ok',
    handlesBefore,
    handlesDuring: duringHandles,
    handlesAtHalf: sampledHandles,
    handlesAfter,
    rssMbBefore: rssBefore,
    rssMbAfter: rssMb(),
    stagedBefore,
    stagedAfter: Number(await countStaged()),
    handlesBounded: handlesAfter <= handlesBefore + 2,
    rssBounded: rssMb() - rssBefore <= 64,
  })
}

// Twenty short sessions in sequence: disposal, not the frame loop, is what would leak here.
const sessionHandlesBefore = handles()
let sessionStagedBefore = Number(await countStaged())
let leaked = 0
for (let index = 0; index < 20; index += 1) {
  const short = new WslBashSession(host, spec)
  await short.start()
  const result = await short.run(`echo s${index}`, 20_000, undefined, false)
  if (result.exitCode !== 0) failures += 1
  await Promise.race([short.dispose(), sleep(8_000)])
}
let sessionHandlesAfter = handles()
for (let attempt = 0; attempt < 20 && sessionHandlesAfter > sessionHandlesBefore + 2; attempt += 1) {
  await sleep(750)
  sessionHandlesAfter = handles()
}
const sessionStagedAfter = Number(await countStaged())
leaked = sessionStagedAfter - sessionStagedBefore
say('many-sessions', {
  sessions: 20,
  failures,
  handlesBefore: sessionHandlesBefore,
  handlesAfter: sessionHandlesAfter,
  stagedBefore: sessionStagedBefore,
  stagedAfter: sessionStagedAfter,
  leaked,
  handlesBounded: sessionHandlesAfter <= sessionHandlesBefore + 2,
})

process.exit(0)