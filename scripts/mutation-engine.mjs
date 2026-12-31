// The plant / run / revert engine for tests/replay/run.mjs.
//
//   · the tree must be clean before anything is planted (revert is `git checkout --`),
//   · every gate must be green on the clean tree before a single defect is planted — a gate that is
//     red for an environment reason answers "caught" for every mutation,
//   · a plant whose find-string does not match exactly once is INVALID, not a measurement,
//   · `lib/` is rebuilt lazily and only for gates that read it, and is always reverted with the file.
//   · gates and build steps run under a process-tree timeout wrapper: a plant that hangs the gate
//     is stopped (`taskkill /T /F` on Windows, process group on POSIX) and reported as `timedOut`,
//     never left to stall the benchmark or read as an ordinary red gate.
//
// @module scripts/mutation-engine
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * npm's own entry script, run on the interpreter already in hand.
 *
 * `spawnSync('npm', args, { shell: true })` is the shape `tests/tech-debt-exposure.test.ts` forbids —
 * argv through a shell is re-tokenised, and a path with a space arrives as something else. That gate
 * caught the sweep on its first CI run; the fix is the one its repair note prescribes: resolve
 * `npm-cli.js` and hand it to `process.execPath`, no interpreter in between.
 * @returns the absolute path of `npm-cli.js`.
 */
export function npmCli() {
  const candidates = [
    process.env.npm_execpath,
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dirname(process.execPath), 'npm', 'bin', 'npm-cli.js'),
  ].filter(candidate => typeof candidate === 'string' && candidate.endsWith('.js'))
  for (const candidate of candidates) {
    try { if (statSync(candidate).isFile()) return candidate } catch { /* next candidate */ }
  }
  throw new Error('mutation engine: cannot find npm-cli.js — run this through `npm run` or beside a node with npm')
}

/** The per-commit gates, cheapest first; the first red one ends the row. */
export const GATES = [
  { id: 'unit', script: 'test:unit' },
  { id: 'world', script: 'test:world' },
  { id: 'install', script: 'test:install' },
  { id: 'client', script: 'test:client' },
]

/**
 * Gates outside the fast set, asked for by name when a defect's lock lives in them.
 *
 * `win32` runs only on a Windows runner by design (see `docs/CHECK-CATALOG.md`), so a replay reading
 * taken from it is a reading of *this* platform; the driver names the gate so the difference is visible
 * in the row rather than hidden in the verdict.
 */
export const EXTRA_GATES = [
  { id: 'node', script: 'test:node' },
  { id: 'win32', script: 'test:win32' },
  { id: 'libsync', script: 'verify:lib-sync' },
  // The real-machine planes. They are consulted only on demand (`--only-gates seams,session,wsl`)
  // because each boots a host or a distribution: adding them to the default order would make every
  // plant pay minutes it cannot afford. Asked and answered separately, they say whether the 27% of
  // the apparatus the offline gates never touch is load-bearing, or unadjudicated.
  { id: 'seams', script: 'test:seams' },
  { id: 'session', script: 'test:session' },
  { id: 'wsl', script: 'test:wsl' },
  { id: 'contract', script: 'test:contract' },
]

/** Gates that answer from the built bundle: a `src/` edit is invisible to them until `lib/` is rebuilt. */
export const LIB_READING = new Set(['client', 'node', 'seams', 'session', 'wsl'])

/** @returns the gate descriptor for an id. */
export function gateById(id) {
  const gate = [...GATES, ...EXTRA_GATES].find(candidate => candidate.id === id)
  if (gate === undefined) throw new Error(`mutation engine: unknown gate id "${id}"`)
  return gate
}

/**
 * @returns the gate ids runnable on this platform, extras included (off-Windows skips `win32`).
 *
 * `DSH_REPLAY_SKIP_GATES=artifacts,docs` also removes named gates. It exists for one question —
 * *is this gate load-bearing?* — because a run stops at the first red, so a gate late in the order
 * can read "caught nothing" while every plant it would have caught was already caught upstream.
 * Removing it from the run is the only way to tell that apart from genuinely dead weight, and the
 * deletion decision in stage 5 is taken on that reading rather than on the ordering artefact.
 */
