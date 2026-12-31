// Replays and disposable drills share the defect catalog. Each CHANGELOG
// issue after #101 needs a catalog entry, an anchored probe, an explicit
// reason it cannot be replayed or a record that the number belongs to a PR.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { json, read, root } from './gate-files.mjs'
import { CATALOG, catalogStats } from '../tests/replay/defects.mjs'

const cfg = json('ci/corpus-growth.json')
const required = cfg.required ?? {}
const knownPrs = cfg.knownPrs ?? {}
const problems = []
const exists = file => existsSync(join(root, file))
const recent = issue => Number(issue) > cfg.sinceIssue
const changelog = new Set(Array.from(read('CHANGELOG.md').matchAll(/#(\d{3,4})\b/g), m => m[1]).filter(recent))
const catalog = new Set()
const replay = new Set()
const drills = new Set()

function checkDrill(label, issue, drill) {
  const { bucket, drillId, mode, patches, defectPatches } = drill
  if (bucket === 'acceptance') drills.add(drillId)
  else if (bucket !== 'corpus') problems.push(`${label} invalid drill bucket ${bucket}`)
  else if (String(issue) !== String(drill.issue)) {
    problems.push(`${label} corpus drill issue ${drill.issue} differs from unit issue ${issue}`)
  }
  if (mode === 'host') return
  const all = [...(patches ?? []), ...(defectPatches ?? [])]
  if (!all.length) problems.push(`${label} non-host drill has no patches`)
  for (const patch of all) {
    if (!patch.find || typeof patch.replace !== 'string') problems.push(`${label} drill patch lacks find/replace`)
  }
}

if (new Set(CATALOG.map(unit => unit.id)).size !== CATALOG.length) problems.push('duplicate unit id in unified catalog')
for (const { id, issue, variants } of CATALOG) {
  if (issue != null) catalog.add(String(issue))
  if (!Array.isArray(variants) || !variants.length) {
    problems.push(`catalog unit ${id} has no variants`)
    continue
  }
  for (const variant of variants) {
    const label = id + '/' + variant.id
    if (variant.replay) {
      if (issue != null) replay.add(String(issue))
      if (!exists(variant.replay.file)) problems.push(`${label} replay file missing: ${variant.replay.file}`)
    } else if (!variant.drill) problems.push(`${label} has neither a replay nor a drill arm`)
    if (variant.drill) checkDrill(label, issue, variant.drill)
  }
}

// Keep floors on all three inputs. Empty scans must fail independently.
if (CATALOG.length < cfg.minCatalogUnits) problems.push(`catalog has ${CATALOG.length} units; floor is ${cfg.minCatalogUnits}`)
if (drills.size !== cfg.drillCount || drills.size < 8) {
  problems.push(`catalog declares ${drills.size} acceptance drill arms, corpus-growth.json expects ${cfg.drillCount} (floor 8)`)
}
if (changelog.size < 10) problems.push(`only ${changelog.size} post-#101 CHANGELOG refs found; scan may be broken`)

function verifyAnchor(evidence) {
  if (typeof evidence !== 'string') return 'missing evidence'
  const sep = evidence.indexOf(' :: ')
  if (sep <= 0) return `expected "file :: anchor", got ${JSON.stringify(evidence)}`
  const file = evidence.slice(0, sep)
  const anchor = evidence.slice(sep + 4)
  if (!exists(file)) return `evidence file missing: ${file}`
  if (!anchor || !read(join(root, file)).includes(anchor)) return `anchor not found in ${file}: ${JSON.stringify(anchor)}`
}
if (!verifyAnchor('ci/corpus-growth.json :: this anchor does not exist')) {
  problems.push('anchor verifier self-test failed: a false anchor passed')
}
for (const num of changelog) {
  if (catalog.has(num) || Object.hasOwn(knownPrs, num) || required[num] !== undefined) continue
  problems.push(`#${num} appears in CHANGELOG.md but has no catalog unit, no probe assignment, no unreplayable reason, and is not a known PR`)
}

// A probe moving into the catalog counts once. Only a replay arm makes
// another entry for the same issue in the probe ledger a duplicate.
const covered = new Set([...catalog].filter(recent))
let probeCount = 0
for (const [num, { plane, evidence, why }] of Object.entries(required)) {
  if (replay.has(num)) problems.push(`#${num} is in corpus-growth.json required but already has an offline replay arm — remove the duplicate entry`)
  if (plane === 'probe') {
    probeCount++
    if (recent(num)) covered.add(num)
    const failure = verifyAnchor(evidence)
    if (failure) problems.push(`#${num} probe evidence invalid: ${failure}`)
    continue
  }
  if (plane !== 'unreplayable') problems.push(`#${num} has invalid plane ${JSON.stringify(plane)}`)
  if (catalog.has(num)) problems.push(`#${num} is marked unreplayable in required but already has a catalog unit`)
  if (typeof why !== 'string' || why.trim().length < 10) {
    problems.push(`#${num} needs a substantive why (what fire the other ruler catches, or why none can)`)
    continue
  }
  for (const [file] of why.matchAll(/\b(?:docs|src|tests|acceptance|ci|scripts)\/[\w./-]+\.[a-z]{2,4}\b/g)) {
    if (!exists(file)) problems.push(`#${num} unreplayable why cites a missing file: ${file}`)
  }
}
if (covered.size < cfg.minPost101Coverage) {
  problems.push(`post-#101 coverage conservation broken: ${covered.size} distinct issues in catalog or probe assignments, floor ${cfg.minPost101Coverage}`)
}
for (const [num, reason] of Object.entries(knownPrs)) {
  if (catalog.has(num)) problems.push(`#${num} is listed as a known PR but also has a catalog unit`)
  if (typeof reason !== 'string' || reason.trim().length < 5) problems.push(`#${num} in knownPrs needs a reason`)
}

if (problems.length) {
  console.error(`corpus-growth: ${problems.length} problem(s) — the defect record moved faster than the rulers:`)
  for (const problem of problems) console.error('  ' + problem)
  process.exit(1)
}
const stats = catalogStats(CATALOG)
console.log(`corpus-growth: ${stats.catalogUnits} catalog units / ${stats.catalogVariants} variants (${stats.replayUnits} replay units, ${stats.probeOnlyUnits} probe-only), `
  + `${drills.size} acceptance drills + ${stats.corpusDrills} corpus drills, ${changelog.size} post-#101 CHANGELOG refs accounted for `
  + `(${probeCount} ledger probe assignments, ${Object.keys(required).length - probeCount} unreplayable, ${Object.keys(knownPrs).length} known PRs)`)
