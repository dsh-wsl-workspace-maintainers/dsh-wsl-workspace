// #155/#156. Exercise the installed consumers with recording service doubles.
// These checks stop at the service boundary. They make no claim about Desktop or WSL.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hostModule } from './host-closure.mjs'

function context (t) {
  const handlers = new Map()
  return {
    handlers,
    reflect: { provide () {} },
    on: (name, fn) => handlers.set(name, fn),
    inject: (_, fn) => fn({ effect: () => {} }),
    effect (start) {
      const dispose = start()
      if (typeof dispose === 'function') t.after(() => dispose())
    },
  }
}

export function registerConsumerCalls () {
  test('Office preview checks the workspace path before enabling local rendering', async t => {
    const { namespace: { default: Preview } } = await hostModule('@deepseek-ai/dsh-client-ui-office-frame-forwarding')
    const paths = []
    const preview = new Preview({
      ...context(t),
      sandboxPolicy: { workspaceRoot: '/work' },
      fs: { processPathFromHostPath (path) { paths.push(path) } },
    }, { channelConnectTimeoutMs: 1, operationTimeoutMs: 2 })
    assert.deepEqual(await preview.availability(), { local: false })
    assert.deepEqual(paths, ['/work'])
  })

  test('document_convert resolves the input in the agent directory before conversion', async t => {
    const { namespace: { apply } } = await hostModule('@deepseek-ai/dsh-tool-document')
    let tools
    const reads = []
    apply({
      ...context(t),
      tools: { include (registry) { tools = registry } },
      agents: { list: () => [] },
      get: name => name === 'officeKit' ? {} : undefined,
      workingDirectory: { ensure: () => '/work' },
      fs: {
        resolve (path, { cwd }) { reads.push([path, cwd]); return { displayPath: path } },
        stat: () => undefined,
      },
    }, { activationSkills: [] })
    const convert = tools.get('document_convert')
    await assert.rejects(convert.execute({ input: 'probe.docx', format: 'pdf' }, { agent: {} }), /not found/)
    assert.deepEqual(reads, [['probe.docx', '/work']])
  })

  test('Git policy reads the agent directory on creation', {
    skip: process.platform === 'win32' && 'the host registers no Git policy on Windows',
  }, async t => {
    const { namespace: { apply } } = await hostModule('@deepseek-ai/dsh-sandbox-policy-git')
    const ctx = context(t)
    const paths = []
    apply({
      ...ctx,
      workingDirectory: { get: () => '/work' },
      fs: { resolve (path) { paths.push(path); return {} }, stat: () => undefined },
    })
    await ctx.handlers.get('agent/created')({ agent: { session: {} } })
    assert.deepEqual(paths, ['/work'])
  })

  test('OTel reads the shell mode and describes the active sandbox', async t => {
    const { namespace: { default: OTel } } = await hostModule('@deepseek-ai/dsh-otel')
    const services = {
      shell: { sandboxMode: 'workspace-write' },
      sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
      sandbox: { describe: () => ({ runner: 'probe', enforcement: 'partial' }) },
    }
    const lookups = new Set()
    const otel = new OTel({ ...context(t), get (name) { lookups.add(name); return services[name] } })
    const facts = await otel.settleExecutionEnvironment()
    assert.ok(lookups.has('shell') && lookups.has('sandbox'))
    assert.equal(facts.sandboxMode, 'workspace-write')
    assert.equal(facts.sandboxRunner, 'probe')
  })
}
