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
// What a row means. Each unit plants the smallest edit that puts its defect's class back into the tree,
// runs the gates in cost order, and reverts. A unit is `caught` only when **every** plant reddens a
// gate: one plant surviving is the half of the defect with no apparatus. `source` reads the failing
// check's own name — `issue-named` when the check says which report it was written for, `generic` when
// it reddened without naming one. Only the second kind would have stopped the original report, so
// `replay: X of 20` is reported with the strict number beside it, and the strict number is the one to
// watch. A device may well have been *born* from an issue and still be class-wide; the label is about
// what it asserts, not about why it was written.
//
// Nothing here asserts a target. The table in `defects.mjs` carries no expectation, so a rise in the
// count can only come from a gate that actually reddens.

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import {
  LIB_READING, assertCleanTree, baselineRed, buildLib, firstRed, plant, repoRoot, revert, runGate, runnableIds,
} from '../../scripts/mutation-engine.mjs'
import { CANONICAL, UNITS, gatesFor } from './defects.mjs'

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
    for (const spec of unit.plants) {
      const source = readFileSync(join(repoRoot, spec.file), 'utf8')
      const hits = spec.patch !== undefined
        ? (spec.patch(source) === source ? 0 : 1)
        : source.split(spec.find).length - 1
      const label = hits === 1 ? 'ok  ' : hits === 0 ? 'STALE' : 'AMBIG'
      if (hits !== 1) bad += 1
      console.log(`${label} ${unit.id.padEnd(28)} ${spec.file} (${hits})`)
    }
  }
  console.log(`replay: ${bad === 0 ? 'every plant addresses exactly one spot' : `${bad} plant(s) do not — the table and the tree have drifted`}`)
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
  if (names.some(name => name.includes(`#${issue}`))) return 'issue-named'
  return names.some(name => name.includes('[invariant]')) ? 'invariant' : 'generic'
}

/**
 * The checks that reddened, as the runner said them. Collects enough names to see an invariant behind
 * two targeted regressions; callers take `slice(0, 2)` when only a short label is wanted.
 * @param output - the red gate's own stdout+stderr.
 * @returns up to 20 failing check names, or the closing lines when nothing matched.
 */
function summarise(output) {
  const names = []
  for (const match of output.matchAll(/^\s*(?:✖|not ok \d+ -)\s+(.+?)(?:\s*\(\d+[^)]*\))?\s*$/gm)) {
    const name = match[1].trim()
    // The runner repeats a header before its summary; it is not the name of a check.
    if (name === '' || name === 'failing tests:') continue
    if (!names.includes(name)) names.push(name)
    if (names.length === 20) break
  }
  if (names.length === 0) {
    for (const match of output.matchAll(/(?:AssertionError|Error): ([^\n]{10,160})/g)) {
      names.push(match[1].trim())
      break
    }
  }
  if (names.length > 0) return names
  return [output.trim().split('\n').filter(line => line.trim() !== '').slice(-2).join(' | ').slice(0, 200)]
}

/**
 * Run every consulted gate and report all of the reds, not the first one.
 *
 * First-red ordering is what makes a late gate look useless: a plant caught by `unit` in five seconds
 * never reaches the plane that might also have caught it. This mode is how the real-machine layer
 * (`seams` / `session` / `wsl`) is asked whether anything depends on it.
 */
function worstGate(ids, needsBuild) {
  const reds = []
  let built = null
  for (const id of runnableIds(ids)) {
    if (needsBuild && LIB_READING.has(id) && built === null) {
      built = buildLib()
      if (!built.ok) return { gate: ['build'], output: built.detail }
    }
    const result = runGate(id)
    if (!result.ok) reds.push({ id, output: result.output })
  }
  if (reds.length === 0) return { gate: null, output: '' }
  return { gate: reds.map(entry => entry.id), output: reds.map(entry => entry.output).join('\n') }
}

const opts = options(process.argv.slice(2))
const units = opts.only === undefined ? UNITS : UNITS.filter(unit => opts.only.has(unit.id))

if (opts.list) {
  for (const unit of units) console.log(`${unit.id}\t#${unit.issue}\t${unit.escape}\t${unit.plants.length} plant(s)`)
  process.exit(0)
}

if (opts.dry) checkPlants(units)

