import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  TestDriver,
  abortError,
  assertTestDriver,
  enforceOutputLimit,
  withDriverLimits,
} from '../driver-contract.mjs'
import { InProcessDriver } from './in-process.mjs'
import { createTelemetry } from '../telemetry.mjs'

function fakeModules (overrides = {}) {
  const calls = { sessions: [], boots: [], dispatches: [], ensures: [], shutdowns: 0 }
  const tools = {
    execute: async input => {
      calls.dispatches.push(input)
      return { results: [{ callId: input.calls[0]?.id, result: { isError: false, value: { exitCode: 0 }, content: [] } }], additionalContexts: [], concluded: false }
    },
    get: () => ({ execute: async () => { throw new Error('direct tool.execute must not be reached') } }),
  }
  const workingDirectory = {
    ensure: async (agent, signal) => { calls.ensures.push({ agent, signal }); return agent.session.header.cwd },
    dangerous: async () => { throw new Error('arbitrary reflection must not be reached') },
  }
  const modules = {
    SESSION_FORMAT_VERSION: 1,
    Session: {
      create: (id, parent, header) => {
        calls.sessions.push({ id, parent, header })
        return { id, header }
      },
    },
    createLaunchEnvironmentSnapshot: value => value,
    runProfile: async options => {
      calls.boots.push(options)
      return {
        ctx: {
          get: (name, strict) => {
            if (name === 'loader') return { await: async () => {} }
            if (name === 'tools') return tools
            if (name === 'workingDirectory') return workingDirectory
            if (strict !== false) throw new Error(`unexpected service: ${name}`)
            return undefined
          },
        },
        shutdown: { shutdown: async () => { calls.shutdowns += 1 } },
      }
    },
    ...overrides,
  }
  return { modules, calls, tools, workingDirectory }
}

async function makeDriver (t, options = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'dsh-driver-test-'))
  const previousHome = process.env.DSH_HOME
  const fake = fakeModules(options.modules)
  const driver = new InProcessDriver({
    arm: 'offline-test',
    homeRoot: scratch,
    profileRows: ['    - id: fake-profile'],
    worldRows: ['    - id: fake-world'],
    modules: fake.modules,
    ...options,
  })
  let closed = false
  t.after(async () => {
    if (!closed) {
      try { await driver.closeSession({ sessionId: driver.activeSessionId }) } catch { /* already closed or failed */ }
    }
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(scratch, { recursive: true, force: true })
  })
  const session = await driver.createSession({ cwd: process.cwd(), preset: options.preset ?? 'offline' })
  driver.activeSessionId = session.sessionId
  return { driver, session, fake, scratch, close: async () => { await driver.closeSession(session); closed = true } }
}

test('the driver contract fails closed when a fake driver misses a method', async () => {
  assert.throws(() => assertTestDriver({ createSession () {} }), error => error.code === 'DRIVER_METHOD_MISSING')
  const driver = new TestDriver()
  await assert.rejects(driver.dispatchTool({}), error => error.code === 'DRIVER_NOT_IMPLEMENTED')
})

test('the driver contract positive control accepts all four methods', () => {
  const driver = {
    createSession () {},
    dispatchTool () {},
    callService () {},
    closeSession () {},
  }
  assert.equal(assertTestDriver(driver), driver)
})

test('driver operations propagate cancellation and timeout through the work signal', async () => {
  const controller = new AbortController()
  let cancellationSignal
  const cancelled = withDriverLimits(signal => {
    cancellationSignal = signal
    return new Promise(() => {})
  }, { signal: controller.signal, label: 'cancel test' })
  controller.abort()
  await assert.rejects(cancelled, error => error.code === 'ABORTED' && error.name === 'AbortError')
  assert.equal(cancellationSignal.aborted, true)

  let timeoutSignal
  await assert.rejects(withDriverLimits(signal => {
    timeoutSignal = signal
    return new Promise(() => {})
  }, { timeoutMs: 5, label: 'timeout test' }), error => error.code === 'TIMEOUT' && error.name === 'TimeoutError')
  assert.equal(timeoutSignal.aborted, true)

  const preAborted = new AbortController()
  preAborted.abort()
  await assert.rejects(withDriverLimits(() => assert.fail('must not start'), { signal: preAborted.signal }), error => error.code === 'ABORTED')
})

test('output limits count UTF-8 bytes and reject oversized results', () => {
  assert.equal(enforceOutputLimit('é', 2), 'é')
  assert.throws(() => enforceOutputLimit('é', 1), error => error.code === 'OUTPUT_LIMIT')
  assert.throws(() => enforceOutputLimit({ value: '1234' }, 8), error => error.code === 'OUTPUT_LIMIT')
})

