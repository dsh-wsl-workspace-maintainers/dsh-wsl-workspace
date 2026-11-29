import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InProcessDriver } from './drivers/in-process.mjs'
import { BackroomDriver } from './drivers/backroom.mjs'
import { runThreeArms } from './three-arm-runner.mjs'

function fakeModules () {
  const tools = {
    execute: async ({ calls }) => ({
      results: [{
        callId: calls[0].id,
        result: { isError: false, value: { exitCode: 0, stdout: { text: 'EQUIVALENT\n' }, stderr: { text: '' } }, content: [] },
      }],
    }),
  }
  const workingDirectory = { get: session => session.header.cwd }
  return {
    SESSION_FORMAT_VERSION: 1,
    Session: { create: (id, _parent, header) => ({ id, header }) },
    createLaunchEnvironmentSnapshot: value => value,
    runProfile: async () => ({
      ctx: {
        get: (name, strict) => {
          if (name === 'loader') return { await: async () => {} }
          if (name === 'tools') return tools
          if (name === 'workingDirectory') return workingDirectory
          if (strict !== false) throw new Error(`unexpected service: ${name}`)
          return undefined
        },
      },
      shutdown: { shutdown: async () => {} },
    }),
  }
}

const scenario = {
  name: 'driver-equivalence',
  prepare: async () => ({ cwd: process.cwd(), preset: 'equivalence' }),
  run: async ({ driver, session }) => {
    const dispatched = await driver.dispatchTool({
      sessionId: session.sessionId,
      calls: [{ id: 'equivalence-call', name: 'bash', arguments: '{"command":"printf EQUIVALENT"}' }],
    })
    const cwd = await driver.callService({ sessionId: session.sessionId, service: 'workingDirectory', method: 'get', args: [] })
    const value = dispatched.results[0].result.value
    return {
      ok: value.exitCode === 0 && value.stdout.text === 'EQUIVALENT\n' && cwd === session.cwd,
      provider: 'equivalence-host',
      realm: 'root',
      argv: ['bash', '-lc', 'printf EQUIVALENT'],
      exitCode: value.exitCode,
      detail: 'same scenario result',
    }
  },
}

async function runWith (kind, homeRoot) {
  return runThreeArms({
    scenario,
    driverFactory: ({ arm }) => {
      if (kind === 'in-process') {
        return new InProcessDriver({ arm, homeRoot, modules: fakeModules(), profileRows: [], worldRows: [] })
      }
      let remote
      const fetch = async (_url, options) => {
        const { op, params } = JSON.parse(options.body)
        let value
        if (op === 'createSession') {
          remote = new InProcessDriver({ arm, homeRoot, modules: fakeModules(), profileRows: [], worldRows: [] })
          value = await remote.createSession(params)
        } else {
          value = await remote[op](params)
        }
        return Response.json({ ok: true, value, telemetry: remote.telemetry.snapshot().at(-1) })
      }
      return new BackroomDriver({ arm, baseUrl: 'http://127.0.0.1:9999', key: 'test-key', fetch })
    },
  })
}

function normalize (report) {
  return {
    ...report,
    arms: report.arms.map(({ session: _session, ...row }) => row),
  }
}

test('the same three-arm scenario is equivalent through InProcessDriver and BackroomDriver', async t => {
  const homeRoot = mkdtempSync(join(tmpdir(), 'dsh-driver-equivalence-'))
  t.after(() => rmSync(homeRoot, { recursive: true, force: true }))
  const inProcess = await runWith('in-process', homeRoot)
  const backroom = await runWith('backroom', homeRoot)

  assert.equal(inProcess.verdict, 'PASSED')
  assert.equal(backroom.verdict, 'PASSED')
  assert.deepEqual(normalize(backroom), normalize(inProcess))
  for (const row of backroom.arms) {
    assert.deepEqual(row.modelRequests, [])
    assert.ok(row.sideEffects.some(effect => effect.name === 'bash'))
  }
})