export function runnableIds(ids) {
  const skipped = (process.env.DSH_REPLAY_SKIP_GATES ?? '').split(',').map(id => id.trim()).filter(Boolean)
  return ids.filter(id => !(id === 'win32' && process.platform !== 'win32') && !skipped.includes(id))
}

/** A clean tree is a precondition: the engine reverts with `git checkout -- <file>`. */
export function assertCleanTree(label) {
  const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' }).trim()
  if (dirty !== '') {
    console.error(`${label}: the working tree is not clean; refusing to plant defects\n${dirty}`)
    process.exit(2)
  }
}

/**
 * Per-gate process-tree ceilings (milliseconds). Normal CI runs finish these in seconds to ~90 s;
 * a plant that turns a gate into a deadlock or infinite loop would otherwise stall the whole ruler.
 * `DSH_GATE_TIMEOUT_MS` overrides every gate when set to a positive number.
 */
const GATE_TIMEOUT_MS = {
  unit: 180_000,
  world: 180_000,
  install: 180_000,
  client: 180_000,
  libsync: 180_000,
  contract: 180_000,
  node: 300_000,
  win32: 300_000,
  seams: 600_000,
  session: 1_800_000,
  wsl: 1_800_000,
}
const BUILD_TIMEOUT_MS = 300_000

/** @returns the effective timeout for a gate id, honouring explicit override and env override. */
export function gateTimeoutMs(id, overrideMs) {
  const fromEnv = Number(process.env.DSH_GATE_TIMEOUT_MS)
  const candidate = overrideMs ?? (Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : undefined) ?? GATE_TIMEOUT_MS[id] ?? 300_000
  if (!(Number.isFinite(candidate) && candidate > 0)) throw new Error(`invalid gate timeout for ${id}: ${String(candidate)}`)
  return candidate
}

/**
 * True when gate output already contains a real test-failure marker (as opposed to a silent hang or
 * a bare process crash before any assertion failed).
 */
export function observedFailure(output) {
  return /(?:^|\n)\s*(?:✖|not ok\b|FAIL\b|failing tests:)|AssertionError|ERR_ASSERTION/m.test(output)
}

/**
 * Inner wrapper executed by `node -e` (CommonJS). Spawns the real command asynchronously so its timer
 * can fire while the child is hung, kills the whole process tree on timeout (`taskkill /PID /T /F` on
 * Windows, negative process-group pid on POSIX), and exits with 124 only for timeouts. Buffers raw
 * `Buffer` chunks and decodes once at the end so multi-byte characters split across pipe chunks are
 * not mangled.
 */
const TREE_TIMEOUT_WRAPPER = `
const { spawn } = require('node:child_process')
const [command, ...args] = process.argv.slice(1)
const timeoutMs = Number(process.env.DSH_GATE_TIMEOUT_MS)
const child = spawn(command, args, {
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
  detached: process.platform !== 'win32',
})
const outChunks = []
const errChunks = []
child.stdout.on('data', chunk => outChunks.push(chunk))
child.stderr.on('data', chunk => errChunks.push(chunk))
let finishing = false
let timedOut = false
function finish(code, note) {
  if (finishing) return
  finishing = true
  clearTimeout(timer)
  if (note) errChunks.push(Buffer.from('\\n' + note + '\\n'))
  let pending = 2
  const done = () => { pending -= 1; if (pending === 0) process.exit(code) }
  process.stdout.write(Buffer.concat(outChunks), done)
  process.stderr.write(Buffer.concat(errChunks), done)
}
const timer = setTimeout(() => {
  timedOut = true
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    killer.on('error', () => finish(124, 'ETIMEDOUT: taskkill failed to start'))
    killer.on('exit', () => finish(124, 'ETIMEDOUT'))
  } else {
    try { process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* already gone */ } }
    finish(124, 'ETIMEDOUT')
  }
}, timeoutMs)
child.on('error', error => finish(1, error.message))
child.on('exit', (code, signal) => {
  // On Windows taskkill reaps the child before the killer reports exit; never settle a timed-out
  // run as an ordinary signal exit just because the child exited first.
  if (timedOut) finish(124, 'ETIMEDOUT')
  else finish(code === null ? 1 : code, signal ? signal : undefined)
})
`

