// The two readings a release has to carry, recorded and then checked by a gate.
//
//   node scripts/release-readings.mjs --record    # maintainer: run the ruler and the contract gate, write ci/release-readings.json
//   node scripts/release-readings.mjs --record-contract  # refresh only the host measurement for an existing release
//   node scripts/release-readings.mjs --check     # CI / pre-publish: the recorded readings must exist and still hold
//
// Why this is a gate and not a paragraph. Issue #101 measured the suite against 20 real defects and got
// **0 of 20**; this branch built the ruler that reads that number, and a ruler nobody runs at release is
// a one-off audit souvenir rather than a capability. Two readings are therefore mandatory per release:
//
//   · **replay hit rate** — caught vs actual defect entries carrying a replay arm (and actual replay
//     variant count), with the strict / [invariant] counts beside it and every miss named with its
//     reason. Denominators are derived from the live `CATALOG`, never a frozen 20.
//   · **what the contract gate sees** — the host names this plugin asks for, the worlds generated, and
//     the collisions found. This is the reading that says whether the drift defence caught anything,
//     as opposed to being switched on.
//   · **fault-injection calibration** — the latest `acceptance/results/drills-*.json` readout, so a
//     release carries both rulers: historical defects replayed AND live fault samples caught.
//
// What the check refuses, each in the shape that actually happens:
//   · no row for the version being published — the readings were never taken;
//   · a row whose `tableSha` differs from the ruler's current bytes — the measurement is stale, and a
//     stale number is the one thing a standing metric must not be;
//   · a contract reading that differs from what this tree produces right now — the recorded number was
//     not earned by the artifact being shipped;
//   · a replay miss that is not listed, or listed without a reason.
//
// @module scripts/release-readings
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { replayFingerprint } from './replay-inputs.mjs'
import { CATALOG, catalogStats, unitLabel } from '../tests/replay/defects.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const readingsPath = join(repoRoot, 'ci', 'release-readings.json')
const replayJson = join(repoRoot, 'tests', 'replay', 'last-run.json')
const version = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version
const want = flag => process.argv.includes(flag)

/**
 * A hash of the ruler's own bytes, so a reading can be proved to belong to *this* definition of the
 * measurement. Editing a unit, a plant or the strict-label rule changes the number's meaning, and the
 * recorded row has to be re-taken rather than carried forward.
 */
function tableSha() {
  const hash = createHash('sha256')
  for (const file of ['tests/replay/defects.mjs', 'tests/replay/run.mjs', 'scripts/mutation-engine.mjs']) {
    hash.update(readFileSync(join(repoRoot, file), 'utf8'))
  }
  return hash.digest('hex').slice(0, 12)
}

/** @returns the gate's own summary line, parsed. */
function contractReading() {
  const run = spawnSync(process.execPath, ['scripts/check-host-contract.mjs', '--check'], {
    cwd: repoRoot, encoding: 'utf8',
  })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  if (run.status !== 0) throw new Error('host-contract failed:\n' + output.slice(-1500))
  const match = /(\d+) service names, (\d+) worlds, (\d+) collision\(s\)/.exec(output)
  if (match === null) {
    throw new Error(`release-readings: the contract gate produced no reading (exit ${run.status}):\n${output.slice(-400)}`)
  }
  const required = output.split('\n').find(line => line.startsWith('required-services='))
  if (!required) throw new Error('release-readings: pinned service check did not run')
  const drift = output.split('\n').filter(line => /^\s+[-+] (service|collision|lib)/.test(line)).length
  return {
    required: JSON.parse(required.slice('required-services='.length)),
    services: Number(match[1]),
    worlds: Number(match[2]),
    collisions: Number(match[3]),
    green: run.status === 0,
    driftLines: drift,
  }
}

