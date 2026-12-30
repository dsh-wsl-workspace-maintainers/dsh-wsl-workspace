// A persistent bash once silently ignored run_in_background. Exercise the job
// producer with both the legacy hooks and the 0.2.x registry's pull readers.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, outcomeOf, renderRead, TOOL_NAME } from '../src/host/wsl-jobs.ts'
import { workspaceStore } from './support/workspace-store.ts'
import { fakeContext } from './support/fake-context.ts'

const config = { timeoutMs: 15_000 }
const exec = { agent: { id: 'session-7f2c', session: { header: { cwd: '\\\\wsl.localhost\\Ubuntu\\home\\mille\\ws' } } } }
const resolveOwner = (session: string) => ({ id: session })
const reader = (text = '') => ({ readFrom: (from: number) => ({ text: text.slice(from), nextOffset: text.length, lossy: false }) })

interface Request { command: string, workdir?: string, stdin?: string, dshEnv?: Record<string, string>, onExpiry?: string }
interface Job {
  kind: string
  label: string
  owner?: unknown
  output?: Array<{ channel?: string, read: ReturnType<typeof reader>['readFrom'] }>
  run(arg?: unknown): { cancel(reason?: string): void, done: Promise<ReturnType<typeof outcomeOf>>, readOutput?(): string }
}
interface Tool {
  name: string
  description: string
  timeoutMs: number
  parameters: { required: string[], properties: Record<string, unknown> }
  output: { render(args: unknown, value: unknown): Array<{ type: string, text: string }> }
  execute(args: { command: string, workdir?: string }, exec: unknown): Promise<{ jobId: string }>
}

function registry() {
  const registered = new Map<string, Tool>()
  const tools = { register: (tool: Tool) => registered.set(tool.name, tool) }
  function producer() {
    const tool = registered.get(TOOL_NAME)
    assert.ok(tool !== undefined, 'the producer registered its own tool')
    return tool
  }
  return { registered, tools, producer }
}

type Process = Parameters<typeof outcomeOf>[0] & {
  done: Promise<void>
  kill(): boolean
  readOutput(): Parameters<typeof renderRead>[0]
  observed: { stdout: ReturnType<typeof reader>, stderr: ReturnType<typeof reader> }
}
function harness(options: {
  directory?: () => string
  process?: Partial<Process>
  jobs?: { resolveOwner?: typeof resolveOwner, start?: (job: Job) => string }
  unavailable?: 'jobs' | 'shell' | 'start'
} = {}) {
  const { registered, tools, producer } = registry()
  const started: Job[] = [], resolved: Request[] = [], spawned: unknown[] = []
  const child: Process = {
    status: 'completed', exitCode: 0, signal: null, done: Promise.resolve(), kill: () => true,
    readOutput: () => ({ delta: 'hello\n', lossy: false }), observed: { stdout: reader(), stderr: reader() },
    ...options.process,
  }
  const shell = {
    resolve(request: Request) {
      resolved.push(request)
      return { spec: request }
    },
    start: options.unavailable === 'start' ? undefined : (spec: unknown) => {
      spawned.push(spec)
      return child
    },
  }
  const jobs = {
    start(job: Job) {
      started.push(job)
      return 'bash-7'
    },
    ...options.jobs,
  }
  apply(fakeContext({
    tools, shellEnv: { collect: () => ({ DSH_SESSION_ID: 's' }) },
    workingDirectory: options.directory && { get: options.directory },
    shell: options.unavailable === 'shell' ? undefined : shell,
    jobs: options.unavailable === 'jobs' ? undefined : jobs,
  }), config)
  const tool = producer()
  function job() {
    assert.ok(started[0] !== undefined, 'the registry was handed a spec')
    return started[0]
  }
  return { tool, registered, started, spawned, resolved, job }
}

test('registers one bash_background tool with a narrow schema', () => {
  const { tool, registered } = harness()
  assert.deepEqual([...registered.keys()], [TOOL_NAME])
  assert.deepEqual(tool.parameters.required, ['command'])
  assert.deepEqual(Object.keys(tool.parameters.properties), ['command', 'workdir'])
  assert.equal(tool.description.includes('same producer'), true, 'run_in_background delegates to this producer')
  assert.equal(tool.description.includes('does not see a `cd` or `export`'), true, 'jobs run in their own process')
  assert.equal(tool.timeoutMs, config.timeoutMs)
})