/**
 * Run one command with a process-tree timeout and report timeouts explicitly.
 * @param file - executable to spawn (e.g. `process.execPath`).
 * @param args - argv without shell interpolation.
 * @param options - `{ timeoutMs, cwd? }`.
 * @returns `{ ok, status, output, timedOut, timedOutAfterFailure, error? }` — `ok` is never true on timeout.
 */
export function runTimedCommand(file, args, { timeoutMs, cwd = repoRoot }) {
  if (!(Number.isFinite(timeoutMs) && timeoutMs > 0)) throw new Error(`invalid timeoutMs: ${String(timeoutMs)}`)
  const run = spawnSync(process.execPath, ['-e', TREE_TIMEOUT_WRAPPER, file, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, DSH_GATE_TIMEOUT_MS: String(timeoutMs) },
    // Outer safety net if the wrapper itself cannot run taskkill or hangs after timeout.
    timeout: timeoutMs + 30_000,
    killSignal: 'SIGKILL',
  })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  const outerTimeout = run.error !== undefined && run.error.code === 'ETIMEDOUT'
  const timedOut = run.status === 124 || outerTimeout
  if (outerTimeout && process.platform === 'win32' && run.pid !== undefined) {
    spawnSync('taskkill', ['/PID', String(run.pid), '/T', '/F'], { windowsHide: true, stdio: 'pipe' })
  }
  return {
    ok: run.status === 0 && !timedOut && run.error === undefined,
    status: run.status,
    output,
    timedOut,
    timedOutAfterFailure: timedOut && observedFailure(output),
    ...(run.error !== undefined && !timedOut ? { error: run.error.message } : {}),
  }
}

/**
 * Run a gate on the planted (or baseline) tree under a process-tree timeout.
 * @param id - gate id.
 * @param options - `{ timeoutMs }` or a numeric millisecond override.
 * @returns `{ ok, status, output, timedOut, timedOutAfterFailure }`.
 */
export function runGate(id, options) {
  const gate = gateById(id)
  const overrideMs = typeof options === 'number' ? options : options?.timeoutMs
  return runTimedCommand(process.execPath, [npmCli(), 'run', gate.script], { timeoutMs: gateTimeoutMs(id, overrideMs) })
}

// A failed baseline has no mutation row to diagnose. Only report source
// locations in this checkout, never absolute paths, assertion data or logs.
export function baselineLocations(output) {
  const locations = new Set()
  const normalized = output.replaceAll('\\', '/')
  for (const [, file, line] of normalized.matchAll(/\b((?:tests|scripts)\/[\w/-]+(?:\.[\w-]+)*\.[cm]?[jt]s):(\d+)\b/g)) {
    try {
      if (statSync(join(repoRoot, file)).isFile()) locations.add(file + ':' + line)
    } catch { /* not a source in this checkout */ }
    if (locations.size === 6) break
  }
  return [...locations]
}

/**
 * Every gate a run intends to use must be green before the first plant; returns the red ones.
 * @param ids - gate ids in run order.
 * @returns the ids that are red on the clean tree.
 */
export function baselineRed(ids) {
  return runnableIds(ids).filter(id => {
    const result = runGate(id)
    if (!result.ok) {
      const status = result.timedOut ? 'timeout' : 'exit ' + result.status
      console.error('baseline:', id, status, ...baselineLocations(result.output))
    }
    return !result.ok
  })
}

/**
 * Apply one plant.
 * @param plant - `{ file, find?, replace?, patch? }`; `find` must match exactly once.
 * @returns how many times it applied (0 = nothing matched, 2+ = ambiguous).
 */
export function plant({ file, find, replace, patch }) {
  const path = join(repoRoot, file)
  const before = readFileSync(path, 'utf8')
  if (patch !== undefined) {
    const after = patch(before)
    if (after === before) return 0
    writeFileSync(path, after, 'utf8')
    return 1
  }
  const count = before.split(find).length - 1
  if (count !== 1) return count
  writeFileSync(path, before.split(find).join(replace), 'utf8')
  return 1
}

