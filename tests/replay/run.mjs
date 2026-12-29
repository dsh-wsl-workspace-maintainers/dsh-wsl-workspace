// The ruler: replay the repository's real experience defects against the gates and count what reddens.
//
//   node tests/replay/run.mjs
//   node tests/replay/run.mjs --only persona-placeholder,drive-cwd-refused
//   node tests/replay/run.mjs --json
//
// Why a hit rate and not a coverage number. Issue #101 measured this suite against the 20 defects that
// actually reached users and found **0 of 20** — the budget went to properties the suite could already
// state, not to the shapes that broke. Coverage and test counts cannot see that mismatch; replaying the
// defects is the only reading that says whether the next one of these would be caught.
//
// What a row means. Each catalog unit with a `replay` arm plants each of its replay variants (the
// smallest edit that puts its defect's class back into the tree), runs the closest gates first, and
// reverts. A unit is `caught` only when **every** variant has related failure evidence. Units observed only by
// an independent probe live in the same `CATALOG` and are counted in `catalogStats`, not hidden under a
// frozen 20 denominator. `source` reads the failing check's own name (`issue-named`, `invariant`,
// `generic`), and `invariantStrict` counts units whose replay variants all hit `[invariant]` checks.
//
// A failed check outside the expected behavior is inconclusive. Keep its original failure
// visible for review without counting it towards the release reading.

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import {
  LIB_READING, assertCleanTree, baselineRed, buildLib, failureEvidence, plant, repoRoot, revert, runGate, runnableIds,
} from '../../scripts/mutation-engine.mjs'
import { CATALOG, catalogStats, gatesFor, replayVariants, unitLabel } from './defects.mjs'

/** @returns the CLI options this run was given. */
function options(argv) {
  const valueOf = flag => {
    const inline = argv.find(arg => arg.startsWith(`${flag}=`))
    if (inline !== undefined) return inline.slice(flag.length + 1)
    const index = argv.indexOf(flag)
    return index === -1 ? undefined : argv[index + 1]
  }
  const only = valueOf('--only')
  const onlyGates = valueOf('--only-gates')
  return {
    only: only === undefined ? undefined : new Set(only.split(',').map(id => id.trim()).filter(Boolean)),
    json: argv.includes('--json'),
    strict: argv.includes('--strict'),
    list: argv.includes('--list'),
    dry: argv.includes('--dry'),
    allReds: argv.includes('--all-reds'),
    onlyGates: onlyGates === undefined ? undefined : onlyGates.split(',').map(id => id.trim()).filter(Boolean),
  }
}

/**
 * Whether each plant still addresses exactly one spot in the tree, without writing anything.
 *
 * A plant whose find-string no longer matches reads as "caught" — nothing was planted, so nothing could
 * redden — which is the false green this device exists to avoid. Run `--dry` after any refactor.
 */
function checkPlants(units) {
  let bad = 0
  for (const unit of units) {
    for (const spec of replayVariants(unit)) {
      const source = readFileSync(join(repoRoot, spec.file), 'utf8')
      const hits = spec.patch !== undefined
        ? (spec.patch(source) === source ? 0 : 1)
        : source.split(spec.find).length - 1
      const label = !topics[unit.id] ? 'NO EVIDENCE' : hits === 1 ? 'ok  ' : hits === 0 ? 'STALE' : 'AMBIG'
      if (hits !== 1 || !topics[unit.id]) bad += 1
      console.log(`${label} ${unit.id.padEnd(28)} ${spec.file} (${hits})`)
    }
  }
  console.log(`replay: ${bad === 0 ? 'every replay variant addresses exactly one spot' : `${bad} replay variant(s) do not — the catalog and the tree have drifted`}`)
  process.exit(bad === 0 ? 0 : 2)
}