test('starts a tracked job and returns its id', async () => {
  const { tool, started, job } = harness()
  const value = await tool.execute({ command: 'sleep 30' }, exec)
  assert.deepEqual(value, { jobId: 'bash-7' })
  assert.equal(started.length, 1)
  const spec = job()
  assert.equal(spec.kind, 'bash', 'the host tools expect this id namespace')
  assert.equal(spec.label, 'sleep 30')
  assert.equal(spec.owner, exec.agent, 'through 0.1.5-rc.2 the registry reads owner.id and owner.ctx')
  const [rendered] = tool.output.render({ command: 'sleep 30' }, value)
  assert.equal(rendered?.text, 'started background job bash-7')
})

test('a registry that resolves an owner takes the session id instead (0.1.7+)', async () => {
  // #40 Since 0.1.7-rc.1 passing the object would look up the id "[object Object]".
  const { tool, started } = harness({ jobs: { resolveOwner } })
  await tool.execute({ command: 'sleep 30' }, exec)
  assert.equal(started[0]?.owner, 'session-7f2c', 'registry resolves the session id')
})

test('a call with no agent produces an unowned job rather than a wrong owner', async () => {
  for (const jobs of [{}, { resolveOwner }]) {
    const { tool, started } = harness({ jobs })
    await tool.execute({ command: 'sleep 30' }, {})
    assert.equal(started[0] !== undefined && 'owner' in started[0], false, 'no agent means no owner entry')
  }
})

async function pwd(args: { workdir?: string }, execution: typeof exec | Record<string, never>) {
  const { tool, job, resolved, spawned } = harness()
  await tool.execute({ command: 'pwd', ...args }, execution)
  const hooks = job().run()
  assert.ok(resolved[0] !== undefined, 'the shell was asked to resolve a request')
  return { request: resolved[0], hooks, resolved, spawned }
}

test('the producer runs through this world\u2019s shell, with the caller\u2019s workdir', async () => {
  const { request, hooks, resolved, spawned } = await pwd({ workdir: '/tmp' }, exec)
  assert.equal(typeof hooks.cancel, 'function')
  assert.equal(resolved.length, 1)
  assert.equal(request.command, 'pwd')
  assert.equal(request.workdir, '/tmp')
  assert.deepEqual(request.dshEnv, { DSH_SESSION_ID: 's', DSH_WSL_DISTRO: 'Ubuntu' }, 'managed DSH_* facts ride along')
  assert.equal(request.onExpiry, 'none', '#51 a job must outlive the 120 s foreground deadline')
  assert.equal(spawned.length, 1, 'run starts exactly one process')
})

test('defaults the workdir to the session workspace, not the host process', async () => {
  assert.equal((await pwd({}, exec)).request.workdir, exec.agent.session.header.cwd, 'avoid the host Windows cwd')
  assert.equal('workdir' in (await pwd({}, {})).request, false, 'no cwd anywhere, let the provider decide')
})

test('refuses an aborted call before starting anything', async () => {
  const { tool, started } = harness()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(tool.execute({ command: 'x' }, { ...exec, signal: controller.signal }),
    error => (error as Error).name === 'AbortError')
  assert.equal(started.length, 0, 'nothing was registered')
})

test('the hooks bridge cancel, done and readOutput to the registry', async () => {
  let killed = 0
  const { tool, job } = harness({ process: {
    status: 'killed', exitCode: null, signal: 'SIGTERM',
    readOutput: () => ({ delta: 'partial\n', lossy: true, stdoutSpillPath: '/tmp/spill' }),
    kill() {
      killed++
      return true
    },
  } })
  await tool.execute({ command: 'sleep 30' }, exec)
  const hooks = job().run()
  hooks.cancel()
  assert.equal(killed, 1)
  assert.deepEqual(await hooks.done, { status: 'killed', detail: 'signal: SIGTERM' })
  assert.equal(hooks.readOutput?.(), 'partial\n\n[output truncated: unread bytes were dropped]\n[full stdout: /tmp/spill]')
})

test('a finished job reports its exit code, and a live one is not an outcome', () => {
  for (const exitCode of [0, 3]) {
    assert.deepEqual(outcomeOf({ status: 'completed', exitCode, signal: null }), { status: 'completed', detail: `exit code: ${exitCode}` })
  }
  assert.deepEqual(outcomeOf({ status: 'killed', exitCode: null, signal: 'SIGKILL' }), { status: 'killed', detail: 'signal: SIGKILL' })
  assert.deepEqual(outcomeOf({ status: 'running', exitCode: null, signal: null }), { status: 'failed' },
    'a hook that settles while still running is a failure')
})

