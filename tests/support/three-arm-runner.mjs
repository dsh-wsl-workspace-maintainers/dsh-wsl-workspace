import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertTestDriver } from './driver-contract.mjs'

const ARM_IDS = Object.freeze(['A', 'B', 'C'])
const VERDICTS = new Set(['PASS', 'FAIL', 'BLOCKED'])

function errorInfo (error) {
  return {
    name: error?.name ?? 'Error',
    code: error?.code ?? null,
    message: String(error?.message ?? error),
    ...(typeof error?.stderr === 'string' ? { stderr: error.stderr } : {}),
    ...(typeof error?.stderrBase64 === 'string' ? { stderrBase64: error.stderrBase64 } : {}),
  }
}

function blockedError (code, message, cause) {
  const error = new Error(message, { cause })
  error.code = code
  return error
}

// By cause: an absent machine is BLOCKED, a reachable system that refuses is FAIL. ENOENT and
// MODULE_NOT_FOUND are deliberately absent — widening this set would turn every broken import into a
// green "not this machine". Bridge codes split the same way: no base/key is absent, HTTP is a failure.
const BLOCKED_CODES = new Set([
  'WSL_UNAVAILABLE',
  'WINDOWS_REQUIRED',
  'HOST_CLOSURE_MISSING',
  'BRIDGE_BASE_MISSING',
  'BRIDGE_KEY_MISSING',
])

function verdictForError (error) {
  return BLOCKED_CODES.has(error?.code) ? 'BLOCKED' : 'FAIL'
}

// `provider`, `realm`, `argv` and `exitCode` are the scenario's claims, marked as such; the driver only produces `session`, `cwd` and `modelRequests`. A declared realm is not proof of a realm.
export const ROW_PROVENANCE = Object.freeze({
  provider: 'declared',
  realm: 'declared',
  argv: 'declared',
  exitCode: 'declared',
  sideEffects: 'declared',
  session: 'observed',
  cwd: 'observed',
  modelRequests: 'observed',
})

function telemetryOf (driver) {
  if (typeof driver?.telemetry?.snapshot !== 'function') return []
  try { return driver.telemetry.snapshot() } catch { return [] }
}

function lastValue (records, key, predicate = value => value !== null && value !== undefined) {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    if (predicate(records[index]?.[key])) return records[index][key]
  }
  return undefined
}

function armRecord (arm, session, result, records, extra = {}) {
  const sideEffects = result.sideEffects ?? records.flatMap(record => Array.isArray(record.sideEffects) ? record.sideEffects : [])
  const modelRequests = result.modelRequests ?? records.flatMap(record => Array.isArray(record.modelRequests) ? record.modelRequests : [])
  return {
    arm,
    session: session?.sessionId ?? null,
    cwd: session?.cwd ?? null,
    provider: result.provider ?? lastValue(records, 'provider', value => typeof value === 'string' && value !== '') ?? null,
    realm: result.realm ?? lastValue(records, 'realm', value => typeof value === 'string' && value !== '') ?? null,
    argv: result.argv ?? lastValue(records, 'argv', value => Array.isArray(value) && value.length > 0) ?? [],
    exitCode: result.exitCode ?? lastValue(records, 'exitCode', Number.isInteger) ?? null,
    sideEffects,
    modelRequests,
    verdict: result.verdict ?? (result.ok === false ? 'FAIL' : 'PASS'),
    provenance: ROW_PROVENANCE,
    ...extra,
  }
}

function assertScenario (scenario) {
  if (scenario === null || typeof scenario !== 'object' || typeof scenario.run !== 'function') {
    throw new TypeError('scenario must provide run({ arm, driver, session, prepared })')
  }
  if (typeof scenario.prepare !== 'function') throw new TypeError('scenario must provide prepare({ arm })')
}

/**
 * A -> B -> C, one driver session each. C is blocked when A or B failed and its driver is never created; a
 * C that failed after A and B passed stays eligible with its reason: the direction the arm exists to report.
 */
