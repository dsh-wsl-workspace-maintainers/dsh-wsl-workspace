/**
 * Run the fast offline seam suites and gate on zero reds and zero harness deaths.
 *
 * Each suite is spawned, its verdict line, every `not ok:` / `✖` name and every `SKIP:` line is
 * printed verbatim. Nothing is suppressed. The frame passes only when every suite exits 0 and
 * emits no named red. A `SKIP` is printed as a warning: some shapes are honest platform limits
 * (e.g. the non-win32 `listDistros` branch on a win32 host) and must not be misjudged as bugs.
 *
 * Why the verdict is not "count of red suites": a suite that dies before emitting a named red
 * (a missing package, a changed verdict protocol) used to contribute nothing while the aggregate
 * went green (frame 38350052793). `HARNESS-EXIT` turns such a death into a named failure so a check
 * nobody can see fail is not a check.
 *
 * History: through 0.7.15 this runner compared observed reds against `tests/deliberate-reds.mjs`,
 * which let known-debt assertions stay red while still detecting new ones. All ten declared debts
 * were paid, the ledger became empty, and the ledger mechanism was retired in the apparatus
 * cleanup. The stricter rule — no assertion may be red, no harness may die — replaces it.
 *
 * Since the tier split, the three host-boot consumer probes (`realm-probe`, `confine-probe`,
 * `rc2-consumers`) and the profile-materialization probes live in `test:host-seams`, which runs
 * nightly. This runner keeps only the fast offline seams that do not boot a host profile.
 *
 *   node scripts/run-seams.mjs
 */

import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** [label, argv] — argv is what the repo's own gates advertise for that suite. */
const SUITES = [
  ['route-envelope (§6 exists:false fold)', ['tests/route-envelope.mjs']],
  ['search-run-fakes (§6 transport seams)', ['tests/search-run-fakes.mjs']],
  ['tech-debt-exposure (call sites, registry decode, NUL sniff)',
    ['--test', '--experimental-strip-types', 'tests/tech-debt-exposure.test.ts']],
]

const allowed = new Set(process.platform === 'win32'
  ? ['the native non-win32 listDistros run']
  : ['a non-ENOENT stat failure is not reported as absent', 'the same-name replacement cells'])
let failed = 0
let redCount = 0
let skipCount = 0
for (const [label, argv] of SUITES) {
  const result = spawnSync(process.execPath, argv, { cwd: repo, encoding: 'utf8', timeout: 900_000 })
  const lines = `${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n')
  const verdict = lines.filter(l => /PASSED|FAILED \(\d+ failing\)|^# (pass|fail) \d+|^ℹ (tests|pass|fail) \d+/
    .test(l.trim())).map(l => l.trim().replace(/^ℹ /, '')).join(' / ')
  const redLines = lines.filter(l => /^not ok:|^✖ /.test(l.trim()))
  const skipLines = lines.filter(l => /^SKIP:/.test(l.trim()))
  console.log(`\n=== ${label}: rc ${result.status} — ${verdict || '(no verdict line)'} ===`)
  for (const line of lines.filter(l => l.startsWith('not ok:') || l.startsWith('✖ '))) console.error(`  ${line.trim()}`)
  for (const line of skipLines) {
    const name = line.trim().slice(6).split(' — ')[0]
    if (!label.startsWith('route-envelope') || !allowed.delete(name)) {
      console.error('Unexpected skip: ' + name)
      failed += 1
    }
    console.warn(line.trim())
  }
  if (lines.some(line => /^(?:# skipped |ℹ skipped )[1-9]/.test(line.trim()))) failed += 1

  if (result.status !== 0 && redLines.length === 0) {
    // A suite that exits non-zero **without naming a red** was invisible to the old ledger. Count the
    // death itself as a named failure so an unowned exit cannot pass the frame.
    console.error(`  HARNESS-EXIT: ${label} (rc ${result.status}, no red line emitted)`)
    failed += 1
  }
  if (verdict === '') {
    const tail = lines.filter(l => l.trim() !== '').slice(-6).join('\n    ')
    console.error(`  HARNESS: ${label} produced no verdict line; last lines of its output:\n    ${tail}`)
    failed += 1
  }
  if (result.error !== undefined) {
    console.error(`  harness error running ${label}: ${String(result.error.message)}`)
    failed += 1
  }
  redCount += redLines.length
  skipCount += skipLines.length
}

console.log(`\nrun-seams: ${failed} of ${SUITES.length} suite(s) failed, ${redCount} named red(s), ${skipCount} skip(s)`)
if (failed === 0 && redCount === 0) {
  console.log('seams: all suites green with no named reds')
  process.exit(0)
}
console.error('seams gate failed — a seam assertion is red or its harness died')
process.exit(1)