/** Run the ruler and read back the JSON it writes (only a full-table run may record release readings). */
function replayReading() {
  if (process.platform !== 'win32' || process.env.DSH_REPLAY_SKIP_GATES?.trim()) {
    throw new Error('release-readings: recording requires Windows and all replay gates')
  }
  const run = spawnSync(process.execPath, ['tests/replay/run.mjs', '--strict', '--json'], { cwd: repoRoot, encoding: 'utf8' })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  if (run.status !== 0) {
    const failures = output.split('\n').filter(line => / INVALID: | ERROR: | MISS: /.test(line))
    throw new Error(`release-readings: the replay did not complete (exit ${run.status}):\n${failures.join('\n')}\n${output.split('\n').slice(-8).join('\n')}`)
  }
  const reading = JSON.parse(readFileSync(replayJson, 'utf8'))
  if (reading.fullRun !== true || reading.skippedGates?.length || reading.platform !== 'win32' || reading.variantsCaught !== reading.variantsTotal) {
    throw new Error('release-readings: tests/replay/last-run.json is not from a full catalog run — refusing to record partial readings')
  }
  const misses = reading.rows
    .filter(row => row.verdict !== 'caught')
    .map(row => ({ label: row.label ?? `#${row.issue}`, id: row.id, plants: row.plants.filter(p => p.verdict !== 'caught').map(plant => `${plant.verdict}: ${plant.detail}`) }))
  const probeOnlyUnits = CATALOG.filter(unit => !unit.variants.some(v => v.replay)).map(unitLabel)
  return {
    caught: reading.caught,
    total: reading.total,
    strict: reading.strict,
    invariantStrict: reading.invariantStrict,
    variantsCaught: reading.variantsCaught,
    variantsTotal: reading.variantsTotal,
    catalogUnits: reading.catalogUnits,
    catalogVariants: reading.catalogVariants,
    head: reading.head, platform: reading.platform, gateRuns: reading.gateRuns,
    misses,
    probeOnlyUnits,
  }
}

/** Latest fault-injection calibration readout, if this machine has run the drills. */
function drillsReading() {
  const dir = join(repoRoot, 'acceptance', 'results')
  if (!existsSync(dir)) return null
  const files = readdirSync(dir).filter(name => /^drills-.*\.json$/.test(name)).sort()
  if (files.length === 0) return null
  const file = files[files.length - 1]
  const row = JSON.parse(readFileSync(join(dir, file), 'utf8'))
  const results = row.results ?? []
  const expected = CATALOG.flatMap(unit => unit.variants)
    .filter(v => v.drill?.bucket === 'acceptance').map(v => v.drill.drillId)
  if (!row.workingTreeUnchanged || results.length !== expected.length ||
      !expected.every(id => results.some(entry => entry.id === id && entry.copyRestored === true && entry.verdict === 'CAUGHT'))) {
    throw new Error('release-readings: the latest drill report is partial, failed, or did not restore the tree')
  }
  return {
    caught: results.filter(entry => entry.verdict === 'CAUGHT').length,
    total: results.length,
    allCaught: row.allCaught === true,
    file,
  }
}

/** @returns the recorded rows, keyed by version. */
function recorded() {
  if (!existsSync(readingsPath)) return {}
  return JSON.parse(readFileSync(readingsPath, 'utf8')).versions ?? {}
}

const parts = ['--measure-replay', '--measure-drills', '--join-measurements']
if (['--record', '--record-replay', '--record-contract', '--check', ...parts].filter(want).length > 1) {
  console.error('release-readings: select a single operation')
  process.exit(2)
}

// Re-measure the offline ruler independently of an expensive browser/WSL calibration.
// Keep the existing version's drill provenance explicit. Never create a drill reading here.
function measureReplay() {
  console.log('release-readings: running the replay (this takes minutes by design)…')
  const inputsSha256 = replayFingerprint(repoRoot)
  const replay = replayReading()
  if (inputsSha256 !== replayFingerprint(repoRoot)) throw new Error('Replay inputs changed during measurement')
  return { inputsSha256, ...replay }
}

// Windows workers return only the readings produced here. They never write
// partial rows to the archive. The join runs the live contract a final time.
let joined
if (parts.some(want)) {
  const { measurement } = await import('../ci/measure-release.mjs')
  const operation = parts.find(want)
  joined = measurement(operation, { measureReplay, drillsReading })
  if (!joined) process.exit(0)
}

