import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertTestDriver } from '../driver-contract.mjs'
import { BackroomDriver } from './backroom.mjs'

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

test('BackroomDriver promotes bridge telemetry into the shared recorder', async () => {
  const driver = new BackroomDriver({
    baseUrl: 'http://127.0.0.1:9999',
    key: 'test-key',
    fetch: async () => response({
      ok: true,
      value: { results: [] },
      telemetry: {
        sessionId: 's1', cwd: 'D:/Temp', provider: 'ForgePanelController', realm: 'root',
        argv: ['forgePanel.branches', 's1'], exitCode: 0, sideEffects: [{ service: 'forgePanel', method: 'branches' }],
        modelRequests: [],
      },
    }),
  })
  await driver.callService({ sessionId: 's1', service: 'forgePanel', method: 'branches', args: [] })
  const record = driver.telemetry.snapshot().at(-1)
  assert.equal(record.provider, 'ForgePanelController')
  assert.equal(record.realm, 'root')
  assert.deepEqual(record.argv, ['forgePanel.branches', 's1'])
  assert.deepEqual(record.sideEffects, [{ service: 'forgePanel', method: 'branches' }])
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

test('BackroomDriver telemetry redacts the key and request bodies', () => {
  const driver = new BackroomDriver({ baseUrl: 'http://127.0.0.1:9999', key: 'super-secret', fetch: async () => response({ ok: true, value: {} }) })
  driver.telemetry.record({ type: 'bridge/dispatchTool', params: { calls: [{ arguments: '{"token":"body-secret"}' }] } })
  const text = JSON.stringify(driver.telemetry.snapshot())
  assert.equal(text.includes('super-secret'), false)
  assert.equal(text.includes('body-secret'), false)
})
