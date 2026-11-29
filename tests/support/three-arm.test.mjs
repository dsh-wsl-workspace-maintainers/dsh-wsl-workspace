import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTelemetry } from './telemetry.mjs'
import { blockedError, parseRunnerArgs, runThreeArms } from './three-arm-runner.mjs'
import { EXPECTED_BRANCH, PROBE_TEXT, forgeBranchesScenario } from './scenarios/forge-branches.mjs'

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
      type: 'session/create', sessionId, cwd, provider: 'FakeHost', realm: 'root', argv: ['fake-driver', this.arm],
    })
    return this.session
  }

  async dispatchTool ({ sessionId, calls }) {
    const call = calls[0]
    const value = call.name === 'read'
      ? { lines: [{ text: PROBE_TEXT }] }
      : {
          cwd: this.session.cwd,
          exitCode: this.state.bashFailArms.has(this.arm) ? 2 : 0,
          stdout: { text: this.state.bashFailArms.has(this.arm) ? '' : `${PROBE_TEXT}\n${this.state.prepared.get(this.arm).linuxCwd}\nmain\n${EXPECTED_BRANCH}\n` },
          stderr: { text: this.state.bashFailArms.has(this.arm) ? 'bash failed exactly\n' : this.arm === 'C' ? 'git stderr exactly\nsecond line\n' : '' },
        }
    this.telemetry.record({
      type: 'tool/dispatch', sessionId, cwd: this.session.cwd, provider: 'FakeTools',
      realm: this.arm === 'B' || this.arm === 'C' ? 'wsl-world' : 'root',
      argv: [call.name, ...Object.values(JSON.parse(call.arguments))], exitCode: value.exitCode,
      sideEffects: [{ name: call.name }], modelRequests: [],
    })
    return { results: [{ callId: call.id, result: { isError: false, value, content: [] } }] }
  }

  async callService ({ sessionId, service, method }) {
    assert.equal(service, 'forgePanel')
    assert.equal(method, 'branches')
    this.state.serviceCalls.push(this.arm)
    this.telemetry.record({
      type: 'service/call', sessionId, cwd: this.session.cwd, provider: 'FakeForgePanel', realm: 'root',
      argv: ['forgePanel.branches', sessionId], exitCode: 0, sideEffects: [], modelRequests: [],
    })
    if (this.state.forgeFailArms.has(this.arm)) throw new Error(`forge failed on ${this.arm}`)
    return { current: 'main', branches: ['main', EXPECTED_BRANCH] }
  }

  async closeSession ({ sessionId }) {
    this.state.closed.push(this.arm)
    this.telemetry.record({ type: 'session/close', sessionId, cwd: this.session.cwd, provider: 'FakeHost', realm: 'root' })
  }
}

function harness ({ forgeFailArms = [], bashFailArms = [], wslUnavailable = false } = {}) {
  const state = {
    created: [],
    closed: [],
    serviceCalls: [],
    prepared: new Map(),
    cleanups: [],
    forgeFailArms: new Set(forgeFailArms),
    bashFailArms: new Set(bashFailArms),
  }
  const prepare = async ({ arm }) => {
    if (arm !== 'A' && wslUnavailable) throw blockedError('WSL_UNAVAILABLE', 'WSL is not installed')
    const cwd = arm === 'A' ? 'C:\\scratch\\forge-a' : `\\\\wsl.localhost\\Ubuntu\\tmp\\forge-${arm.toLowerCase()}`
    const linuxCwd = arm === 'A' ? undefined : `/tmp/forge-${arm.toLowerCase()}`
    const value = {
      cwd,
      preset: 'three-arm',
      withWorld: arm !== 'A',
      linuxCwd,
      probeFile: arm === 'A' ? undefined : `${cwd}\\three-arm-probe.txt`,
      cleanup: async () => { state.cleanups.push(arm) },
    }
    state.prepared.set(arm, value)
    return value
  }
  return {
    state,
    scenario: forgeBranchesScenario({ prepare }),
    driverFactory: ({ arm }) => new FakeDriver(state, arm),
  }
}

function assertRowShape (row) {
  for (const field of REQUIRED_FIELDS) assert.ok(Object.hasOwn(row, field), `missing ${field}`)
  assert.equal(typeof row.arm, 'string')
  assert.ok(row.session === null || typeof row.session === 'string')
  assert.ok(row.cwd === null || typeof row.cwd === 'string')
  assert.ok(row.provider === null || typeof row.provider === 'string')
  assert.ok(row.realm === null || typeof row.realm === 'string')
  assert.ok(Array.isArray(row.argv))
  assert.ok(row.exitCode === null || Number.isInteger(row.exitCode))
  assert.ok(Array.isArray(row.sideEffects))
  assert.ok(Array.isArray(row.modelRequests))
  assert.ok(['PASS', 'FAIL', 'BLOCKED'].includes(row.verdict))
}