/**
 * Decide what kind of check reddened. Three sources, in decreasing order of specificity:
 *
 *   · `issue-named` — names the report (`#<issue>`); says nothing about the next instance.
 *   · `invariant`   — carries an explicit `[invariant]` tag in its test name. A test only earns that tag
 *                     when it asserts a cross-shape contract (round-trip, orthogonality, default
 *                     capability, mount completeness) rather than one report's reproduction steps.
 *   · `generic`     — names no issue and carries no tag. Historically called `strict`, but an untagged
 *                     name can still be a targeted regression written without its ticket number, so
 *                     `invariantStrict` is reported beside it rather than conflating the two.
 * @param issue - the defect number the plant replays.
 * @param names - the failing check names read out of the red gate's output.
 * @returns `'issue-named' | 'invariant' | 'generic'`.
 */
function catchSource(issue, names) {
  if (issue != null && names.some(name => new RegExp('#' + issue + '(?!\\d)').test(name))) return 'issue-named'
  return names.some(name => name.includes('[invariant]')) ? 'invariant' : 'generic'
}

// Behavior expected to fail, independent of ticket numbers, source spelling and runner order.
// A new failure outside this surface requires review, never an automatic catch.
const topics = {
  'presets-namespace': /preset|dialog|roster/i,
  'persona-target-fields': /persona|suffix|prefix/i,
  'execfile-result-shape': /distro|listing|promisify/i,
  'js-yaml-unpinned': /dependencies|js-yaml/i,
  'jobs-pull-sources': /job_output|pull-source/i,
  'undeclared-bare-import': /specifier|manifest/i,
  'jobs-producer-without-tools': /producer|job tools/i,
  'frontmatter-block-scalar': /frontmatter|block scalar/i,
  'persona-placeholder': /prompt variable|reference occurrence/i,
  'skill-scan-root': /project root|ancestor|enclosing project/i,
  'skill-cache-serve': /cache|invalidat/i,
  'reference-translation': /reference|translation|drvfs/i,
  'roster-failure-anonymous': /broken variant|roster|own reason/i,
  'image-row-unmounted': /image read|read.image/i,
  'run-code-guard-shape': /run_code|9P|Wsl9pRoot/i,
  'drive-cwd-refused': /workdir|drive|cwd|mnt form/i,
  'empty-error-strip': /error row|blank message|empty error/i,
  'wsl-exe-path-fallback': /PATH executable|absolute.*executable|UTF-?16|odd-length|NUL/i,
  'fallback-interpreter-demotes': /interpreter|persistent shell/i,
  'shell-seam-and-tier': /execute|PTY group|persistent tool|bash-wsl|session tool/i,
  'stale-bundle-ships': /lib\//,
  'rail-letter-blank': /rail|sidebar/i,
  'duplicate-tool-name': /tool.name|persistent WSL shell|description override|registers|collision/i,
  'drive-workspace-no-exit': /registered key|drive key|workspace removal/i,
  'nested-delegation-group': /delegation|nested group/i,
  'source-session-world': /workspace|cwd|reference|distribution/i,
  'watch-poll-disabled': /watch|file change feed/i,
  'webserver-absence-crash': /webServer/i,
  'subagent-gate-release-boundary': /subagentgate|subagent gate/i,
  'share-linux-name-readdressed': /spellable|unspellable|joinUnc/i,
  'attachment-host-path-identity': /attachment|processPathFromHostPath/i,
  'skills-linked-project-skipped': /linked-in|symlink/i,
  'skills-budget-silent-truncation': /budget|truncat/i,
  'stdin-staging-cancellation-leak': /stdin|staged path/i,
}

// Prioritize the closest execution boundary. All other gates remain eligible on a miss.
function orderedGates(unit, file) {
  const ids = gatesFor(unit)
  const preferred = file === 'package.json' || unit.id === 'undeclared-bare-import' ? 'install'
    : file.endsWith('.tsx') ? 'client'
    : unit.id === 'drive-cwd-refused' && /wsl-(skills|search)\.ts$/.test(file) ? 'world'
    : /\/(wsl-skills|relay-node)\.ts$/.test(file) ? 'win32'
    : /^(src\/(index|fs|shell)|src\/host\/(wsl-jobs|wsl-bash-session))\.ts$/.test(file) ? 'node'
    : undefined
  return ids.includes(preferred) ? [preferred, ...ids.filter(id => id !== preferred)] : ids
}

