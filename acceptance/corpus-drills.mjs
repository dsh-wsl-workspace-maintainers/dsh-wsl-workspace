/**
 * Corpus drills: run every `bucket: 'corpus'` observation arm in the unified defect catalog
 * (`tests/replay/defects.mjs`).
 *
 * Each drill undoes one fix inside a disposable copy, requires the assigned probe/test to
 * turn RED on its own readings, then restores the fix and requires GREEN again.
 * The working tree under test is never modified.
 *
 * The corpus-growth ledger (`ci/corpus-growth.json`) may still hold `plane: 'probe'` assignments
 * for issues without an offline replay arm; every such assignment must have a corpus drill here.
 *
 *   node acceptance/corpus-drills.mjs [--only=144,146]
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { disposableCopy, patch } from './lib/mutate.mjs'
import { classify, parseReading, verdict } from './lib/drill-verdict.mjs'
import { CATALOG } from '../tests/replay/defects.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = process.env.DSH_DRILL_ROOT ?? REPO_ROOT
const PROBES = resolve(REPO_ROOT, 'acceptance', 'probes')
const RESULTS = join(REPO_ROOT, 'acceptance', 'results')
const ONLY = process.argv.find(a => a.startsWith('--only='))?.split('=')[1]?.split(',')

function hashesOf(root, dirs) {
  const out = {}
  const walk = (rel, dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const key = `${rel}/${entry.name}`
      if (entry.isDirectory()) walk(key, full)
      else if (entry.name.endsWith('.js') || entry.name.endsWith('.ts') || entry.name.endsWith('.mjs')) {
        out[key] = createHash('sha256').update(readFileSync(full)).digest('hex')
      }
    }
  }
  for (const dir of dirs) walk(dir, join(root, dir))
  return out
}
const WATCHED_DIRS = ['lib', 'src', 'tests']
const ORIGINAL_HASHES = hashesOf(ROOT, WATCHED_DIRS)

// Every corpus observation comes from the catalog; a unit may also carry an offline `replay` arm
// (#144 does) without losing its probe observation here.
const DRILLS = CATALOG.flatMap(unit => unit.variants
  .filter(variant => variant.drill?.bucket === 'corpus')
  .map(variant => {
    const d = variant.drill
    return {
      issue: String(d.issue),
      unitId: unit.id,
      variantId: variant.id,
      name: d.name,
      patches: d.patches,
      command: d.probe !== undefined
        ? [process.execPath, [join(PROBES, d.probe)]]
        : [process.execPath, ['--experimental-strip-types', '--test', '--test-reporter=' + pathToFileURL(join(REPO_ROOT, 'acceptance', 'lib', 'variant-reporter.mjs')).href, d.script]],
    }
  }))
  .sort((a, b) => Number(a.issue) - Number(b.issue))

function run({ issue, command }, cwd, env) {
  const started = Date.now()
  const result = spawnSync(command[0], command[1], {
    cwd, env, encoding: 'utf8', timeout: 180_000, windowsHide: true,
  })
  const report = {
    code: result.status, signal: result.signal, error: result.error?.code,
    seconds: Math.round((Date.now() - started) / 1000),
    reading: parseReading(result.stdout ?? ''),
  }
  return { ...report, status: classify(issue, report) }
}

const ledger = JSON.parse(readFileSync(join(REPO_ROOT, 'ci', 'corpus-growth.json'), 'utf8'))
const assigned = Object.entries(ledger.required ?? {})
  .filter(([, entry]) => entry.plane === 'probe')
  .map(([issue]) => issue)
const drilled = DRILLS.map(d => d.issue)
const missing = assigned.filter(issue => !drilled.includes(issue))
if (missing.length > 0) {
  console.error(`corpus-drills: ledger probe assignments have no catalog corpus drill (${missing.join(', ')})`)
  process.exit(1)
}

const results = []
for (const drill of DRILLS) {
  if (ONLY && !ONLY.includes(drill.issue) && !ONLY.includes(drill.unitId)) continue
  const row = { issue: drill.issue, unitId: drill.unitId, variantId: drill.variantId, name: drill.name, verdict: 'UNVERIFIED', readings: {} }
  const env = { ...process.env, DSH_DRILL_ROOT: ROOT, NODE_OPTIONS: '' }
  const base = run(drill, ROOT, env)
  row.readings.baseline = base
  if (base.status !== 'GREEN') {
    row.verdict = 'UNSTABLE_BASELINE'
    row.reason = 'baseline is not green'
    results.push(row)
    console.log(`UNSTABLE_BASELINE | #${drill.issue} ${drill.name}`)
    continue
  }
  const copy = disposableCopy(ROOT, WATCHED_DIRS)
  try {
    const restores = drill.patches.map(p => patch(copy.root, p.file, p.find, p.replace))
    const mutated = run(drill, copy.root, { ...env, DSH_DRILL_ROOT: copy.root })
    row.readings.mutated = mutated
    for (const restore of restores.reverse()) restore.restore()
    const restored = run(drill, copy.root, { ...env, DSH_DRILL_ROOT: copy.root })
    row.readings.restored = restored
    row.verdict = verdict(mutated.status, restored.status)
  } catch (error) {
    row.verdict = 'HARNESS_ERROR'
    row.reason = String(error)
  } finally {
    row.copyRestored = JSON.stringify(hashesOf(copy.root, WATCHED_DIRS)) === JSON.stringify(ORIGINAL_HASHES)
    if (!row.copyRestored) row.verdict = 'RESTORE_ERROR'
    copy.remove()
  }
  results.push(row)
  console.log(`${row.verdict} | #${drill.issue} ${drill.name}`)
}

const unchanged = JSON.stringify(hashesOf(ROOT, WATCHED_DIRS)) === JSON.stringify(ORIGINAL_HASHES)
mkdirSync(RESULTS, { recursive: true })
const file = join(RESULTS, `corpus-drills-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
const allCaught = results.length > 0
  && results.every(r => r.verdict === 'CAUGHT' && r.copyRestored === true)
  && unchanged
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), workingTreeUnchanged: unchanged, allCaught, results }, null, 2))
console.log(`\ncorpus-drills: ${results.filter(r => r.verdict === 'CAUGHT').length}/${results.length} caught; working tree unchanged: ${unchanged}; report: ${file}`)
process.exit(allCaught ? 0 : 1)
