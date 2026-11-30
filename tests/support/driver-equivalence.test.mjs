import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InProcessDriver } from './drivers/in-process.mjs'
import { BackroomDriver } from './drivers/backroom.mjs'
import { runThreeArms } from './three-arm-runner.mjs'

const scenario = {
  name: 'backroom-transport',
  prepare: async () => ({ cwd: process.cwd(), preset: 'transport' }),
  run: async ({ driver, session }) => {
    const dispatched = await driver.dispatchTool({
      sessionId: session.sessionId,
      calls: [{ id: 'transport-call', name: 'bash', arguments: '{"command":"printf EQUIVALENT"}' }],
    })
    const cwd = await driver.callService({ sessionId: session.sessionId, service: 'workingDirectory', method: 'get', args: [] })
    const value = dispatched.results[0].result.value
    return {
      ok: value.exitCode === 0 && value.stdout.text === 'EQUIVALENT\n' && cwd === session.cwd,
      provider: 'transport-stub',
      realm: 'root',
      argv: ['bash'],
      exitCode: value.exitCode,
    }
  },
}

/** Answers the four-method contract and records what reached it. A stub, not a second world. */
function remoteStub (cwd) {
  const ops = []
  const reply = value => Response.json({ ok: true, value, telemetry: { modelRequests: [] } })
  return {
    ops,
    fetch: async (_url, options) => {
      const { op, params } = JSON.parse(options.body)
      ops.push({ op, params })
      if (op === 'createSession') return reply({ sessionId: `session-${params.arm}`, cwd: params.cwd, preset: params.preset })
      if (op === 'dispatchTool') {
        return reply({
          results: params.calls.map(call => ({ callId: call.id, result: { isError: false, value: { exitCode: 0, stdout: { text: 'EQUIVALENT\n' } } } })),
        })
      }
      return reply(op === 'callService' ? cwd : null)
    },
  }
}

// The wire is the subject, not the worlds. A stub cannot prove a remote preset equals a local one, so this test does not claim it: `carried` keeps the difference visible and the bodies are checked.
test('the backroom transport carries the four operations and declares the world it does not carry', async () => {
  const stub = remoteStub(process.cwd())
  const report = await runThreeArms({
    scenario,
    driverFactory: ({ arm }) => new BackroomDriver({ arm, baseUrl: 'http://127.0.0.1:9999', key: 'test-key', fetch: stub.fetch }),
  })

  assert.equal(report.verdict, 'PASSED')
  assert.deepEqual(report.arms.map(row => row.verdict), ['PASS', 'PASS', 'PASS'])
  for (let arm = 0; arm < 3; arm += 1) {
    assert.deepEqual(stub.ops.slice(arm * 4, arm * 4 + 4).map(entry => entry.op), ['createSession', 'dispatchTool', 'callService', 'closeSession'])
  }
  assert.equal(typeof stub.ops[0].params.cwd, 'string')
  assert.equal(stub.ops[0].params.preset, 'transport')
  assert.equal(JSON.stringify(stub.ops).includes('worldRows'), false, 'the local world must not be on the wire')
  assert.deepEqual(report.arms[0].driver.carried, { presetSource: 'remote-installed', worldRows: false, profileRows: false })
  assert.deepEqual(report.arms[0].modelRequests, [])
  assert.deepEqual(new InProcessDriver({ arm: 'A' }).carried, { presetSource: 'local-declared', worldRows: true, profileRows: true })
})