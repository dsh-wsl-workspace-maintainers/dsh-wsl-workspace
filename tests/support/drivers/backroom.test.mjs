import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertTestDriver } from '../driver-contract.mjs'
import { runThreeArms } from '../three-arm-runner.mjs'
import { BackroomDriver } from './backroom.mjs'
import { InProcessDriver } from './in-process.mjs'

function response (value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

test('BackroomDriver implements the shared four-method contract', () => {
  const driver = new BackroomDriver({ baseUrl: 'http://127.0.0.1:9999', key: 'test-key', fetch: async () => response({ ok: true, value: {} }) })
  assert.equal(assertTestDriver(driver), driver)
})

test('BackroomDriver requires an explicit loopback base instead of guessing the random host port', () => {
  const previous = process.env.DSH_BACKROOM_BASE
  delete process.env.DSH_BACKROOM_BASE
  try {
    assert.throws(() => new BackroomDriver({ key: 'test-key', fetch: async () => response({ ok: true }) }),
      error => error.code === 'BRIDGE_BASE_MISSING')
  } finally {
    if (previous === undefined) delete process.env.DSH_BACKROOM_BASE
    else process.env.DSH_BACKROOM_BASE = previous
  }
})

test('BackroomDriver refuses to send without a key', async () => {
  let called = false
  const driver = new BackroomDriver({ baseUrl: 'http://127.0.0.1:9999', key: '', fetch: async () => { called = true; return response({ ok: true }) } })
  await assert.rejects(driver.createSession({ cwd: 'D:/Temp' }), error => error.code === 'BRIDGE_KEY_MISSING')
  assert.equal(called, false)
})

test('BackroomDriver posts the versioned envelope and returns only value', async () => {
  const requests = []
  const driver = new BackroomDriver({
    baseUrl: 'http://127.0.0.1:9999/',
    key: 'test-key',
    arm: 'A',
    fetch: async (url, options) => {
      requests.push({ url, options })
      return response({ ok: true, value: { sessionId: 's1', cwd: 'D:/Temp' }, telemetry: { modelRequests: [] } })
    },
  })
  const value = await driver.createSession({ cwd: 'D:/Temp', preset: 'standard' })
  assert.deepEqual(value, { sessionId: 's1', cwd: 'D:/Temp' })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'http://127.0.0.1:9999/dsh-backroom/bridge')
  assert.equal(requests[0].options.method, 'POST')
  assert.equal(requests[0].options.headers['x-backroom-key'], 'test-key')
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    op: 'createSession',
    params: { arm: 'A', cwd: 'D:/Temp', preset: 'standard' },
  })
  assert.ok(requests[0].options.signal instanceof AbortSignal)
})

test('BackroomDriver maps cancellation and timeout to the bridge signalMs wire field', async () => {
  const requests = []
  const driver = new BackroomDriver({
    baseUrl: 'http://127.0.0.1:9999',
    key: 'test-key',
    fetch: async (_url, options) => {
      requests.push(JSON.parse(options.body))
      return response({ ok: true, value: { results: [] } })
    },
  })
  await driver.dispatchTool({
    sessionId: 's1',
    calls: [],
    signal: new AbortController().signal,
    timeoutMs: 1234,
  })
  assert.deepEqual(requests[0], {
    op: 'dispatchTool',
    params: { sessionId: 's1', calls: [], signalMs: 1234 },
  })
  assert.equal(Object.hasOwn(requests[0].params, 'signal'), false)
  assert.equal(Object.hasOwn(requests[0].params, 'timeoutMs'), false)
})

test('BackroomDriver promotes neutral workingDirectory telemetry into the shared recorder', async () => {
  const driver = new BackroomDriver({
    baseUrl: 'http://127.0.0.1:9999',
    key: 'test-key',
    fetch: async () => response({
      ok: true,
      value: 'D:/Temp',
      telemetry: {
        sessionId: 's1', cwd: 'D:/Temp', provider: 'host', realm: 'root',
        argv: ['workingDirectory.get'], exitCode: 0, sideEffects: [{ service: 'workingDirectory', method: 'get' }],
        modelRequests: [],
      },
    }),
  })
  await driver.callService({ sessionId: 's1', service: 'workingDirectory', method: 'get', args: [] })
  const record = driver.telemetry.snapshot().at(-1)
  assert.equal(record.provider, 'host')
  assert.equal(record.realm, 'root')
  assert.deepEqual(record.argv, ['workingDirectory.get'])
  assert.deepEqual(record.sideEffects, [{ service: 'workingDirectory', method: 'get' }])
  assert.deepEqual(record.modelRequests, [])
})