if (want('--record') || want('--record-replay') || joined) {
  if (!joined) {
    const prepared = spawnSync(process.execPath, ['ci/prepare-release.mjs', '--prepare'], { cwd: repoRoot, stdio: 'inherit' })
    if (prepared.status !== 0) throw new Error('Release preparation failed before replay')
  }
  const replay = joined?.replay ?? measureReplay()
  const { inputsSha256 } = replay
  const contract = contractReading()
  const rows = recorded()
  const previous = rows[version]
  if (want('--record-replay') && (previous?.drills?.total !== catalogStats(CATALOG).acceptanceDrills ||
      previous?.drills?.caught !== previous?.drills?.total)) throw new Error('Archived drill count mismatch')
  if (want('--record-replay') && !previous?.drills?.allCaught) throw new Error('No valid archived drills for this version')
  rows[version] = {
    takenAt: new Date().toISOString().replace(/T(\d{2}):(\d{2}).*/, ' $1$2').slice(0, 16),
    head: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
    tableSha: tableSha(),
    replay: {
      inputsSha256, platform: replay.platform, gateRuns: replay.gateRuns,
      caught: replay.caught, total: replay.total, strict: replay.strict, invariantStrict: replay.invariantStrict,
      variantsCaught: replay.variantsCaught, variantsTotal: replay.variantsTotal,
      catalogUnits: replay.catalogUnits, catalogVariants: replay.catalogVariants,
      misses: replay.misses, probeOnlyUnits: replay.probeOnlyUnits,
    },
    contract: { services: contract.services, required: contract.required, worlds: contract.worlds, collisions: contract.collisions },
    drills: want('--record-replay')
      ? { head: previous.head, takenAt: previous.takenAt, ...previous.drills }
      : joined?.drills ?? drillsReading(),
  }
  writeFileSync(readingsPath, `${JSON.stringify({
    note: 'the two readings a release carries, written by `npm run release:readings`; `npm run test:readings` (and the publish job) refuse a version without them. Do not hand-edit.',
    versions: rows,
  }, null, 2)}\n`, 'utf8')
  console.log(`release-readings: recorded ${version} — replay ${replay.caught}/${replay.total} entries with a replay arm (variants ${replay.variantsCaught}/${replay.variantsTotal}, strict ${replay.strict}, [invariant] ${replay.invariantStrict}), catalog ${replay.catalogUnits}/${replay.catalogVariants}, contract ${contract.services} names / ${contract.worlds} worlds / ${contract.collisions} collision(s)`)
  process.exit(0)
}

const refreshContract = want('--record-contract')
if (!want('--check') && !refreshContract) {
  console.error('release-readings: expected --record, --record-replay, --record-contract or --check')
  process.exit(2)
}

