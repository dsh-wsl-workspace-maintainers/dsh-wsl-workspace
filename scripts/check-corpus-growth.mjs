/**
 * Corpus-growth and catalog-integrity gate: the defect catalog and the defect record move together.
 *
 * `tests/replay/defects.mjs` exports the single `CATALOG` of defect classes. Each class holds one or
 * more variants, and each variant carries at least one observation arm (`replay` on the working tree,
 * or `drill` on a disposable copy for acceptance or corpus probes). Both executors read from this
 * catalog, so an issue can no longer be double-counted by two parallel tables.
 *
 * Every `#NNN > 101` named in CHANGELOG.md must land in one of four places: the unified catalog,
 * an anchor-verified probe assignment in `ci/corpus-growth.json` `required`, an explicit unreplayable
 * record with a reason, or `knownPrs` (a PR number, not a defect).
 *
 * Lower bounds on catalog size, drill arms and post-#101 coverage prevent a vacuous green.
 *
 *   node scripts/check-corpus-growth.mjs
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOG, catalogStats } from '../tests/replay/defects.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => readFileSync(join(repoRoot, rel), 'utf8')
const cfg = JSON.parse(read('ci/corpus-growth.json'))
const stats = catalogStats(CATALOG)

const unitIds = CATALOG.map(unit => unit.id)
const uniqueUnitIds = new Set(unitIds)
const catalogIssues = new Set(CATALOG.filter(unit => unit.issue !== null && unit.issue !== undefined).map(unit => String(unit.issue)))
const replayArmIssues = new Set(CATALOG.filter(unit => unit.variants.some(v => v.replay)).map(unit => unit.issue).filter(issue => issue !== null && issue !== undefined).map(String))
const acceptanceDrillIds = new Set(
  CATALOG.flatMap(unit => unit.variants.map(v => v.drill).filter(d => d?.bucket === 'acceptance').map(d => d.drillId)),
)
const drillIds = acceptanceDrillIds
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
// Catalog structure: every unit is unique and has at least one concrete, runnable observation arm.
if (uniqueUnitIds.size !== unitIds.length) problems.push('duplicate unit id in unified catalog')
for (const unit of CATALOG) {
  if (!Array.isArray(unit.variants) || unit.variants.length === 0) {
    problems.push(`catalog unit ${unit.id} has no variants`)
    continue
  }
  for (const variant of unit.variants) {
    if (!variant.replay && !variant.drill) problems.push(`${unit.id}/${variant.id} has neither a replay nor a drill arm`)
    if (variant.replay && !existsSync(join(repoRoot, variant.replay.file))) {
      problems.push(`${unit.id}/${variant.id} replay file missing: ${variant.replay.file}`)
    }
    const d = variant.drill
    if (d) {
      if (!['acceptance', 'corpus'].includes(d.bucket)) problems.push(`${unit.id}/${variant.id} invalid drill bucket ${d.bucket}`)
      if (d.bucket === 'corpus' && String(unit.issue) !== String(d.issue)) {
        problems.push(`${unit.id}/${variant.id} corpus drill issue ${d.issue} differs from unit issue ${unit.issue}`)
      }
      if (d.mode !== 'host') {
        const list = [...(d.patches ?? []), ...(d.defectPatches ?? [])]
        if (list.length === 0) problems.push(`${unit.id}/${variant.id} non-host drill has no patches`)
        for (const p of list) if (!p.find || typeof p.replace !== 'string') problems.push(`${unit.id}/${variant.id} drill patch lacks find/replace`)
      }
    }
  }
}

// Lower bounds: an empty scan must never pass.
if (CATALOG.length < cfg.minCatalogUnits) problems.push(`catalog has ${CATALOG.length} units; floor is ${cfg.minCatalogUnits}`)
if (drillIds.size !== cfg.drillCount || drillIds.size < 8) {
  problems.push(`catalog declares ${drillIds.size} acceptance drill arms, corpus-growth.json expects ${cfg.drillCount} (floor 8)`)
}
if (changelogIssues.length < 10) problems.push(`only ${changelogIssues.length} post-#101 CHANGELOG refs found; scan may be broken`)
// Self-test: the anchor matcher must reject a plausible but absent anchor.
if (verifyAnchor('ci/corpus-growth.json :: this anchor does not exist') === null) {
  problems.push('anchor verifier self-test failed: a false anchor passed')
}

for (const num of changelogIssues) {
  if (catalogIssues.has(num) || knownPrs.has(num) || required[num] !== undefined) continue
  problems.push(`#${num} appears in CHANGELOG.md but has no catalog unit, no probe assignment, no unreplayable reason, and is not a known PR`)
}
let probeCount = 0
for (const [num, entry] of Object.entries(required)) {
  if (replayArmIssues.has(num)) {
    problems.push(`#${num} is in corpus-growth.json required but already has an offline replay arm — remove the duplicate entry`)
  }
  if (!['probe', 'unreplayable'].includes(entry.plane)) {
    problems.push(`#${num} has invalid plane ${JSON.stringify(entry.plane)}`)
  }
  if (entry.plane === 'probe') {
    probeCount += 1
    const failure = verifyAnchor(entry.evidence)
    if (failure !== null) problems.push(`#${num} probe evidence invalid: ${failure}`)
  } else {
    if (catalogIssues.has(num)) problems.push(`#${num} is marked unreplayable in required but already has a catalog unit`)
    if (typeof entry.why !== 'string' || entry.why.trim().length < 10) {
      problems.push(`#${num} needs a substantive why (what fire the other ruler catches, or why none can)`)
    } else {
      for (const match of entry.why.matchAll(/\b((?:docs|src|tests|acceptance|ci|scripts)\/[\w./-]+\.[a-z]{2,4})\b/g)) {
        if (!existsSync(join(repoRoot, match[1]))) {
          problems.push(`#${num} unreplayable why cites a missing file: ${match[1]}`)
        }
      }
    }
  }
}
// Conservation by union of issue numbers: a defect moving from `required` into a catalog variant
// cannot lower post-#101 coverage, and cannot be counted twice because this is a Set of numbers.
const coveredPost101 = new Set([
  ...[...catalogIssues].filter(num => Number(num) > cfg.sinceIssue),
  ...Object.entries(required).filter(([, entry]) => entry.plane === 'probe').map(([num]) => num).filter(num => Number(num) > cfg.sinceIssue),
])
if (coveredPost101.size < cfg.minPost101Coverage) {
  problems.push(`post-#101 coverage conservation broken: ${coveredPost101.size} distinct issues in catalog or probe assignments, floor ${cfg.minPost101Coverage}`)
}
for (const [num, reason] of Object.entries(cfg.knownPrs ?? {})) {
  if (catalogIssues.has(num)) problems.push(`#${num} is listed as a known PR but also has a catalog unit`)
  if (typeof reason !== 'string' || reason.trim().length < 5) {
    problems.push(`#${num} in knownPrs needs a reason`)
  }
}

if (problems.length > 0) {
  console.error(`corpus-growth: ${problems.length} problem(s) — the defect record moved faster than the rulers:`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`corpus-growth: ${stats.catalogUnits} catalog units / ${stats.catalogVariants} variants (${stats.replayUnits} replay units, ${stats.probeOnlyUnits} probe-only), ${drillIds.size} acceptance drills + ${stats.corpusDrills} corpus drills, ${changelogIssues.length} post-#101 CHANGELOG refs accounted for (${probeCount} ledger probe assignments, ${Object.keys(required).length - probeCount} unreplayable, ${knownPrs.size} known PRs)`)