test('renderRead passes a clean delta through untouched', () => {
  for (const delta of ['line\n', '']) assert.equal(renderRead({ delta, lossy: false }), delta)
})

test('refuses clearly when the deployment cannot track jobs', async () => {
  for (const unavailable of ['jobs', 'shell', 'start'] as const) {
    await assert.rejects(harness({ unavailable }).tool.execute({ command: 'x' }, exec),
      unavailable === 'jobs' ? /no jobs registry/ : /no shell with background support/, unavailable)
  }
})

test('does nothing when the tools registry is absent', () => {
  assert.doesNotThrow(() => apply(fakeContext({}), config))
})

test('mounts with schema defaults when the row carries no config at all', () => {
  // A world row without a config block passes undefined. Previously this threw on timeoutMs.
  const { tools, registered, producer } = registry()
  assert.doesNotThrow(() => apply(fakeContext({ tools }), undefined))
  assert.deepEqual([...registered.keys()], [TOOL_NAME])
  assert.equal(producer().timeoutMs, config.timeoutMs)
  const empty = registry()
  apply(fakeContext({ tools: empty.tools }), {})
  assert.deepEqual([...empty.registered.keys()], [TOOL_NAME])
})

test('the produced job feeds the registry\'s pull-source output channel, so job_output is never silently empty', async () => {
  // #56 The 0.2.x pump calls run({}) before pulling bytes and ignores legacy readOutput.
  let sources: Job['output']
  const { tool } = harness({
    process: {
      readOutput: () => ({ delta: 'legacy-only\n', lossy: false }),
      observed: { stdout: reader('tick 1\ntick 2\n'), stderr: reader('warn\n') },
    },
    jobs: { start(spec) {
      sources = spec.output
      spec.run({})
      return 'bash-7'
    } },
  })
  await tool.execute({ command: 'echo' }, exec)
  assert.ok(Array.isArray(sources) && sources.length === 2, 'producer exposes stdout + stderr pull sources')
  const [stdout, stderr] = sources
  assert.ok(stdout !== undefined && stderr !== undefined, 'both pull sources are present')
  assert.equal(stdout.channel, undefined, 'stdout carries no channel tag')
  assert.equal(stderr.channel, 'stderr', 'stderr has its own channel')
  const first = stdout.read(0)
  assert.equal(first.text, 'tick 1\ntick 2\n', 'stdout source yields the process output')
  assert.equal(first.nextOffset, 'tick 1\ntick 2\n'.length, 'the cursor advances past what was read')
  assert.equal(stdout.read(first.nextOffset).text, '', 'nothing past the end')
  assert.equal(stderr.read(0).text, 'warn\n', 'stderr yields its own stream')
})

test('a queued job captures the checkout at dispatch and keeps its own directory after exit', async () => {
  const base = exec.agent.session.header.cwd
  const checkout = base + '\\.agents\\worktrees\\review'
  let directory = checkout
  const { started, resolved, tool } = harness({ directory: () => directory })
  await tool.execute({ command: 'pwd', workdir: 'docs' }, exec)
  directory = base
  await tool.execute({ command: 'pwd' }, exec)
  for (const job of started) job.run()
  assert.deepEqual(resolved.map(request => request.workdir), [checkout + '\\docs', base])
})

test('background jobs capture the root registration for a custom pool and Linux workdirs', async t => {
  const base = exec.agent.session.header.cwd
  workspaceStore(t, { [base]: { username: 'daemon' } })
  const { started, resolved, tool } = harness({ directory: () => base + '/trees/topic' })
  for (const workdir of ['docs', '/tmp']) await tool.execute({ command: 'pwd', workdir }, exec)
  for (const job of started) job.run()
  assert.equal(resolved.length, 2)
  for (const request of resolved) {
    assert.deepEqual(request.dshEnv, { DSH_SESSION_ID: 's', DSH_WSL_DISTRO: 'Ubuntu', DSH_WSL_USER: 'daemon' })
  }
  await assert.rejects(tool.execute({ command: 'pwd', workdir: '//wsl$/Other/tmp' }, exec), /distribution or user/)
  assert.equal(started.length, 2)
})
