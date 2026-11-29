import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, TOOL_NAME } from '../../src/host/wsl-jobs.ts'
import { fakeContext } from '../support/fake-context.ts'

function reader (text) {
  return { readFrom: from => ({ text: text.slice(from), nextOffset: text.length, lossy: false }) }
}

test('the background producer supplies independent output pull-sources to the registry', async () => {
  const registered = new Map()
  const specs = []
  const process = {
    status: 'running',
    exitCode: null,
    signal: null,
    done: new Promise(() => {}),
    readOutput: () => ({ delta: '', lossy: false }),
    kill: () => true,
    observed: { stdout: reader('out\n'), stderr: reader('err\n') },
  }
  const ctx = fakeContext({
    tools: { register: tool => registered.set(tool.name, tool) },
    shell: {
      resolve: request => ({ spec: request }),
      start: () => process,
    },
    jobs: { start: spec => { specs.push(spec); spec.run(); return 'job-1' } },
    shellEnv: { collect: () => ({ DSH_SESSION_ID: 'session-1' }) },
  })
  apply(ctx, { timeoutMs: 1000 })
  const tool = registered.get(TOOL_NAME)
  assert.ok(tool)
  const value = await tool.execute({ command: 'printf hello' }, {
    agent: { id: 'session-1', session: { header: { cwd: '\\\\wsl.localhost\\Ubuntu\\home\\tester\\ws' } } },
  })
  assert.deepEqual(value, { jobId: 'job-1' })
  assert.equal(specs.length, 1)
  assert.equal(specs[0].output.length, 2)
  assert.deepEqual(specs[0].output.map(source => source.read(0).text), ['out\n', 'err\n'])
  assert.deepEqual(specs[0].output.map(source => source.read(4).text), ['', ''])
})
