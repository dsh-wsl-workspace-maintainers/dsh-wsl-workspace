// A read-only workflow on measure/v<version> produces one verified row.
// Only a clean, identical checkout may import it. The resulting release
// commit still goes through checks, all live drills and the full preflight.
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { fingerprint } from './preflight.mjs'
import { replayFingerprint } from '../scripts/replay-inputs.mjs'
import { CATALOG, catalogStats, unitLabel } from '../tests/replay/defects.mjs'
import { sectionOf } from '../scripts/unwrap-prose.mjs'
import { createHash } from 'node:crypto'

const archive = 'ci/release-readings.json'
const read = file => readFileSync(file, 'utf8')
const pkg = JSON.parse(read('package.json'))
const run = (exe, args) => execFileSync(exe, args, { encoding: 'utf8', stdio: 'pipe', windowsHide: true })
const git = (...args) => run('git', args).trim()
const digest = text => createHash('sha256').update(text).digest('hex')
function check(ok, stage) {
  if (!ok) throw new Error('Invalid release measurement: ' + stage)
}

export function binding(env = process.env) {
  const sha = git('rev-parse', 'HEAD')
  check(env.GITHUB_ACTIONS === 'true' && env.GITHUB_EVENT_NAME === 'push' &&
    env.GITHUB_REPOSITORY === 'dsh-wsl-workspace-maintainers/dsh-wsl-workspace' &&
    env.GITHUB_REF === 'refs/heads/measure/v' + pkg.version &&
    env.GITHUB_WORKFLOW_REF === env.GITHUB_REPOSITORY + '/.github/workflows/release-measure.yml@' + env.GITHUB_REF &&
    sha === env.GITHUB_SHA && sha === env.GITHUB_WORKFLOW_SHA &&
    /^[1-9]\d*$/.test(env.GITHUB_RUN_ID) && /^[1-9]\d*$/.test(env.GITHUB_RUN_ATTEMPT), 'workflow identity')
  check(!git('status', '--porcelain'), 'dirty checkout')
  return { sha, digest: fingerprint(sha), run: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT }
}

export function joinParts(target, replayPart, drillPart, inputs = replayFingerprint('.')) {
  for (const [part, kind] of [[replayPart, 'replay'], [drillPart, 'drills']]) {
    check(part?.kind === kind && isDeepStrictEqual(part.target, target), kind + ' identity')
  }
  return validateReadings(target.sha, replayPart.value, drillPart.value, inputs)
}

function validateReadings(sha, replay, drills, inputs) {
  const live = catalogStats(CATALOG)
  const count = n => Number.isSafeInteger(n) && n >= 0 && n <= live.replayUnits
  check(replay?.inputsSha256 === inputs && replay.platform === 'win32' &&
    count(replay.strict) && count(replay.invariantStrict) && replay.invariantStrict <= replay.strict &&
    /^[a-f0-9]{7,40}$/.test(replay.head) && sha.startsWith(replay.head) &&
    replay.total === live.replayUnits && replay.caught === replay.total &&
    replay.variantsTotal === live.replayVariants && replay.variantsCaught === replay.variantsTotal &&
    replay.catalogUnits === live.catalogUnits && replay.catalogVariants === live.catalogVariants &&
    Array.isArray(replay.misses) && !replay.misses.length &&
    isDeepStrictEqual(replay.probeOnlyUnits, CATALOG.filter(u => !u.variants.some(v => v.replay)).map(unitLabel)) &&
    Number.isSafeInteger(replay.gateRuns) && replay.gateRuns >= live.replayVariants, 'partial replay')
  check(drills?.total === live.acceptanceDrills && drills.caught === drills.total &&
    drills.allCaught === true && /^drills-[\dTZ-]+\.json$/.test(drills.file), 'partial drills')
  return { replay, drills }
}

export function measurement(operation, { measureReplay, drillsReading }) {
  const target = binding()
  if (operation === '--join-measurements') {
    return joinParts(target, JSON.parse(process.env.REPLAY_PART), JSON.parse(process.env.DRILL_PART))
  }
  check(['--measure-replay', '--measure-drills'].includes(operation) && process.platform === 'win32', 'Windows worker')
  const kind = operation === '--measure-replay' ? 'replay' : 'drills'
  const value = kind === 'replay' ? measureReplay() : drillsReading()
  check(value && isDeepStrictEqual(binding(), target), 'worker inputs changed')
  appendFileSync(process.env.GITHUB_OUTPUT, 'part=' + JSON.stringify({ target, kind, value }) + '\n')
}