function measure(unit, spec) {
  const gates = [], names = []
  let built = false
  for (const id of runnableIds(opts.onlyGates ?? orderedGates(unit, spec.file))) {
    if (!built && LIB_READING.has(id)) {
      const build = buildLib()
      if (!build.ok) return { verdict: 'INVALID', detail: 'lib build failed: ' + build.detail.slice(-400) }
      built = true
    }
    const result = checkGate(id)
    if (result.ok) continue
    const evidence = failureEvidence(id, result, topics[unit.id])
    if (!evidence.length) {
      const why = result.timedOut ? 'timeout' : 'no matching failure evidence, exit ' + result.status
      return { verdict: 'INVALID', detail: id + ': ' + why + ' (' + spec.variantId + ')' }
    }
    gates.push(id)
    names.push(...evidence)
    if (!opts.allReds) break
  }
  if (!gates.length) return { verdict: 'MISS', detail: spec.note + ' — no gate reddened' }
  return {
    verdict: 'caught', gates, detail: gates.join('+') + ': ' + spec.note,
    source: catchSource(unit.issue, names), caughtAs: names.slice(0, 2).join(' / ').slice(0, 200),
  }
}

const opts = options(process.argv.slice(2))
const matchesOnly = unit => opts.only === undefined || opts.only.has(unit.id) || opts.only.has(String(unit.issue)) || opts.only.has(unitLabel(unit)) || (unit.code !== undefined && opts.only.has(unit.code))
const selectedCatalog = CATALOG.filter(matchesOnly)
const units = selectedCatalog.filter(unit => replayVariants(unit).length > 0)

if (opts.list) {
  for (const unit of selectedCatalog) {
    const drills = unit.variants.filter(v => v.drill !== undefined).map(v => v.drill.drillId ?? `#${v.drill.issue}`)
    console.log(`${unit.id}\t${unitLabel(unit)}\t${replayVariants(unit).length} replay variant(s)\t${drills.length ? `drills: ${drills.join(',')}` : 'no drill arm'}`)
  }
  process.exit(0)
}

if (units.length === 0) {
  const probeOnly = selectedCatalog.filter(unit => replayVariants(unit).length === 0)
  const hint = probeOnly.length > 0
    ? `selected unit(s) have no offline replay arm and are observed by probe drills: ${probeOnly.map(u => `${u.id} (run node acceptance/${u.variants.some(v => v.drill?.bucket === 'corpus') ? 'corpus-drills.mjs' : 'drills.mjs'} --only=${u.code ?? u.issue})`).join(', ')}`
    : `--only named nothing in the catalog (${CATALOG.map(unit => unit.id).join(', ')})`
  console.error(`replay: ${hint}`)
  process.exit(2)
}

if (opts.dry) checkPlants(units)

// Precondition 1: the sweep reverts with `git checkout --`, so a dirty tree is not a measurement.
assertCleanTree('replay')

// Precondition 2: every gate this run will consult must be green on the clean tree. A gate red for an
// environment reason (no jsdom, no pinned closure) answers "caught" for every plant.
const idsInScope = opts.onlyGates ?? [...new Set(units.flatMap(gatesFor))]
const runnable = new Set(runnableIds(idsInScope))
const excluded = idsInScope.filter(id => !runnable.has(id))
const skippedByFlag = (process.env.DSH_REPLAY_SKIP_GATES ?? '').split(',').map(id => id.trim()).filter(Boolean)
const noGates = units.filter(unit => !runnableIds(opts.onlyGates ?? gatesFor(unit)).length)
if (noGates.length) {
  for (const unit of noGates) console.error('INVALID: nothing to consult for ' + unit.id + ' on this platform')
  process.exit(2)
}
const red = baselineRed(idsInScope)
if (red.length > 0) {
  console.error(`replay: these gates are red on a clean tree — an environment, not a measurement: ${red.join(', ')}`)
  console.error('replay: on a Windows-less runner `win32` is skipped; otherwise reify the tree (npm ci, node ci/install-pinned.mjs).')
  process.exit(2)
}

