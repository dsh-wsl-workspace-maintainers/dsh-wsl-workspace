import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTelemetry } from './telemetry.mjs'
import { parseRunnerArgs, runThreeArms, verdictForError } from './three-arm-runner.mjs'
import { neutralBoundaryScenario } from './scenarios/neutral-boundary.mjs'

const REQUIRED_FIELDS = ['arm', 'session', 'cwd', 'provider', 'realm', 'argv', 'exitCode', 'sideEffects', 'modelRequests', 'verdict', 'provenance']

/** The A-shaped driver: a real directory, a WSL-only tool the root realm must refuse. */
function fakeDriver (harness, arm) {
  const session = { sessionId: `session-${arm}`, cwd: `C:/scratch/${arm.toLowerCase()}`, preset: 'three-arm' }
  return {
    async createSession ({ cwd }) { session.cwd = cwd; harness.created.push(arm); return session },
    async dispatchTool ({ calls }) {
      return { results: calls.map(call => ({ callId: call.id, result: { isError: true, error: { code: 'UNKNOWN_TOOL' } } })) }
    },
    async callService ({ method }) {
      if (harness.failArms.has(arm)) throw new Error(`workingDirectory.${method} failed on ${arm}`)
      return session.cwd
    },
    async closeSession () { harness.closed.push(arm) },
  }
}

function fakeHarness ({ failArms = [], failC = false } = {}) {
  const harness = { created: [], closed: [], cleanups: [], failArms: new Set(failArms), failC }
  const scenario = {
    name: 'neutral-boundary',
    prepare: async ({ arm }) => ({ cwd: `C:/scratch/${arm.toLowerCase()}`, preset: 'three-arm', cleanup: async () => { harness.cleanups.push(arm) } }),
    run: async ({ arm, driver, session }) => {
      if (harness.failC && arm === 'C') throw new Error('host service refused the WSL path')
      if (harness.failArms.has(arm)) throw new Error(`arm ${arm} failed`)
      const cwd = await driver.callService({ sessionId: session.sessionId, service: 'workingDirectory', method: 'ensure', args: [] })
      return { ok: cwd === session.cwd, provider: 'host', realm: 'root', argv: ['workingDirectory.ensure'], exitCode: 0 }
    },
  }
  return { harness, scenario, driverFactory: ({ arm }) => fakeDriver(harness, arm) }
}

test('telemetry keeps argv as an argument vector while redacting sensitive values', () => {
  const telemetry = createTelemetry({ arm: 'A', argv: ['node', 'runner.mjs'] })
  telemetry.record({ argv: ['workingDirectory.get', 'session-1', '--token', 'secret-value'] })
  assert.deepEqual(telemetry.snapshot()[0].argv, ['workingDirectory.get', 'session-1', '--token', '[redacted]'])
})

test('runner accepts only the neutral scenario and requires explicit backroom opt-in', () => {
  assert.deepEqual(parseRunnerArgs([]), { scenario: 'neutral-boundary', driver: 'in-process' })
  assert.deepEqual(parseRunnerArgs(['--driver', 'backroom', '--scenario=neutral-boundary']), {
    scenario: 'neutral-boundary', driver: 'backroom',
  })
  assert.deepEqual(parseRunnerArgs(['--driver=in-process']), { scenario: 'neutral-boundary', driver: 'in-process' })
  assert.throws(() => parseRunnerArgs(['--scenario=unknown']), /unknown scenario/)
  assert.throws(() => parseRunnerArgs(['--driver=unknown']), /unknown driver/)
  assert.throws(() => parseRunnerArgs(['--driver']), /requires a value/)
  assert.throws(() => parseRunnerArgs(['--unknown']), /unknown runner argument/)
})

// By cause, not by "anything environmental": widening this set would turn a broken import or a bridge that
// answered with a refusal into a green "not this machine".
test('only an absent machine is BLOCKED; a broken apparatus or a reachable bridge is FAIL', () => {
  for (const code of ['WSL_UNAVAILABLE', 'WINDOWS_REQUIRED', 'HOST_CLOSURE_MISSING', 'BRIDGE_BASE_MISSING', 'BRIDGE_KEY_MISSING']) {
    assert.equal(verdictForError({ code }), 'BLOCKED', code)
  }
  for (const code of ['ENOENT', 'MODULE_NOT_FOUND', 'BRIDGE_HTTP_ERROR', 'BRIDGE_ERROR', 'BRIDGE_RESPONSE_INVALID', null, undefined]) {
    assert.equal(verdictForError({ code }), 'FAIL', String(code))
  }
})