/** Restore the planted file, and any `lib/` the build wrote from it. */
export function revert(file) {
  execFileSync('git', ['checkout', '--', file, 'lib'], { cwd: repoRoot })
  // A build from a mutated source emits differently-hashed chunks; `checkout` does not remove files
  // git never tracked, and those leftovers fail the next run's clean-tree check.
  execFileSync('git', ['clean', '-fdq', 'lib'], { cwd: repoRoot })
}

/**
 * Rebuild `lib/` from the mutated `src/`, the way the product does before its bundle-reading gates run.
 *
 * `npm run build` assumes `node_modules/.bin/tsdown`, which a checkout whose tree is not reified does
 * not have (this maintainer machine). The manual chain is the same three steps by absolute path, so the
 * sweep builds on both kinds of checkout instead of reading a missing binary as a failed mutation.
 * @returns `{ ok, detail }`.
 */
export function buildLib() {
  const steps = [
    [process.execPath, ['scripts/clean-lib.mjs']],
    [process.execPath, ['node_modules/tsdown/dist/run.mjs']],
    [process.execPath, ['scripts/verify-lib.mjs']],
  ]
  const timeoutMs = gateTimeoutMs('build', Number(process.env.DSH_BUILD_TIMEOUT_MS) || BUILD_TIMEOUT_MS)
  for (const [file, args] of steps) {
    const run = runTimedCommand(file, args, { timeoutMs })
    if (!run.ok) {
      const log = run.output.trim()
      return {
        ok: false,
        timedOut: run.timedOut,
        detail: run.timedOut
          ? `lib build step ${args.join(' ')} timed out after ${timeoutMs} ms (unmeasured, not a catch): ${log.slice(-1500)}`
          : `${file} ${args.join(' ')} exited ${run.status}: ${log.slice(-1500)}`,
      }
    }
  }
  return { ok: true, detail: '' }
}

// Bind a failed check to its own assertion. A title, a passing neighbor or an
// exception from a different test is insufficient, even on the same subject.
export function failureEvidence(id, { status, output, timedOut, error }, unit, file) {
  if (status !== 1 || timedOut || error || !unit.evidence) return []
  if (/\b(?:ERR_MODULE_\w+|MODULE_NOT_FOUND|SyntaxError|ERR_UNKNOWN_FILE_EXTENSION|ERR_PACKAGE_PATH_NOT_EXPORTED|ENOMEM|ENOSPC|ETIMEDOUT|HARNESS-EXIT)\b/.test(output)) return []
  if (id === 'libsync') {
    return file.startsWith('lib/') && /^verify-lib-sync: RED/m.test(output) && output.includes(' M ' + file)
      ? [file + ' differs from HEAD'] : []
  }
  if (id === 'contract') {
    if (unit.id !== 'duplicate-tool-name' || !/^host-contract: [1-9]\d* unregistered tool-name collision/m.test(output)) return []
    return output.split(/\r?\n/).filter(line => / registers ".+" from rows |^\s+#\d+ duplicate registration/.test(line))
  }
  const names = new Set()
  for (const block of output.split(/(?=^[ \t]*(?:✖ |✔ |(?:not )?ok \d+ - |# Subtest: |test at |ℹ ))/m)) {
    const name = block.match(/^[ \t]*(?:✖ |not ok \d+ - )(.+?)(?: \([\d.]+ms\))?\r?$/m)?.[1]
    if (!name || !unit.evidence.test(name) || /\.[cm]?[jt]s(?::\d+)*$/.test(name)) continue
    if (/^\s*(?:AssertionError \[ERR_ASSERTION\]:|code: 'ERR_ASSERTION')/m.test(block)
      || (unit.failure?.test(block) && block.includes('/' + file + ':'))) names.add(name)
  }
  // Standalone checks run after node --test and have no test title.
  for (const [, message] of output.matchAll(/^(?:AssertionError \[ERR_ASSERTION\]|Error: preset materialization): (.+)/gm)) {
    if (unit.evidence.test(message)) names.add(message)
  }
  if (id === 'seams') {
    for (const [, label] of output.matchAll(/^ +not ok: (.+)/gm)) {
      if (!/produced no report|handler threw/.test(label) && unit.evidence.test(label)) names.add(label)
    }
  }
  return [...names]
}