const started = Date.now()
const rows = []
/** How many gate runs this invocation actually paid for, so a no-op adjudication cannot read as a rate. */
let gateRuns = 0
function checkGate(id) {
  gateRuns += 1
  return runGate(id)
}
/** Per-plane catch counts, only meaningful with `--all-reds` (first-red ordering hides the rest). */
const planeCatches = {}
for (const unit of units) {
  const results = []
  for (const plantSpec of replayVariants(unit)) {
    const applied = plant(plantSpec)
    if (applied !== 1) {
      revert(plantSpec.file)
      results.push({ variantId: plantSpec.variantId, verdict: 'INVALID', detail: `the find-string matched ${applied} times, not once` })
      continue
    }
    try {
      results.push({ variantId: plantSpec.variantId, ...measure(unit, plantSpec) })
    } catch (error) {
      results.push({ variantId: plantSpec.variantId, verdict: 'ERROR', detail: String(error?.message ?? error) })
    } finally {
      revert(plantSpec.file)
    }
  }
  const invalid = results.filter(row => row.verdict === 'INVALID' || row.verdict === 'ERROR')
  const missed = results.filter(row => row.verdict === 'MISS')
  const caught = results.filter(row => row.verdict === 'caught')
  const verdict = invalid.length > 0 ? 'INVALID' : missed.length > 0 ? 'MISS' : 'caught'
  const notIssueNamed = caught.filter(row => row.source !== 'issue-named' && row.source !== 'build').length
  const invariantCaught = caught.filter(row => row.source === 'invariant').length
  for (const row of caught) (row.gates ?? []).forEach(g => { planeCatches[g] = (planeCatches[g] ?? 0) + 1 })
  rows.push({
    issue: unit.issue,
    ...(unit.code === undefined ? {} : { code: unit.code }),
    label: unitLabel(unit),
    id: unit.id,
    origin: unit.origin,
    verdict,
    strict: verdict === 'caught' && notIssueNamed === caught.length,
    invariantStrict: verdict === 'caught' && invariantCaught === caught.length,
    plants: results,
  })
  const label = verdict === 'caught' ? (rows.at(-1).strict ? 'OK  ' : 'ok  ') : verdict === 'INVALID' ? 'BAD ' : 'MISS'
  console.log(`${label} ${unit.id.padEnd(28)} ${unitLabel(unit).padEnd(6)} ${verdict.padEnd(7)} ${caught.map(row => `${row.detail}${row.source === undefined ? '' : ` [${row.source}]`}`).join(' ; ') || missed.map(row => row.detail).join(' ; ') || invalid.map(row => row.detail).join(' ; ')}`)
  for (const row of results) if (row.caughtAs !== undefined) console.log(`       ↳ ${row.caughtAs}`)
}

const stats = catalogStats(CATALOG)
const caughtOf = list => list.filter(row => row.verdict === 'caught').length
const strictOf = list => list.filter(row => row.strict).length
const invariantStrictCount = list => list.filter(row => row.invariantStrict === true).length
const broken = rows.filter(row => row.verdict === 'INVALID').length
const complete = opts.only === undefined && opts.onlyGates === undefined && !opts.allReds && !excluded.length && !skippedByFlag.length
const allPlants = rows.flatMap(row => row.plants)
const variantsCaught = allPlants.filter(row => row.verdict === 'caught').length
const after = complete && !broken ? baselineRed(idsInScope) : []
if (after.length) console.error('replay: clean control failed after restoration: ' + after.join(', '))
const invalidRun = broken > 0 || after.length > 0
const isFullRun = complete && !invalidRun && rows.length === stats.replayUnits && allPlants.length === stats.replayVariants
const missed = variantsCaught < allPlants.length