if (units.length === 0) {
  console.error(`replay: --only named nothing in the table (${UNITS.map(unit => unit.id).join(', ')})`)
  process.exit(2)
}

// Precondition 1: the sweep reverts with `git checkout --`, so a dirty tree is not a measurement.
assertCleanTree('replay')

// Precondition 2: every gate this run will consult must be green on the clean tree. A gate red for an
// environment reason (no jsdom, no pinned closure) answers "caught" for every plant.
const idsInScope = opts.onlyGates ?? [...new Set(units.flatMap(gatesFor))]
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
/** Per-plane catch counts, only meaningful with `--all-reds` (first-red ordering hides the rest). */
const planeCatches = {}
for (const unit of units) {
  const results = []
  for (const plantSpec of unit.plants) {
    const applied = plant(plantSpec)
    if (applied !== 1) {
      revert(plantSpec.file)
      results.push({ verdict: 'INVALID', detail: `the find-string matched ${applied} times, not once` })
      continue
    }
    try {
      // `--only-gates` **replaces** the consulted set rather than intersecting it: the units list the
      // gates their class normally reaches, so intersecting with `seams` would consult nothing and
      // report "0 of 20" as if that were a reading about the plane. (It did, on the first run.)
      const consulted = opts.onlyGates === undefined ? gatesFor(unit) : opts.onlyGates
      // A plant judged against no gate is a broken run, not a miss — `lessons.zh.md` #2 is this exact
      // accident (four gates exited 0 because a prerequisite was missing, and the frame read green).
      // Note the guard is about an *empty* consulted set: a fast green is not evidence of a broken
      // instrument. The first `session` adjudication was believed to be one and was not — the gate
      // really does answer in 7.5 s, and 0 of 31 plants is a reading about the gate.
      if (runnableIds(consulted).length === 0) {
        throw new Error(`nothing to consult for ${unit.id}: every gate in [${consulted.join(',')}] is filtered out on this platform`)
      }
      // A bundle-reading plane cannot see an `src/` plant unless the bundle is rebuilt for it. The
      // per-plant `build` flag is tuned to the everyday gates, so consulting `session`/`seams`/`wsl`
      // has to force the rebuild itself — the first plane run silently measured a stale `lib/`.
      const needsBuild = plantSpec.build === true || consulted.some(id => LIB_READING.has(id))
      gateRuns += runnableIds(consulted).length
      const { gate, output } = opts.allReds
        ? worstGate(consulted, needsBuild)
        : firstRed(consulted, needsBuild)
      if (gate === null) {
        results.push({ verdict: 'MISS', detail: `${plantSpec.note} — no gate reddened` })
        continue
      }
      // A failed `lib/` build before the gates ran is NOT a catch: when `clean-lib` deletions are blocked
      // (e.g. by a sandbox shim) or the bundler crashes, gate='build' used to count as "caught" and reported
      // 20/20 without ever running `test:node`. Only the gates' own reds count. (#89's undeclared bare
      // import is caught upstream by `install`, so no unit relies on a build failure to be caught.)
      if (gate === 'build' || (Array.isArray(gate) && gate.includes('build'))) {
        results.push({ verdict: 'INVALID', detail: `lib build failed before any gate ran (not a catch): ${output.slice(-400)}` })
        continue
      }
      const names = summarise(output)
      const gates = Array.isArray(gate) ? gate : [gate]
      results.push({
        verdict: 'caught',
        detail: `${gates.join('+')}: ${plantSpec.note}`,
        gates,
        source: gates.includes('build') ? 'build' : catchSource(unit.issue, names),
        caughtAs: names.slice(0, 2).join(' / ').slice(0, 200),
      })
    } catch (error) {
      results.push({ verdict: 'ERROR', detail: String(error?.message ?? error) })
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
    id: unit.id,
    escape: unit.escape,
    canonical: unit.canonical,
    verdict,
    strict: verdict === 'caught' && notIssueNamed === caught.length,
    invariantStrict: verdict === 'caught' && invariantCaught === caught.length,
    plants: results,
  })
  const label = verdict === 'caught' ? (rows.at(-1).strict ? 'OK  ' : 'ok  ') : verdict === 'INVALID' ? 'BAD ' : 'MISS'
  console.log(`${label} ${unit.id.padEnd(28)} #${String(unit.issue).padEnd(4)} ${verdict.padEnd(7)} ${caught.map(row => `${row.detail}${row.source === undefined ? '' : ` [${row.source}]`}`).join(' ; ') || missed.map(row => row.detail).join(' ; ') || invalid.map(row => row.detail).join(' ; ')}`)
  for (const row of results) if (row.caughtAs !== undefined) console.log(`       ↳ ${row.caughtAs}`)
}