test('A or B red blocks C and prevents C from being used for attribution', async t => {
  for (const failArm of ['A', 'B']) {
    await t.test(`fail ${failArm}`, async () => {
      const h = fakeHarness({ failArms: [failArm] })
      const report = await runThreeArms({ scenario: h.scenario, driverFactory: h.driverFactory })

      assert.equal(report.verdict, 'FAILED')
      assert.equal(report.exitCode, 1)
      assert.equal(report.arms[0].verdict, failArm === 'A' ? 'FAIL' : 'PASS')
      assert.equal(report.arms[1].verdict, failArm === 'B' ? 'FAIL' : 'PASS')
      assert.equal(report.arms[2].verdict, 'BLOCKED')
      assert.equal(report.arms[2].session, null)
      assert.equal(report.attribution.eligible, false)
      assert.match(report.attribution.reason, new RegExp(`${failArm}=FAIL`))
      assert.deepEqual(h.harness.created, ['A', 'B'])
      assert.deepEqual(h.harness.closed, ['A', 'B'])
      assert.deepEqual(h.harness.cleanups, ['A', 'B'])
      for (const row of report.arms) for (const field of REQUIRED_FIELDS) assert.ok(Object.hasOwn(row, field), `missing ${field}`)
    })
  }
})

// The direction the arm exists to report: A and B worked, C did not. C stays eligible and the reason names
// the failure instead of being swallowed as a red row. The declared/observed split is asserted on the rows
// this run produced: a literal provider/realm is a claim, not a measurement.
test('A/B pass with C red keeps C eligible, says why, and marks declared fields as declared', async () => {
  const h = fakeHarness({ failC: true })
  const report = await runThreeArms({ scenario: h.scenario, driverFactory: h.driverFactory })

  assert.equal(report.verdict, 'FAILED')
  assert.equal(report.exitCode, 1)
  assert.deepEqual(report.arms.map(row => row.verdict), ['PASS', 'PASS', 'FAIL'])
  assert.equal(report.attribution.eligible, true)
  assert.match(report.attribution.reason, /^C=FAIL: host service refused the WSL path$/)
  assert.match(report.arms[2].detail, /host service refused/)
  assert.deepEqual(h.harness.created, ['A', 'B', 'C'])
  assert.deepEqual(h.harness.closed, ['A', 'B', 'C'])
  assert.deepEqual(h.harness.cleanups, ['A', 'B', 'C'])
  for (const row of report.arms) {
    assert.equal(row.provenance.provider, 'declared')
    assert.equal(row.provenance.realm, 'declared')
    assert.equal(row.provenance.modelRequests, 'observed')
    assert.deepEqual(row.modelRequests, [], 'the in-process driver never asks a model')
  }
  assert.deepEqual(report.fields, report.arms[0].provenance)
})

// The real prepare path, not a hand-thrown code: an absent distribution is BLOCKED on Linux (ENOENT) and on Windows (WSL_E_DISTRO_NOT_FOUND) alike, never a red arm or a SKIP.
test('the real prepare reports a missing WSL distribution as BLOCKED, never FAIL or SKIP', async t => {
  const previous = process.env.WSL_COMPAT_DISTRO
  process.env.WSL_COMPAT_DISTRO = `dsh-three-arm-missing-${process.pid}`
  t.after(() => {
    if (previous === undefined) delete process.env.WSL_COMPAT_DISTRO
    else process.env.WSL_COMPAT_DISTRO = previous
  })
  const h = fakeHarness()
  const report = await runThreeArms({ scenario: neutralBoundaryScenario(), driverFactory: h.driverFactory })

  assert.equal(report.verdict, 'BLOCKED')
  assert.equal(report.exitCode, 2)
  assert.equal(report.arms[1].verdict, 'BLOCKED')
  assert.equal(report.arms[1].error.code, 'WSL_UNAVAILABLE')
  assert.equal(report.arms[2].verdict, 'BLOCKED')
  assert.equal(report.arms[2].session, null)
  // The unit bucket installs no pinned closure, so A is legitimately BLOCKED there; the manual arm runs
  // it with the closure and the real host. B is the assertion this test exists for.
  assert.ok(['PASS', 'BLOCKED'].includes(report.arms[0].verdict), `unexpected A verdict: ${report.arms[0].verdict}`)
  assert.deepEqual(h.harness.created, report.arms[0].verdict === 'PASS' ? ['A'] : [])
  assert.equal(JSON.stringify(report).includes('SKIP'), false)
})