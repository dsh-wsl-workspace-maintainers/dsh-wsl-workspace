/**
 * Corpus-growth gate: neither ruler may freeze while the defect record moves on.
 *
 * `tests/replay/defects.mjs` carries the 20 canonical + 3 extras audited at #101, and
 * `acceptance/drills.mjs` carries the 8 fault-injection calibration samples. Every
 * `#NNN > 101` named in CHANGELOG.md must land in one of four places: the replay table,
 * an acceptance probe (named in `ci/corpus-growth.json`), an explicit unreplayable
 * record with a reason, or `knownPrs` (a PR number, not a defect). A new defect that
 * lands outside all four is RED — that is the mechanism that keeps 20/20 from becoming
 * a frozen headline while new failure classes accumulate elsewhere.
 *
 *   node scripts/check-corpus-growth.mjs
 */
import { readFileSync } from 'node:fs'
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

const problems = []
if (drillIds.size < cfg.drillCount || drillIds.size !== cfg.drillCount) {
  problems.push(`drills.mjs declares ${drillIds.size} samples, corpus-growth.json expects ${cfg.drillCount}`)
}

for (const num of changelogIssues) {
  if (replayIssues.has(num) || knownPrs.has(num) || required[num] !== undefined) continue
  problems.push(`#${num} appears in CHANGELOG.md but has no replay row, no probe assignment, no unreplayable reason, and is not a known PR`)
}
for (const [num, entry] of Object.entries(required)) {
  if (replayIssues.has(num)) {
    problems.push(`#${num} is in corpus-growth.json but already has a replay row — remove the duplicate entry`)
  }
  if (!['probe', 'unreplayable'].includes(entry.plane)) {
    problems.push(`#${num} has invalid plane ${JSON.stringify(entry.plane)}`)
  }
  if (typeof entry.why !== 'string' || entry.why.trim().length < 10) {
    problems.push(`#${num} needs a substantive why (what fire the other ruler catches, or why none can)`)
  }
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
console.log(`corpus-growth: ${replayIssues.size} replay issues, ${drillIds.size} drills, ${changelogIssues.length} post-#101 CHANGELOG refs accounted for (${Object.keys(required).length} probe/unreplayable, ${knownPrs.size} known PRs)`)