export async function runThreeArms ({ scenario, driverFactory, argv = process.argv.slice(2), onArm } = {}) {
  assertScenario(scenario)
  if (typeof driverFactory !== 'function') throw new TypeError('driverFactory must be a function')

  const rows = []
  const prerequisites = () => rows.slice(0, 2).filter(row => row.verdict !== 'PASS').map(row => `${row.arm}=${row.verdict}`).join(', ')

  for (const arm of ARM_IDS) {
    if (arm === 'C' && prerequisites() !== '') {
      const row = armRecord(arm, null, { verdict: 'BLOCKED', provider: null, realm: null, argv: [], exitCode: null, sideEffects: [], modelRequests: [] }, [], {
        attributionEligible: false,
        detail: `not run: prerequisite arm(s) ${prerequisites()}; C cannot be used for attribution`,
      })
      rows.push(row)
      onArm?.(row)
      continue
    }

    let driver
    let session
    let prepared
    let result
    try {
      prepared = await scenario.prepare({ arm, argv })
      driver = await driverFactory({ arm, argv, prepared })
      assertTestDriver(driver)
      session = await driver.createSession({ cwd: prepared.cwd, preset: prepared.preset ?? 'three-arm' })
      result = await scenario.run({ arm, driver, session, prepared, argv })
      if (result === null || typeof result !== 'object') throw new TypeError(`scenario result for arm ${arm} must be an object`)
      if (!VERDICTS.has(result.verdict ?? 'PASS')) throw new TypeError(`invalid verdict for arm ${arm}`)
    } catch (error) {
      result = {
        ok: false,
        verdict: verdictForError(error),
        detail: String(error?.message ?? error),
        error: errorInfo(error),
        ...(typeof error?.stderr === 'string' ? { stderr: error.stderr } : {}),
        ...(typeof error?.stderrBase64 === 'string' ? { stderrBase64: error.stderrBase64 } : {}),
      }
    }

    let closeError
    if (session !== undefined && driver !== undefined) {
      try { await driver.closeSession({ sessionId: session.sessionId }) } catch (error) { closeError = error }
    }
    let cleanupError
    if (typeof prepared?.cleanup === 'function') {
      try { await prepared.cleanup() } catch (error) { cleanupError = error }
    }
    if (closeError !== undefined || cleanupError !== undefined) {
      const error = closeError ?? cleanupError
      result = {
        ...result,
        ok: false,
        verdict: 'FAIL',
        detail: `${result.detail ?? 'arm completed'}; cleanup failed: ${String(error?.message ?? error)}`,
        error: errorInfo(error),
      }
    }

    const row = armRecord(arm, session, result, telemetryOf(driver), {
      attributionEligible: arm === 'C' && result.verdict !== 'BLOCKED',
      driver: driver === undefined ? null : {
        name: driver.constructor?.name ?? 'driver',
        carried: driver.carried ?? null,
      },
      ...(result.detail !== undefined ? { detail: result.detail } : {}),
      ...(result.error !== undefined ? { error: result.error } : {}),
      ...(typeof result.stderr === 'string' ? { stderr: result.stderr } : {}),
      ...(typeof result.stderrBase64 === 'string' ? { stderrBase64: result.stderrBase64 } : {}),
    })
    rows.push(row)
    onArm?.(row)
  }

  const failed = rows.filter(row => row.verdict === 'FAIL')
  const blocked = rows.filter(row => row.verdict === 'BLOCKED')
  const cRow = rows[2]
  const attributionReason = cRow === undefined || cRow.verdict === 'PASS'
    ? ''
    : cRow.verdict === 'BLOCKED'
      ? (prerequisites() || cRow.detail || 'C was not run')
      : `C=FAIL: ${cRow.detail ?? 'no detail'}`
  return {
    scenario: scenario.name ?? '(unnamed)',
    verdict: failed.length > 0 ? 'FAILED' : blocked.length > 0 ? 'BLOCKED' : 'PASSED',
    exitCode: failed.length > 0 ? 1 : blocked.length > 0 ? 2 : 0,
    attribution: {
      eligible: cRow?.attributionEligible === true && cRow.verdict !== 'BLOCKED',
      reason: attributionReason,
    },
    fields: ROW_PROVENANCE,
    arms: rows,
  }
}

export { ARM_IDS, blockedError, verdictForError }

export function parseRunnerArgs (argv) {
  let scenario = 'neutral-boundary'
  let driver = 'in-process'
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--scenario' || value === '--driver') {
      const next = argv[++index]
      if (next === undefined || next.startsWith('--')) throw new TypeError(`${value} requires a value`)
      if (value === '--scenario') scenario = next
      else driver = next
    } else if (value.startsWith('--scenario=')) {
      scenario = value.slice('--scenario='.length)
    } else if (value.startsWith('--driver=')) {
      driver = value.slice('--driver='.length)
    } else if (!value.startsWith('-')) {
      scenario = value
    } else {
      throw new TypeError(`unknown runner argument: ${value}`)
    }
  }
  if (scenario !== 'neutral-boundary') throw new TypeError(`unknown scenario: ${scenario}`)
  if (!['in-process', 'backroom'].includes(driver)) throw new TypeError(`unknown driver: ${driver}`)
  return { scenario, driver }
}

async function main () {
  const argv = process.argv.slice(2)
  let options
  try {
    options = parseRunnerArgs(argv)
  } catch (error) {
    console.error(JSON.stringify({ verdict: 'BLOCKED', detail: String(error?.message ?? error) }))
    process.exitCode = 2
    return
  }
  const [{ InProcessDriver }, { BackroomDriver }, { createTelemetry }, { neutralBoundaryScenario }] = await Promise.all([
    import('./drivers/in-process.mjs'),
    import('./drivers/backroom.mjs'),
    import('./telemetry.mjs'),
    import('./scenarios/neutral-boundary.mjs'),
  ])
  const report = await runThreeArms({
    scenario: neutralBoundaryScenario(),
    argv,
    driverFactory: ({ arm, argv: driverArgv, prepared }) => {
      const telemetry = createTelemetry({ arm, argv: driverArgv })
      if (options.driver === 'backroom') {
        return new BackroomDriver({
          arm,
          telemetry,
          baseUrl: process.env.DSH_BACKROOM_BASE,
          key: process.env.DSH_BACKROOM_SESSION_KEY,
          preset: process.env[`DSH_BACKROOM_BRIDGE_PRESET_${arm}`] ?? process.env.DSH_BACKROOM_BRIDGE_PRESET,
        })
      }
      return new InProcessDriver({ ...prepared.driverOptions, arm, telemetry })
    },
  })
  for (const row of report.arms) console.log(JSON.stringify(row))
  console.log(JSON.stringify({
    scenario: report.scenario,
    verdict: report.verdict,
    exitCode: report.exitCode,
    attribution: report.attribution,
    fields: report.fields,
  }))
  process.exitCode = report.exitCode
}

if (process.argv[1] !== undefined && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  main().catch(error => {
    console.error(JSON.stringify({ verdict: 'FAILED', error: errorInfo(error) }))
    process.exitCode = 1
  })
}