test('InProcessDriver boots a temp profile, creates a real-shaped session, and dispatches only through tools.execute', async t => {
  const { driver, session, fake, close } = await makeDriver(t)
  assert.equal(fake.calls.boots.length, 1)
  assert.equal(fake.calls.sessions.length, 1)
  assert.equal(fake.calls.sessions[0].header.cwd, process.cwd())
  assert.equal(fake.calls.sessions[0].header.id, session.sessionId)
  const overlay = readFileSync(fake.calls.boots[0].patchFiles[0], 'utf8')
  assert.match(overlay, /^- insert:/)
  assert.ok(existsSync(join(fake.calls.boots[0].environment[0].values.DSH_HOME, 'profiles', 'offline', 'package.json')))

  const calls = [{ type: 'tool-call', id: 'call-1', name: 'read', arguments: '{"file_path":"README.md"}' }]
  const result = await driver.dispatchTool({ sessionId: session.sessionId, calls })
  assert.equal(result.results[0].callId, 'call-1')
  assert.equal(fake.calls.dispatches.length, 1)
  assert.equal(fake.calls.dispatches[0].calls, calls)
  assert.equal(fake.calls.dispatches[0].agent.session.id, session.sessionId)
  assert.ok(fake.calls.dispatches[0].signal instanceof AbortSignal)

  await driver.callService({ sessionId: session.sessionId, service: 'workingDirectory', method: 'ensure', args: [] })
  assert.equal(fake.calls.ensures.length, 1)
  assert.equal(fake.calls.ensures[0].agent.session.id, session.sessionId)
  await assert.rejects(driver.callService({
    sessionId: session.sessionId, service: 'workingDirectory', method: 'dangerous', args: [],
  }), error => error.code === 'SERVICE_METHOD_DENIED')

  const telemetry = driver.telemetry.snapshot()
  assert.equal(telemetry[0].arm, 'offline-test')
  assert.equal(telemetry[0].sessionId, session.sessionId)
  assert.equal(telemetry[0].cwd, process.cwd())
  for (const field of ['provider', 'realm', 'argv', 'exitCode', 'sideEffects', 'modelRequests']) {
    assert.ok(Object.hasOwn(telemetry[0], field), `telemetry is missing ${field}`)
  }

  const bootHome = fake.calls.boots[0].environment[0].values.DSH_HOME
  await close()
  assert.equal(fake.calls.shutdowns, 1)
  assert.equal(existsSync(bootHome), false)
})

test('InProcessDriver enforces output limits on the real dispatch boundary', async t => {
  const fake = fakeModules()
  fake.modules = {
    ...fake.modules,
    runProfile: async options => ({
      ctx: { get: name => name === 'loader' ? { await: async () => {} } : { execute: async () => 'x'.repeat(64) } },
      shutdown: async () => {},
    }),
  }
  const { driver, session } = await makeDriver(t, { modules: fake.modules, maxOutputBytes: 8 })
  await assert.rejects(driver.dispatchTool({
    sessionId: session.sessionId,
    calls: [{ id: 'call-1', name: 'read', arguments: '{}' }],
  }), error => error.code === 'OUTPUT_LIMIT')
})

test('InProcessDriver aborts the tools signal when its dispatch deadline expires', async t => {
  let observedSignal
  const fake = fakeModules()
  fake.modules = {
    ...fake.modules,
    runProfile: async () => ({
      ctx: {
        get: name => name === 'loader' ? { await: async () => {} } : {
          execute: input => {
            observedSignal = input.signal
            return new Promise(() => {})
          },
        },
      },
      shutdown: async () => {},
    }),
  }
  const { driver, session } = await makeDriver(t, { modules: fake.modules, timeoutMs: 5 })
  await assert.rejects(driver.dispatchTool({
    sessionId: session.sessionId,
    calls: [{ id: 'call-1', name: 'read', arguments: '{}' }],
  }), error => error.code === 'TIMEOUT')
  assert.equal(observedSignal.aborted, true)
})

test('telemetry redacts credentials, prompt bodies, and secret argv values by default', () => {
  const telemetry = createTelemetry({ arm: 'redaction', argv: ['node', '--token', 'argv-secret', 'script.mjs'] })
  telemetry.record({
    type: 'tool/dispatch',
    sessionId: 'session-1',
    cwd: process.cwd(),
    provider: 'tools',
    realm: 'root',
    argv: ['tool', '--password=hunter2'],
    exitCode: 0,
    sideEffects: [{ command: 'curl -H "Authorization: Bearer bearer-secret" https://example.test', args: { apiKey: 'key-secret' } }],
    modelRequests: [{ provider: 'fake', model: 'fake', messages: [{ role: 'user', content: 'prompt-secret' }] }],
  })
  const text = JSON.stringify(telemetry.snapshot())
  for (const secret of ['argv-secret', 'hunter2', 'bearer-secret', 'key-secret', 'prompt-secret']) {
    assert.equal(text.includes(secret), false, `${secret} leaked into telemetry`)
  }
  assert.match(text, /\[redacted\]/)
})

test('abortError preserves the caller reason as its cause', () => {
  const reason = new Error('stop')
  const error = abortError(reason)
  assert.equal(error.code, 'ABORTED')
  assert.equal(error.cause, reason)
})