const record = existsSync(readingsPath) ? JSON.parse(readFileSync(readingsPath, 'utf8')) : {}
const row = record.versions?.[version]
const problems = []
if (row === undefined) {
  problems.push(`no recorded readings for ${version} — run \`npm run release:readings\` and commit ci/release-readings.json`)
} else {
  if (row.tableSha !== tableSha()) {
    problems.push(`${version}'s replay row was taken against a different ruler (recorded ${row.tableSha}, this tree ${tableSha()}) — the number no longer describes these units; re-record`)
  }
  const contract = contractReading()
  if (!contract.green) problems.push('the contract gate is red on this tree — the release cannot carry its own reading')
  if (refreshContract) {
    // Keep the original replay and drill provenance. Validate all three
    // readings before writing, and require a matching host-contract.json.
    if (contract.driftLines) problems.push('update the host contract before refreshing its reading')
    row.contract = {
      services: contract.services, required: contract.required, worlds: contract.worlds, collisions: contract.collisions,
      head: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
    }
  }
  if (row.contract.required && JSON.stringify(row.contract.required) !== JSON.stringify(contract.required)) {
    problems.push('required pinned service names changed since the contract reading')
  }
  if (contract.collisions !== row.contract.collisions || contract.services !== row.contract.services || contract.worlds !== row.contract.worlds) {
    problems.push(`the contract reading moved since it was recorded: now ${contract.services} names / ${contract.worlds} worlds / ${contract.collisions} collision(s), recorded ${row.contract.services} / ${row.contract.worlds} / ${row.contract.collisions}`)
  }
  // Actual denominators: the recorded row must describe today's catalog sizes, not a historical 20.
  const liveStats = catalogStats(CATALOG)
  if (row.replay.total !== liveStats.replayUnits || row.replay.variantsTotal !== liveStats.replayVariants) {
    problems.push(`recorded replay denominator (${row.replay.total} entries / ${row.replay.variantsTotal} variants) differs from live catalog (${liveStats.replayUnits} entries / ${liveStats.replayVariants} variants with a replay arm)`)
  }
  if (row.replay.catalogUnits !== liveStats.catalogUnits || row.replay.catalogVariants !== liveStats.catalogVariants) {
    problems.push(`recorded catalog size (${row.replay.catalogUnits}/${row.replay.catalogVariants}) differs from live catalog (${liveStats.catalogUnits}/${liveStats.catalogVariants})`)
  }
  if (row.replay.platform !== 'win32' || row.replay.caught !== row.replay.total || row.replay.variantsCaught !== row.replay.variantsTotal) {
    problems.push('the release requires a complete Windows replay without misses')
  }
  const expectedMisses = row.replay.total - row.replay.caught
  if (row.replay.caught < 0 || row.replay.caught > row.replay.total) problems.push(`replay caught ${row.replay.caught} outside 0..${row.replay.total}`)
  if (row.replay.misses.length !== expectedMisses) {
    problems.push(`replay ${row.replay.caught}/${row.replay.total} has ${row.replay.misses.length} listed miss(es), expected ${expectedMisses} — every uncaught entry must be named with its reason`)
  }
  for (const miss of row.replay.misses) {
    if (miss.plants.length === 0) problems.push(`${miss.label ?? miss.id ?? 'a unit'} is uncaught with no reason recorded`)
  }
  const growth = JSON.parse(readFileSync(join(repoRoot, 'ci', 'corpus-growth.json'), 'utf8'))
  if (row.drills === undefined || row.drills === null) {
    problems.push('no drills reading recorded — a release must carry both rulers (replay + fault injection)')
  } else if (row.drills.total < growth.drillCount || row.drills.caught !== row.drills.total || !row.drills.allCaught) {
    problems.push(`drills ${row.drills.caught}/${row.drills.total} (allCaught=${row.drills.allCaught}) — release requires ${growth.drillCount}/${growth.drillCount} CAUGHT`)
  }
  const current = row.replay.inputsSha256 === replayFingerprint(repoRoot)
  console.log('release-readings: replay ' + (current ? 'inputs match' : 'HISTORICAL ONLY — current inputs UNVERIFIED; run --record-replay on Windows'))
  const drillText = row.drills === undefined || row.drills === null ? 'none' : `${row.drills.caught}/${row.drills.total}`
  const probeOnlyText = Array.isArray(row.replay.probeOnlyUnits) && row.replay.probeOnlyUnits.length > 0 ? ` (probe-only entries: ${row.replay.probeOnlyUnits.join(' ')})` : ''
  console.log(`release-readings: ${version} @ ${row.head} — replay ${row.replay.caught}/${row.replay.total} replayable entries (variants ${row.replay.variantsCaught}/${row.replay.variantsTotal}, strict ${row.replay.strict}, [invariant] ${row.replay.invariantStrict}), catalog ${row.replay.catalogUnits} entries / ${row.replay.catalogVariants} variants${probeOnlyText}, archived drills ${drillText} @ ${row.drills?.head ?? row.head}, contract @ ${row.contract.head ?? row.head}: ${row.contract.services} names / ${row.contract.worlds} worlds / ${row.contract.collisions} collision(s)`)
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`release-readings: ${problem}`)
  process.exit(1)
}
if (refreshContract) {
  writeFileSync(readingsPath, JSON.stringify(record, null, 2) + '\n')
  console.log(`release-readings: refreshed host contract at ${row.contract.head}, retained replay and drills at ${row.head}`)
}
console.log('release-readings: archive checks passed; live drills are a separate release preflight')
