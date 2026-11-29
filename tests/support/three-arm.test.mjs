import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTelemetry } from './telemetry.mjs'
import { blockedError, parseRunnerArgs, runThreeArms } from './three-arm-runner.mjs'

const REQUIRED_FIELDS = ['arm', 'session', 'cwd', 'provider', 'realm', 'argv', 'exitCode', 'sideEffects', 'modelRequests', 'verdict']

class FakeDriver {
  constructor (state, arm) {
    this.state = state
    this.arm = arm
    this.telemetry = createTelemetry({ arm, argv: ['fake-driver', arm] })
    this.session = undefined
  }

  async createSession ({ cwd, preset }) {
    const sessionId = `session-${this.arm}`
    this.session = { sessionId, cwd, preset }
    this.state.created.push(this.arm)
    this.telemetry.record({
      type: 'session/create', sessionId, cwd, provider: 'host', realm: 'root', argv: ['workingDirectory.get'],
    })
    return this.session
  }

  async dispatchTool () {
    return { results: [] }
  }

  async callService ({ service, method }) {
    assert.equal(service, 'workingDirectory')
    assert.equal(method, 'get')
    if (this.state.failArms.has(this.arm)) throw new Error(`workingDirectory.get failed on ${this.arm}`)
    return this.session.cwd
  }

  async closeSession ({ sessionId }) {
    this.state.closed.push(this.arm)
    this.telemetry.record({ type: 'session/close', sessionId, cwd: this.session.cwd, provider: 'host', realm: 'root' })
  }
}

function harness ({ failArms = [], wslUnavailable = false } = {}) {
  const state = { created: [], closed: [], cleanups: [], failArms: new Set(failArms) }
  const scenario = {
    name: 'neutral-boundary',
    prepare: async ({ arm }) => {
      if (arm !== 'A' && wslUnavailable) throw blockedError('WSL_UNAVAILABLE', 'WSL is not installed')
      return {
        cwd: `C:/scratch/${arm.toLowerCase()}`,
        preset: 'three-arm',
        cleanup: async () => { state.cleanups.push(arm) },
      }
    },
    run: async ({ driver, session }) => {
      const cwd = await driver.callService({ sessionId: session.sessionId, service: 'workingDirectory', method: 'get', args: [] })
      return { ok: cwd === session.cwd, provider: 'host', realm: 'root', argv: ['workingDirectory.get'], exitCode: 0 }
    },
  }
  return { state, scenario, driverFactory: ({ arm }) => new FakeDriver(state, arm) }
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

test('A or B red blocks C and prevents C from being used for attribution', async t => {
  for (const failArm of ['A', 'B']) {
    await t.test(`fail ${failArm}`, async () => {
      const h = harness({ failArms: [failArm] })
      const report = await runThreeArms({ scenario: h.scenario, driverFactory: h.driverFactory })

      assert.equal(report.verdict, 'FAILED')
      assert.equal(report.exitCode, 1)
      assert.equal(report.arms[0].verdict, failArm === 'A' ? 'FAIL' : 'PASS')
      assert.equal(report.arms[1].verdict, failArm === 'B' ? 'FAIL' : 'PASS')
      assert.equal(report.arms[2].verdict, 'BLOCKED')
      assert.equal(report.arms[2].session, null)
      assert.equal(report.arms[2].attributionEligible, false)
      assert.equal(report.attribution.eligible, false)
      assert.match(report.attribution.reason, new RegExp(`${failArm}=FAIL`))
      assert.deepEqual(h.state.created, ['A', 'B'])
      assert.deepEqual(h.state.closed, ['A', 'B'])
      assert.deepEqual(h.state.cleanups, ['A', 'B'])
      for (const row of report.arms) for (const field of REQUIRED_FIELDS) assert.ok(Object.hasOwn(row, field), `missing ${field}`)
    })
  }
})

test('real WSL unavailability is explicit BLOCKED and never a green or SKIP result', async () => {
  const h = harness({ wslUnavailable: true })
  const report = await runThreeArms({ scenario: h.scenario, driverFactory: h.driverFactory })

  assert.equal(report.verdict, 'BLOCKED')
  assert.equal(report.exitCode, 2)
  assert.deepEqual(report.arms.map(row => row.verdict), ['PASS', 'BLOCKED', 'BLOCKED'])
  assert.equal(report.arms[1].error.code, 'WSL_UNAVAILABLE')
  assert.match(report.arms[2].detail, /prerequisite/)
  assert.equal(JSON.stringify(report).includes('SKIP'), false)
  assert.deepEqual(h.state.created, ['A'])
})
