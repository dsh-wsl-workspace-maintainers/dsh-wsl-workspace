// The plant / run / revert engine shared by `scripts/mutation-sweep.mjs` and `tests/replay/run.mjs`.
//
// Both devices answer the same question — "if this defect were live again, would a gate notice?" —
// by editing the working tree, running the gates in cost order, and reverting. Two copies of that
// machinery would mean two definitions of "caught", and the one that is not being looked at is the
// one that lies. So the safety rules live here once:
//
//   · the tree must be clean before anything is planted (revert is `git checkout --`),
//   · every gate must be green on the clean tree before a single defect is planted — a gate that is
//     red for an environment reason answers "caught" for every mutation,
//   · a plant whose find-string does not match exactly once is INVALID, not a measurement,
//   · `lib/` is rebuilt lazily and only for gates that read it, and is always reverted with the file.
//
// @module scripts/mutation-engine
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const GATE_WRAPPER = String.raw`
const { spawn } = require('node:child_process')
const npmCli = process.argv[1]
const gateArgs = process.argv.slice(2)
const timeoutMs = Number(process.env.DSH_GATE_TIMEOUT_MS)
const child = spawn(process.execPath, [npmCli, ...gateArgs], {
  cwd: process.cwd(),
  windowsHide: true,
  detached: process.platform !== 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
})
let stdout = ''
let stderr = ''
let finishing = false
let timedOut = false
const finish = (code, error) => {
  if (finishing) return
  finishing = true
  if (error) stderr += '\n' + error.message + '\n'
  process.stdout.write(stdout)
  process.stderr.write(stderr)
  process.exit(code)
}
const timer = setTimeout(() => {
  timedOut = true
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'pipe' })
    killer.on('error', () => finish(124, new Error('ETIMEDOUT')))
    killer.on('exit', () => finish(124, new Error('ETIMEDOUT')))
  } else {
    process.kill(-child.pid, 'SIGKILL')
    finish(124, new Error('ETIMEDOUT'))
  }
}, timeoutMs)
child.stdout.on('data', chunk => { stdout += chunk })
child.stderr.on('data', chunk => { stderr += chunk })
child.on('error', error => { clearTimeout(timer); finish(1, error) })
child.on('exit', (code, signal) => {
  clearTimeout(timer)
  // Windows' taskkill reaps the child before the killer reports its own exit. Without this flag the
  // child's exit (code null, signal SIGKILL) settles the wrapper as a plain exit 1 and a timed-out
  // gate is indistinguishable from a silent failure — the exact shape runGate now refuses.
  if (timedOut) {
    finish(124, new Error('ETIMEDOUT'))
    return
  }
  finish(code ?? 1, signal ? new Error(signal) : undefined)
})
`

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
  { id: 'capabilities', script: 'test:capabilities' },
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
export const LIB_READING = new Set(['capabilities', 'client', 'node', 'seams', 'session', 'wsl'])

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

export function observedFailure(output) {
  return /(?:^|\n)\s*(?:✖|not ok\b|FAIL\b|failing tests:)|AssertionError|ERR_ASSERTION/m.test(output)
}

/**
 * Run a gate on the unmutated tree.
 * @param id - gate id.
 * @returns `{ ok, status, output }` with the gate's own stdout+stderr.
 */
export function runGate(id, timeoutOverride) {
  const gate = gateById(id)
  const timeoutMs = timeoutOverride ?? (id === 'wsl' ? 1_800_000 : id === 'seams' ? 900_000 : 120_000)
  const run = spawnSync(process.execPath, ['-e', GATE_WRAPPER, npmCli(), 'run', gate.script], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, DSH_GATE_TIMEOUT_MS: String(timeoutMs) },
    timeout: timeoutMs + 30_000,
    killSignal: 'SIGKILL',
  })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  if (run.status === 124) {
    return {
      ok: false,
      status: run.status,
      output,
      ...(observedFailure(output) ? { timedOutAfterFailure: true } : { error: 'ETIMEDOUT' }),
    }
  }
  if (run.error !== undefined) {
    if (process.platform === 'win32' && run.pid !== undefined) {
      spawnSync('taskkill', ['/PID', String(run.pid), '/T', '/F'], { windowsHide: true, stdio: 'pipe' })
    }
    return {
      ok: false,
      status: run.status,
      output: `${output}\n${run.error.message}`,
      ...(observedFailure(output) ? { timedOutAfterFailure: true } : { error: run.error.message }),
    }
  }
  return { ok: run.status === 0, status: run.status, output }
}

/**
 * Every gate a run intends to use must be green before the first plant; returns the red ones.
 * @param ids - gate ids in run order.
 * @returns the ids that are red on the clean tree.
 */
export function baselineRed(ids) {
  return runnableIds(ids).filter(id => !runGate(id).ok)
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
  for (const [file, args] of steps) {
    const run = spawnSync(file, args, { cwd: repoRoot, encoding: 'utf8' })
    if (run.status !== 0) {
      return { ok: false, detail: `${file} ${args.join(' ')} exited ${run.status}: ${(run.stderr ?? '').slice(-300)}` }
    }
  }
  return { ok: true, detail: '' }
}

/**
 * Run the gates in order and stop at the first red.
 *
 * The build happens **lazily, only when a bundle-reading gate is reached and the plant asked for it**:
 * building up front would make the verdict depend on the build pipeline for defects an earlier gate
 * already catches — measured the hard way, twice.
 * @param ids - gate ids, in run order.
 * @param needsBuild - whether the plant lives in a module the bundle is built from.
 * @returns `{ gate: null }` when everything stayed green, else `{ gate, output }` for the first red —
 *   with `gate: 'build'` when the mutated tree cannot be bundled at all.
 */
export function firstRed(ids, needsBuild) {
  let built = null
  for (const id of runnableIds(ids)) {
    if (needsBuild && LIB_READING.has(id) && built === null) {
      built = buildLib()
      if (!built.ok) return { gate: 'build', output: built.detail }
    }
    const result = runGate(id)
    if (result.error !== undefined) throw new Error(`gate ${id} did not complete: ${result.error}`)
    if (!result.ok) return { gate: id, output: result.output }
  }
  return { gate: null, output: '' }
}
