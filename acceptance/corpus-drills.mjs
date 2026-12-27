/**
 * Corpus drills: prove that every post-#101 defect assigned to a probe in
 * `ci/corpus-growth.json` is actually caught by that probe.
 *
 * The corpus-growth ledger verifies `file :: anchor` evidence, but an anchor can
 * exist in a test that no longer fails when the fix is removed. Each drill below
 * undoes one fix inside a disposable copy, requires the assigned probe/test to
 * turn RED on its own readings, then restores the fix and requires GREEN again.
 * The working tree under test is never modified.
 *
 *   node acceptance/corpus-drills.mjs [--only=129,142]
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { disposableCopy, patch } from './lib/mutate.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = process.env.DSH_DRILL_ROOT ?? REPO_ROOT
const PROBES = resolve(REPO_ROOT, 'acceptance', 'probes')
const RESULTS = join(REPO_ROOT, 'acceptance', 'results')
const ONLY = process.argv.find(a => a.startsWith('--only='))?.slice(7)?.split(',')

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

// Only defects still assigned to the probe plane stay here. #129/#132/#142/#150 were promoted into
// `tests/replay/defects.mjs` (replay extras, caught by [invariant] checks); the ruler replays them.
const DRILLS = [
  {
    issue: '144', name: 'subagent gate release boundary fails closed',
    patches: [{ file: 'src/host/variants.ts',
      find: '  return compareReleases(version, SUBAGENT_GATE_RELEASE) < 0',
      replace: '  return true; void compareReleases; void SUBAGENT_GATE_RELEASE' }],
    command: [process.execPath, ['--experimental-strip-types', '--test', 'tests/variants.test.ts']],
  },
  {
    issue: '146', name: 'subprocess realm argv executes inside the distribution (P14)',
    patches: [{ file: 'lib/wsl-subprocess.js',
      find: '\t\t"--cd",',
      replace: '\t\t"--cd-BROKEN",' }],
    command: [process.execPath, [join(PROBES, 'p14-subprocess.mjs')]],
  },
]

function run(command, cwd, env) {
  const started = Date.now()
  const result = spawnSync(command[0], command[1], {
    cwd, env, encoding: 'utf8', timeout: 180_000, windowsHide: true,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  // A spawn error or timeout is a harness failure, never an oracle RED.
  return {
    ok: result.status === 0 && result.error === undefined,
    seconds: Math.round((Date.now() - started) / 1000),
    tail: output.trim().slice(-400),
  }
}

const ledger = JSON.parse(readFileSync(join(REPO_ROOT, 'ci', 'corpus-growth.json'), 'utf8'))
const assigned = Object.entries(ledger.required ?? {})
  .filter(([, entry]) => entry.plane === 'probe')
  .map(([issue]) => issue)
  .sort()
const drilled = DRILLS.map(d => d.issue).sort()
const missing = assigned.filter(issue => !drilled.includes(issue))
const extra = drilled.filter(issue => !assigned.includes(issue))
if (missing.length > 0 || extra.length > 0) {
  console.error(`corpus-drills: ledger and drills disagree (missing ${missing.join(',') || 'none'}, extra ${extra.join(',') || 'none'})`)
  process.exit(1)
}

const results = []
for (const drill of DRILLS) {
  if (ONLY && !ONLY.includes(drill.issue)) continue
  const row = { issue: drill.issue, name: drill.name, verdict: 'UNVERIFIED', readings: {} }
  const env = { ...process.env, DSH_DRILL_ROOT: ROOT, NODE_OPTIONS: '' }
  const base = run(drill.command, ROOT, env)
  row.readings.baseline = base
  if (!base.ok) {
    row.reason = 'baseline is not green'
    results.push(row)
    console.log(`UNSTABLE_BASELINE | #${drill.issue} ${drill.name}`)
    continue
  }
  const copy = disposableCopy(ROOT, WATCHED_DIRS)
  try {
    const restores = drill.patches.map(p => patch(copy.root, p.file, p.find, p.replace))
    const mutated = run(drill.command, copy.root, { ...env, DSH_DRILL_ROOT: copy.root })
    row.readings.mutated = mutated
    for (const restore of restores.reverse()) restore.restore()
    const restored = run(drill.command, copy.root, { ...env, DSH_DRILL_ROOT: copy.root })
    row.readings.restored = restored
    row.verdict = !mutated.ok && restored.ok ? 'CAUGHT' : 'MISSED'
  } catch (error) {
    row.verdict = 'HARNESS_ERROR'
    row.reason = String(error)
  } finally {
    row.copyRestored = JSON.stringify(hashesOf(copy.root, WATCHED_DIRS)) === JSON.stringify(ORIGINAL_HASHES)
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