const canonical = rows.filter(row => row.canonical)
const extras = rows.filter(row => !row.canonical)
const caughtOf = list => list.filter(row => row.verdict === 'caught').length
const strictOf = list => list.filter(row => row.strict).length
const broken = rows.filter(row => row.verdict === 'INVALID').length
const skipped = runnableIds(idsInScope).length !== idsInScope.length

console.log('')
// A `--only` run must not read like the headline: the denominator says which units were actually run.
const denominator = opts.only === undefined ? CANONICAL.length : canonical.length
console.log(`replay: ${gateRuns} gate run(s) were consulted over ${rows.reduce((n, row) => n + row.plants.length, 0)} plant(s)`)
console.log(`replay: ${caughtOf(canonical)} of ${denominator}${denominator === CANONICAL.length ? '' : ' (selected)'} caught`
  + ` — class-wide devices (strict): ${strictOf(canonical)}`
  + ` | extras (${caughtOf(extras)}/${extras.length})`
  + ` | ${((Date.now() - started) / 1000).toFixed(0)}s`)
const invariantStrictCount = list => list.filter(row => row.invariantStrict === true).length
console.log(`replay: declared [invariant] checks catch every plant in ${invariantStrictCount(rows)} of ${rows.length} unit(s)`
  + ` (canonical ${invariantStrictCount(canonical)}/${canonical.length}, extras ${invariantStrictCount(extras)}/${extras.length})`
  + ' — an untagged non-issue-named catch still counts in `strict` above, not on this line')
if (skipped) console.log('note: `win32` gate rows were skipped on this platform; those units were judged without it.')
const skippedByFlag = (process.env.DSH_REPLAY_SKIP_GATES ?? '').split(',').map(id => id.trim()).filter(Boolean)
if (skippedByFlag.length > 0) {
  console.log(`ADJUDICATION RUN, not the headline: gates removed by DSH_REPLAY_SKIP_GATES=${skippedByFlag.join(',')}.` +
    ' A unit that still reddened was caught by something else; a unit that went MISS names a gate that was load-bearing.')
}
if (opts.onlyGates !== undefined) {
  console.log(`ADJUDICATION RUN, not the headline: only the gate(s) ${opts.onlyGates.join(',')} were consulted, so this rate measures that plane alone.`)
}
if (broken > 0) console.error(`replay: ${broken} unit(s) could not be measured — a plant that does not apply is not a reading.`)

if (opts.json) {
  const path = resolve(repoRoot, 'tests', 'replay', 'last-run.json')
  writeFileSync(path, `${JSON.stringify({
    capturedAt: new Date().toISOString(),
    head: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
    caught: caughtOf(canonical),
    total: CANONICAL.length,
    strict: strictOf(canonical),
    gates: idsInScope,
    skippedGates: (process.env.DSH_REPLAY_SKIP_GATES ?? '').split(',').filter(entry => entry !== ''),
    rows,
  }, null, 2)}\n`, 'utf8')
  console.log(`replay: wrote ${relative(repoRoot, path)}`)
}

if (Object.keys(planeCatches).length > 1 || opts.onlyGates !== undefined) {
  console.log(`per-plane red plants (${opts.allReds ? 'every consulted gate ran' : 'first-red ordering'}): ${JSON.stringify(planeCatches)}`)
  if (opts.onlyGates !== undefined) {
    console.log(`exclusive to the consulted set (${opts.onlyGates.join(',')}): plants that reddened here and are not counted as caught by the everyday gates — the answer to "does anything depend on this plane" is that number, not the rate.`)
  }
}

// The benchmark reports; it does not gate. A plant that cannot be applied, however, means the table
// and the tree have drifted apart, and that is worth failing a run over.
process.exit(broken > 0 ? 2 : 0)