test('telemetry keeps argv as an argument vector while redacting sensitive values', () => {
  const telemetry = createTelemetry({ arm: 'A', argv: ['node', 'runner.mjs'] })
  telemetry.record({ argv: ['forgePanel.branches', 'session-1', '--token', 'secret-value'] })
  assert.deepEqual(telemetry.snapshot()[0].argv, ['forgePanel.branches', 'session-1', '--token', '[redacted]'])
})

test('runner defaults to the neutral scenario and requires explicit backroom opt-in', () => {
  assert.deepEqual(parseRunnerArgs([]), { scenario: 'neutral-boundary', driver: 'in-process' })
  assert.deepEqual(parseRunnerArgs(['--driver', 'backroom', '--scenario=forge-branches']), {
    scenario: 'forge-branches', driver: 'backroom',
  })
  assert.deepEqual(parseRunnerArgs(['--driver=in-process']), { scenario: 'neutral-boundary', driver: 'in-process' })
  assert.deepEqual(parseRunnerArgs(['--scenario=neutral-boundary']), { scenario: 'neutral-boundary', driver: 'in-process' })
  assert.throws(() => parseRunnerArgs(['--driver=unknown']), /unknown driver/)
  assert.throws(() => parseRunnerArgs(['--driver']), /requires a value/)
  assert.throws(() => parseRunnerArgs(['--unknown']), /unknown runner argument/)
})

test('fake driver runs all three forge-branches arms and emits the telemetry row schema', async () => {
  const h = harness()
  const report = await runThreeArms({ scenario: h.scenario, driverFactory: h.driverFactory, argv: ['fake-run'] })

  assert.equal(report.verdict, 'PASSED')
  assert.equal(report.exitCode, 0)
  assert.deepEqual(report.arms.map(row => row.arm), ['A', 'B', 'C'])
  assert.deepEqual(h.state.created, ['A', 'B', 'C'])
  assert.deepEqual(h.state.closed, ['A', 'B', 'C'])
  assert.deepEqual(h.state.serviceCalls, ['A', 'B', 'C'])
  assert.deepEqual(h.state.cleanups, ['A', 'B', 'C'])
  assert.equal(report.attribution.eligible, true)
  for (const row of report.arms) assertRowShape(row)
  assert.equal(report.arms[1].realm, 'wsl-world')
  assert.equal(report.arms[2].stderr, 'git stderr exactly\nsecond line\n')
  assert.equal(Buffer.from(report.arms[2].stderrBase64, 'base64').toString('utf8'), report.arms[2].stderr)
  assert.ok(report.arms[1].sideEffects.some(effect => effect.name === 'read'))
})

test('A or B red blocks C and prevents C from being used for attribution', async t => {
  for (const failArm of ['A', 'B']) {
    await t.test(`fail ${failArm}`, async () => {
      const h = harness(failArm === 'A' ? { forgeFailArms: ['A'] } : { bashFailArms: ['B'] })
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
      assert.deepEqual(h.state.created, failArm === 'A' ? ['A', 'B'] : ['A', 'B'])
      assert.ok(!h.state.serviceCalls.includes('C'))
      assert.ok(!h.state.cleanups.includes('C'))
    })
  }
})

test('positive control passes only when A, B, and C all pass', async () => {
  const h = harness()
  const report = await runThreeArms({ scenario: h.scenario, driverFactory: h.driverFactory })
  assert.deepEqual(report.arms.map(row => row.verdict), ['PASS', 'PASS', 'PASS'])
  assert.equal(report.attribution.eligible, true)
})

test('real WSL unavailability is explicit BLOCKED and never a green or SKIP result', async () => {
  const h = harness({ wslUnavailable: true })
  const report = await runThreeArms({ scenario: h.scenario, driverFactory: h.driverFactory })

  assert.equal(report.verdict, 'BLOCKED')
  assert.equal(report.exitCode, 2)
  assert.deepEqual(report.arms.map(row => row.verdict), ['PASS', 'BLOCKED', 'BLOCKED'])
  assert.equal(report.arms[1].error.code, 'WSL_UNAVAILABLE')
  assert.equal(report.arms[2].detail.includes('prerequisite'), true)
  assert.equal(JSON.stringify(report).includes('SKIP'), false)
  assert.deepEqual(h.state.created, ['A'])
})

test('forge-branches scenario rejects an invalid C workspace instead of passing it', async () => {
  const h = harness()
  const driver = new FakeDriver(h.state, 'C')
  const session = await driver.createSession({ cwd: 'C:\\scratch\\not-wsl', preset: 'three-arm' })
  const result = await h.scenario.run({
    arm: 'C', driver, session, prepared: { cwd: session.cwd, withWorld: true },
  })
  assert.equal(result.ok, false)
  assert.match(result.detail, /WSL UNC/)
})