test('BackroomDriver maps bridge and HTTP failures to contract errors', async () => {
  const driver = new BackroomDriver({
    baseUrl: 'http://127.0.0.1:9999',
    key: 'test-key',
    fetch: async () => response({ ok: false, error: 'SERVICE_METHOD_DENIED', message: 'denied' }, 403),
  })
  await assert.rejects(driver.callService({ sessionId: 's1', service: 'fs', method: 'read', args: [] }),
    error => error.code === 'SERVICE_METHOD_DENIED' && /denied/.test(error.message))

  const invalid = new BackroomDriver({ baseUrl: 'http://127.0.0.1:9999', key: 'test-key', fetch: async () => new Response('not-json', { status: 200 }) })
  await assert.rejects(invalid.closeSession({ sessionId: 's1' }), error => error.code === 'BRIDGE_RESPONSE_INVALID')
})

test('BackroomDriver aborts the fetch signal when the caller cancels', async () => {
  let observed
  const driver = new BackroomDriver({
    baseUrl: 'http://127.0.0.1:9999',
    key: 'test-key',
    fetch: async (_url, options) => {
      observed = options.signal
      return new Promise(() => {})
    },
  })
  const controller = new AbortController()
  const pending = driver.dispatchTool({ sessionId: 's1', calls: [], signal: controller.signal, timeoutMs: 1000 })
  controller.abort()
  await assert.rejects(pending, error => error.code === 'ABORTED')
  assert.equal(observed.aborted, true)
})

test('the backroom transport runs a scenario through the four operations and declares its world', async () => {
  const scenario = {
    name: 'backroom-transport',
    prepare: async () => ({ cwd: 'D:/Temp', preset: 'transport' }),
    run: async ({ driver, session }) => {
      const dispatched = await driver.dispatchTool({
        sessionId: session.sessionId,
        calls: [{ id: 'transport-call', name: 'bash', arguments: '{"command":"printf EQUIVALENT"}' }],
      })
      const cwd = await driver.callService({ sessionId: session.sessionId, service: 'workingDirectory', method: 'get', args: [] })
      const value = dispatched.results[0].result.value
      return { ok: value.exitCode === 0 && value.stdout.text === 'EQUIVALENT\n' && cwd === session.cwd, provider: 'transport-stub', realm: 'root', argv: ['bash'], exitCode: value.exitCode }
    },
  }
  // A stub that answers the four-method contract and records what reached it. It is not a second world.
  const ops = []
  const fetch = async (_url, options) => {
    const { op, params } = JSON.parse(options.body)
    ops.push({ op, params })
    if (op === 'createSession') return response({ ok: true, value: { sessionId: 'session-stub', cwd: params.cwd, preset: params.preset } })
    if (op === 'dispatchTool') {
      return response({ ok: true, value: { results: params.calls.map(call => ({ callId: call.id, result: { isError: false, value: { exitCode: 0, stdout: { text: 'EQUIVALENT\n' } } } })) } })
    }
    return response({ ok: true, value: op === 'callService' ? 'D:/Temp' : null })
  }
  const report = await runThreeArms({ scenario, driverFactory: ({ arm }) => new BackroomDriver({ arm, baseUrl: 'http://127.0.0.1:9999', key: 'test-key', fetch }) })

  assert.equal(report.verdict, 'PASSED')
  for (let arm = 0; arm < 3; arm += 1) {
    assert.deepEqual(ops.slice(arm * 4, arm * 4 + 4).map(entry => entry.op), ['createSession', 'dispatchTool', 'callService', 'closeSession'])
  }
  assert.equal(typeof ops[0].params.cwd, 'string')
  assert.equal(ops[0].params.preset, 'transport')
  assert.equal(JSON.stringify(ops).includes('worldRows'), false, 'the local world must not be on the wire')
  assert.deepEqual(report.arms[0].modelRequests, [])
  assert.deepEqual(report.arms[0].driver.carried, { presetSource: 'remote-installed', worldRows: false, profileRows: false })
  assert.deepEqual(new InProcessDriver({ arm: 'A' }).carried, { presetSource: 'local-declared', worldRows: true, profileRows: true })
})

test('BackroomDriver telemetry redacts the key and request bodies', () => {
  const driver = new BackroomDriver({ baseUrl: 'http://127.0.0.1:9999', key: 'super-secret', fetch: async () => response({ ok: true, value: {} }) })
  driver.telemetry.record({ type: 'bridge/dispatchTool', params: { calls: [{ arguments: '{"token":"body-secret"}' }] } })
  const text = JSON.stringify(driver.telemetry.snapshot())
  assert.equal(text.includes('super-secret'), false)
  assert.equal(text.includes('body-secret'), false)
})
