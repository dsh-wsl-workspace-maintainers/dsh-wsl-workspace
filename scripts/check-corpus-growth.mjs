/**
 * Corpus-growth gate: neither ruler may freeze while the defect record moves on.
 *
 * `tests/replay/defects.mjs` carries the 20 canonical from #101 plus post-audit extras, and
 * `acceptance/drills.mjs` carries the 8 fault-injection calibration samples. Every
 * `#NNN > 101` named in CHANGELOG.md must land in one of four places: the replay table,
 * an acceptance probe backed by `file :: anchor` evidence, an explicit unreplayable
 * record with a reason, or `knownPrs` (a PR number, not a defect).
 *
 * A prose assignment is not evidence: for `probe` rows the gate opens the named file
 * and verifies the exact anchor, like the consumer-coverage ledger. Lower bounds on
 * both rulers and a self-test on the anchor matcher prevent a vacuous green.
 *
 *   node scripts/check-corpus-growth.mjs
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => readFileSync(join(repoRoot, rel), 'utf8')
const cfg = JSON.parse(read('ci/corpus-growth.json'))

const replayIssues = new Set(
  [...read('tests/replay/defects.mjs').matchAll(/^\s*issue:\s*(\d+)/gm)].map(match => match[1]),
)
const drillIds = new Set(
  [...read('acceptance/drills.mjs').matchAll(/\bid:\s*'(D\d+)'/g)].map(match => match[1]),
)
const changelogIssues = [...new Set(
  [...read('CHANGELOG.md').matchAll(/#(\d{3,4})\b/g)]
    .map(match => match[1])
    .filter(num => Number(num) > cfg.sinceIssue),
)]
const knownPrs = new Set(Object.keys(cfg.knownPrs ?? {}))
const required = cfg.required ?? {}

/** Split and verify a `file :: anchor` evidence string. Returns null on success, else a reason. */
function verifyAnchor(evidence) {
  if (typeof evidence !== 'string') return 'missing evidence'
  const sep = evidence.indexOf(' :: ')
  if (sep <= 0) return `expected "file :: anchor", got ${JSON.stringify(evidence)}`
  const file = evidence.slice(0, sep)
  const anchor = evidence.slice(sep + 4)
  if (!existsSync(join(repoRoot, file))) return `evidence file missing: ${file}`
  if (!anchor || !read(file).includes(anchor)) return `anchor not found in ${file}: ${JSON.stringify(anchor)}`
  return null
}

const problems = []
// Lower bounds: an empty scan must never pass.
if (replayIssues.size < 20) problems.push(`replay table has ${replayIssues.size} issues; floor is 20`)
if (drillIds.size !== cfg.drillCount || drillIds.size < 8) {
  problems.push(`drills.mjs declares ${drillIds.size} samples, corpus-growth.json expects ${cfg.drillCount} (floor 8)`)
}
if (changelogIssues.length < 10) problems.push(`only ${changelogIssues.length} post-#101 CHANGELOG refs found; scan may be broken`)
// Self-test: the anchor matcher must reject a plausible but absent anchor.
if (verifyAnchor('ci/corpus-growth.json :: this anchor does not exist') === null) {
  problems.push('anchor verifier self-test failed: a false anchor passed')
}

for (const num of changelogIssues) {
  if (replayIssues.has(num) || knownPrs.has(num) || required[num] !== undefined) continue
  problems.push(`#${num} appears in CHANGELOG.md but has no replay row, no probe assignment, no unreplayable reason, and is not a known PR`)
}
let probeCount = 0
for (const [num, entry] of Object.entries(required)) {
  if (replayIssues.has(num)) {
    problems.push(`#${num} is in corpus-growth.json but already has a replay row — remove the duplicate entry`)
  }
  if (!['probe', 'unreplayable'].includes(entry.plane)) {
    problems.push(`#${num} has invalid plane ${JSON.stringify(entry.plane)}`)
  }
  if (entry.plane === 'probe') {
    probeCount += 1
    const failure = verifyAnchor(entry.evidence)
    if (failure !== null) problems.push(`#${num} probe evidence invalid: ${failure}`)
  } else {
    if (typeof entry.why !== 'string' || entry.why.trim().length < 10) {
      problems.push(`#${num} needs a substantive why (what fire the other ruler catches, or why none can)`)
    } else {
      // A why that names a repo path must point at a real file; #130 once cited a
      // nonexistent workaround doc, which is a dead reference pretending to be evidence.
      for (const match of entry.why.matchAll(/\b((?:docs|src|tests|acceptance|ci|scripts)\/[\w./-]+\.[a-z]{2,4})\b/g)) {
        if (!existsSync(join(repoRoot, match[1]))) {
          problems.push(`#${num} unreplayable why cites a missing file: ${match[1]}`)
        }
      }
    }
  }
}
// Conservation on promotion: a probe assignment may leave `required` only by graduating into the
// replay table. Six entries held probe slots before #129/#132/#142/#150 graduated; replay + probe
// coverage of that cohort must never fall below 6, and probe slots alone may drop to the 2 remaining.
const promotedToReplay = [...replayIssues].filter(num => Number(num) > cfg.sinceIssue).length
if (probeCount < 2 || probeCount + promotedToReplay < 6) {
  problems.push(`probe/replay conservation broken: ${probeCount} probe assignments and ${promotedToReplay} post-#101 replay issues (expected probe >= 2 and sum >= 6)`)
}
for (const num of Object.keys(knownPrs)) {
  if (replayIssues.has(num)) problems.push(`#${num} is listed as a known PR but also has a replay row`)
  if (typeof knownPrs[num] !== 'string' || knownPrs[num].trim().length < 5) {
    problems.push(`#${num} in knownPrs needs a reason`)
  }
}

if (problems.length > 0) {
  console.error(`corpus-growth: ${problems.length} problem(s) — the defect record moved faster than the rulers:`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`corpus-growth: ${replayIssues.size} replay issues, ${drillIds.size} drills, ${changelogIssues.length} post-#101 CHANGELOG refs accounted for (${probeCount} anchor-verified probes, ${Object.keys(required).length - probeCount} unreplayable, ${knownPrs.size} known PRs)`)
