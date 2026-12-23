/**
 * Nightly race experiment: timeout x cancel attribution invariants over N runs.
 * Reports occurrence rates; zero failures means "no defect above this experiment's
 * detection threshold", not a proof of race freedom.
 * Usage: node acceptance/nightly-races.mjs [--runs=60]
 */
import { expect, emit, nonce, procToken, wsl } from './lib/oracle.mjs'
import { ROOT } from './lib/probe.mjs'
import { mountShell } from './lib/subject.mjs'

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const RUNS = Number(arg('runs') ?? 60)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let timedOutCount = 0
let cancelledCount = 0
let bothCount = 0
let neitherCount = 0
let leftoverCount = 0
const { shell } = await mountShell(ROOT, { maxOutputBytes: 2048 })

for (let i = 0; i < RUNS; i += 1) {
  const token = nonce()
  const controller = new AbortController()
  const delay = 60 + (i % 5) * 25 // sweep both orderings around the deadline
  const spec = shell.resolve({
    command: `export DSH_DRILL_TOKEN='${token}'; sleep 5`,
    workdir: '/tmp',
    signal: controller.signal,
    timeoutMs: 140,
  })
  const handle = await shell.execute(spec)
  const timer = setTimeout(() => controller.abort(new Error('race-cancel')), delay)
  let result
  try { result = await handle.result() } catch (error) { result = { error: String(error) } } finally { clearTimeout(timer) }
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

emit('NIGHTLY-RACES', {
  ok: bothCount === 0 && neitherCount === 0 && leftoverCount === 0 && timedOutCount > 0 && cancelledCount > 0,
  reading: { runs: RUNS, timedOutCount, cancelledCount, bothCount, neitherCount, leftoverRuns: leftoverCount, cleanupSampledEvery: 1 },
  error: bothCount || neitherCount || leftoverCount ? 'invariant violated' : undefined,
})
process.exit(process.exitCode ?? 0)
