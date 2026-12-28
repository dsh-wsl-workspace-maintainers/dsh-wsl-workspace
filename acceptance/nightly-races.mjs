/**
 * Nightly race experiment: timeout x cancel attribution invariants over N runs.
 * Reports occurrence rates; zero failures means "no defect above this experiment's
 * detection threshold", not a proof of race freedom.
 * Usage: node acceptance/nightly-races.mjs [--runs=60] [--phase=dispose]
 *
 * `--phase=dispose` forces the dispose×deadline×cancel ordering explicitly: each run
 * owns a fresh cordis context, and cancellation plus `ctx.dispose()` land on the exact
 * 140 ms deadline boundary (±1 ms), rather than relying on accidental scheduling.
 */
import { expect, emit, nonce, procToken, wsl } from './lib/oracle.mjs'
import { ROOT } from './lib/probe.mjs'
import { mountShell } from './lib/subject.mjs'

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const RUNS = Number(arg('runs') ?? (arg('phase') === 'dispose' ? 12 : 60))
const PHASE = arg('phase') ?? 'deadline-cancel'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let timedOutCount = 0
let cancelledCount = 0
let bothCount = 0
let neitherCount = 0
let leftoverCount = 0
// Default phase shares one shell across all runs (as before); the dispose phase
// owns a fresh context per run so teardown can race the deadline without
// disturbing the remaining iterations.
const shared = PHASE === 'dispose' ? undefined : await mountShell(ROOT, { maxOutputBytes: 2048 })

for (let i = 0; i < RUNS; i += 1) {
  const token = nonce()
  const controller = new AbortController()
  const delay = PHASE === 'dispose' ? 139 + (i % 3) : 60 + (i % 5) * 25 // deterministic boundary sweep
  const mounted = shared ?? await mountShell(ROOT, { maxOutputBytes: 2048 })
  const { shell, dispose } = mounted
  const spec = shell.resolve({
    command: `export DSH_DRILL_TOKEN='${token}'; sleep 5`,
    workdir: '/tmp',
    signal: controller.signal,
    timeoutMs: 140,
  })
  const handle = await shell.execute(spec)
  let disposed = false
  const disposeOnce = () => {
    if (disposed) return Promise.resolve()
    disposed = true
    return dispose()
  }
  const timer = setTimeout(() => {
    controller.abort(new Error('race-cancel'))
    if (PHASE === 'dispose') void disposeOnce()
  }, delay)
  let result
  try { result = await handle.result() } catch (error) { result = { error: String(error) } } finally { clearTimeout(timer) }
  if (PHASE === 'dispose') await disposeOnce()
  const timedOut = result.timedOut === true
  const aborted = result.aborted === true
  if (timedOut) timedOutCount += 1
  if (aborted) cancelledCount += 1
  if (timedOut && aborted) bothCount += 1
  if (!timedOut && !aborted) neitherCount += 1
  const survivors = await procToken(token)
  if (survivors.count > 0) {
    leftoverCount += 1
    await wsl(`kill -9 ${survivors.lines.map(l => l.split(':')[0]).join(' ')} 2>/dev/null || true`)
  }
}

if (shared !== undefined) await shared.dispose()
const attributionSeen = PHASE === 'dispose'
  ? timedOutCount + cancelledCount > 0 // dispose can win the race before abort is attributed
  : timedOutCount > 0 && cancelledCount > 0
emit('NIGHTLY-RACES', {
  ok: bothCount === 0 && neitherCount === 0 && leftoverCount === 0 && attributionSeen,
  reading: { phase: PHASE, runs: RUNS, timedOutCount, cancelledCount, bothCount, neitherCount, leftoverRuns: leftoverCount, cleanupSampledEvery: 1 },
  error: bothCount || neitherCount || leftoverCount ? 'invariant violated' : undefined,
})
process.exit(process.exitCode ?? 0)