// Both ends of the rehearsal consume the identical single-JSON interface.
// npm lifecycle stdout is never an input to this parser.
export function preview(mode, output) {
  const result = JSON.parse(output)
  check(result.mode === mode && result.version === pkg.version && result.desktop === 'accepted' &&
    (mode === '--prepare' || mode === '--candidate' && result.replay === 'current') &&
    result.failures?.length === 0, 'preparation or Desktop')
  check(result.pack && result.notes, 'missing preview')
  const { bytes, files, integrity } = result.pack
  check(Number.isSafeInteger(files) && files > 0 && Number.isSafeInteger(bytes) && bytes > 0 &&
    /^sha512-[a-zA-Z0-9+/]{86}==$/.test(integrity), 'pack summary')
  for (const [lang, file] of [['zh', 'CHANGELOG.zh.md'], ['en', 'CHANGELOG.md']]) {
    const text = sectionOf(read(file), pkg.version)
    check(text.trim() && result.notes[lang] === digest(text), 'release notes')
  }
  return { name: pkg.name, version: pkg.version, size: bytes, entryCount: files, integrity, notes: result.notes }
}

export function prepare(mode) {
  try {
    return preview(mode, run(process.execPath, ['ci/prepare-release.mjs', mode]))
  } catch (error) {
    if (error.stdout) {
      try {
        const { failures } = JSON.parse(error.stdout)
        if (Array.isArray(failures)) console.error('Failed checks: ' + failures.join(', '))
        const panels = String(error.stderr).match(/(?:zh|en) help panel version/g)
        if (panels) console.error(panels.join(', '))
      } catch { /* no raw lifecycle output */ }
    }
    if (error.message.startsWith('Invalid release measurement:')) throw error
    throw new Error('Release preparation or preview validation failed')
  }
}

export function changeOnlyCurrent(before, after, version = pkg.version) {
  const { versions: old, note } = JSON.parse(before)
  const { versions: current, ...metadata } = JSON.parse(after)
  check(old && current && !Array.isArray(old) && !Array.isArray(current) &&
    Object.keys(metadata).length === 1 && typeof metadata.note === 'string' && metadata.note === note, 'archive metadata')
  const row = current[version]
  check(row && !isDeepStrictEqual(row, old[version]), 'missing new measurement')
  delete old[version]
  delete current[version]
  check(isDeepStrictEqual(old, current), 'other release rows changed')
  return row
}

export function verifyChange(sha, before, data) {
  const row = changeOnlyCurrent(before, data)
  check(/^[a-f0-9]{7,40}$/.test(row.head) && sha.startsWith(row.head), 'stale row')
  validateReadings(sha, { ...row.replay, head: row.head }, row.drills, replayFingerprint('.'))
}

function exportResult(file) {
  const sha = git('rev-parse', 'HEAD')
  const data = read(archive)
  verifyChange(sha, run('git', ['show', 'HEAD:' + archive]), data)
  check(git('diff', '--name-only', 'HEAD') === archive, 'archive scope')
  const summary = prepare('--candidate')
  check(isDeepStrictEqual(summary, JSON.parse(process.env.EXPECTED_PREVIEW)), 'package or notes changed')
  writeFileSync(file, JSON.stringify({ sha, digest: fingerprint(sha), data, summary }) + '\n', { flag: 'wx' })
}

export function importResult(file) {
  const artifact = read(file)
  const { sha, digest: sourceDigest, data, summary } = JSON.parse(artifact)
  check(!git('status', '--porcelain') && sha === git('rev-parse', 'HEAD') && fingerprint(sha) === sourceDigest, 'source checkout')
  const before = read(archive)
  verifyChange(sha, before, data)
  try {
    writeFileSync(archive, data)
    check(isDeepStrictEqual(summary, prepare('--candidate')), 'preview differs')
    check(git('diff', '--name-only', 'HEAD') === archive, 'unexpected rebuild changes')
    // Remember the exact verified artifact in this checkout, outside the tree.
    // Never accept this local receipt as a cloud preflight result.
    writeFileSync(git('rev-parse', '--git-path', 'release-import-' + sha), digest(artifact))
  } catch (error) {
    writeFileSync(archive, before)
    throw error
  }
}

if (import.meta.main) {
  const [operation, file, ...rest] = process.argv.slice(2)
  try {
    if (operation === 'candidate') {
      // Use the very same consumer here, before scheduling any Windows gates.
      // The summary describes the package, never authorizes publication.
      check(file === undefined, 'arguments')
      console.log(JSON.stringify(prepare('--candidate')))
    } else if (!file || rest.length) throw new Error('Invalid release measurement: arguments')
    else if (operation === 'preview') {
      binding()
      const summary = prepare('--prepare')
      appendFileSync(file, 'preview=' + JSON.stringify(summary) + '\n')
    } else if (operation === 'export') exportResult(file)
    else if (operation === 'import') importResult(file)
    else throw new Error('Invalid operation')
  } catch (error) {
    console.error(error.message.startsWith('Invalid release measurement:') ? error.message : 'Release measurement failed: ' + operation)
    process.exitCode = 1
  }
}
