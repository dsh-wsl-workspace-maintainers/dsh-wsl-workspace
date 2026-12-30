// #155/#156. Exercise the installed consumers with recording service doubles.
// These checks stop at the service boundary. They make no claim about Desktop or WSL.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hostModule } from './host-closure.mjs'

function consumer(name, title, run, options = {}) {
  test(title, options, async t => {
    const { namespace } = await hostModule(name)
    const handlers = new Map()
    const ctx = {
      handlers, reflect: { provide() {} },
      on: (event, fn) => handlers.set(event, fn),
      inject: (_, fn) => fn({ effect: () => {} }),
      effect(start) {
        const dispose = start()
        if (typeof dispose === 'function') t.after(() => dispose())
      },
    }
    await run(namespace, ctx, [])
  })
}

export function registerConsumerCalls() {
  consumer('@deepseek-ai/dsh-client-ui-office-frame-forwarding',
    'Office preview checks the workspace path before enabling local rendering', async ({ default: Preview }, ctx, paths) => {
    const preview = new Preview({
      ...ctx,
      sandboxPolicy: { workspaceRoot: '/work' },
      fs: { processPathFromHostPath(path) { paths.push(path) } },
    }, { channelConnectTimeoutMs: 1, operationTimeoutMs: 2 })
    assert.deepEqual(await preview.availability(), { local: false })
    assert.deepEqual(paths, ['/work'])
  })

  consumer('@deepseek-ai/dsh-tool-document',
    'document_convert resolves the input in the agent directory before conversion', async ({ apply }, ctx, reads) => {
    let tools
    apply({
      ...ctx,
      tools: { include(registry) { tools = registry } },
      agents: { list: () => [] },
      get: name => name === 'officeKit' ? {} : undefined,
      workingDirectory: { ensure: () => '/work' },
      fs: {
        resolve(path, { cwd }) { reads.push([path, cwd]); return { displayPath: path } },
        stat: () => undefined,
      },
    }, { activationSkills: [] })
    const convert = tools.get('document_convert')
    await assert.rejects(convert.execute({ input: 'probe.docx', format: 'pdf' }, { agent: {} }), /not found/)
    assert.deepEqual(reads, [['probe.docx', '/work']])
  })

  consumer('@deepseek-ai/dsh-sandbox-policy-git',
    'Git policy reads the agent directory on creation', async ({ apply }, ctx, paths) => {
    apply({
      ...ctx,
      workingDirectory: { get: () => '/work' },
      fs: { resolve(path) { paths.push(path); return {} }, stat: () => undefined },
    })
    await ctx.handlers.get('agent/created')({ agent: { session: {} } })
    assert.deepEqual(paths, ['/work'])
  }, { skip: process.platform === 'win32' && 'the host registers no Git policy on Windows' })

  consumer('@deepseek-ai/dsh-otel',
    'OTel reads the shell mode and describes the active sandbox', async ({ default: OTel }, ctx) => {
    const services = {
      shell: { sandboxMode: 'workspace-write' },
      sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
      sandbox: { describe: () => ({ runner: 'probe', enforcement: 'partial' }) },
    }
    const lookups = new Set()
    const otel = new OTel({ ...ctx, get(name) { lookups.add(name); return services[name] } })
    const facts = await otel.settleExecutionEnvironment()
    assert.ok(lookups.has('shell') && lookups.has('sandbox'))
    assert.equal(facts.sandboxMode, 'workspace-write')
    assert.equal(facts.sandboxRunner, 'probe')
  })
}