console.log('')
// Denominators come from the live catalog: actual entries with a replay arm, and actual replay variants.
const denominator = isFullRun ? stats.replayUnits : rows.length
console.log(`replay: ${gateRuns} gate run(s) were consulted over ${allPlants.length} replay variant(s)`)
console.log(`replay: ${caughtOf(rows)} of ${denominator}${isFullRun ? '' : ' (selected)'} entries with a replay arm caught`
  + ` (strict ${strictOf(rows)} | declared [invariant] ${invariantStrictCount(rows)})`
  + ` | variants ${variantsCaught}/${allPlants.length} caught`
  + ` | ${((Date.now() - started) / 1000).toFixed(0)}s`)
console.log(`catalog: ${stats.catalogUnits} defect entries / ${stats.catalogVariants} variants total;`
  + ` ${stats.replayUnits} entries / ${stats.replayVariants} variants have a replay arm;`
  + ` ${stats.probeOnlyUnits} entries are probe-only; drill observations ${stats.acceptanceDrills} acceptance + ${stats.corpusDrills} corpus`)
if (excluded.length) console.log('Partial run, excluded gates: ' + excluded.join(', '))
if (skippedByFlag.length > 0) {
  console.log(`ADJUDICATION RUN, not the headline: gates removed by DSH_REPLAY_SKIP_GATES=${skippedByFlag.join(',')}.` +
    ' A unit that still reddened was caught by something else; a unit that went MISS names a gate that was load-bearing.')
}
if (opts.onlyGates !== undefined) {
  console.log(`ADJUDICATION RUN, not the headline: only the gate(s) ${opts.onlyGates.join(',')} were consulted, so this rate measures that plane alone.`)
}
if (broken > 0) console.error(`replay: ${broken} unit(s) could not be measured — a plant that does not apply is not a reading.`)

if (opts.json) {
  const payload = `${JSON.stringify({
    capturedAt: new Date().toISOString(),
    head: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
    fullRun: isFullRun,
    caught: caughtOf(rows),
    total: isFullRun ? stats.replayUnits : rows.length,
    strict: strictOf(rows),
    invariantStrict: invariantStrictCount(rows),
    variantsCaught,
    variantsTotal: allPlants.length,
    catalogUnits: stats.catalogUnits,
    catalogVariants: stats.catalogVariants,
    gates: idsInScope,
    skippedGates: [...new Set([...excluded, ...skippedByFlag])],
    platform: process.platform, gateRuns,
    rows,
  }, null, 2)}\n`
  // Partial/adjudication runs must never overwrite the full benchmark's reading file.
  if (isFullRun && !missed) {
    const path = resolve(repoRoot, 'tests', 'replay', 'last-run.json')
    writeFileSync(path, payload, 'utf8')
    console.log(`replay: wrote ${relative(repoRoot, path)}`)
  } else {
    console.log('replay: incomplete or unsuccessful run — last-run.json left untouched')
  }
}

if (Object.keys(planeCatches).length > 1 || opts.onlyGates !== undefined) {
  console.log(`per-plane red plants (${opts.allReds ? 'every consulted gate ran' : 'first-red ordering'}): ${JSON.stringify(planeCatches)}`)
  if (opts.onlyGates !== undefined) {
    console.log(`exclusive to the consulted set (${opts.onlyGates.join(',')}): plants that reddened here and are not counted as caught by the everyday gates — the answer to "does anything depend on this plane" is that number, not the rate.`)
  }
}

// The benchmark reports; it does not gate. A plant that cannot be applied, however, means the table
// and the tree have drifted apart, and that is worth failing a run over.
process.exit(invalidRun ? 2 : missed && (opts.strict || complete) ? 1 : 0)
