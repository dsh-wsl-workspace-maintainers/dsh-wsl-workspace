import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startBackgroundJob } from '../../src/host/wsl-jobs.ts'
import { fakeContext } from '../support/fake-context.ts'

/** Incremental captured stream, using the producer's opaque cursor contract. */
function makeReader (chunks = [], options = {}) {
  let text = ''
  return {
    append (chunk) { text += chunk },
    readFrom (from) {
      if (options.overflow === true) {
        return { text: '', nextOffset: from + (options.overflowBytes ?? 1), lossy: true, spillPath: options.spillPath ?? '/tmp/output.full' }
      }
      return { text: text.slice(from), nextOffset: text.length, lossy: false }
    },
  }
}

function makeProcess (overrides = {}) {
  let finish
  const process = {
    status: 'running',
    exitCode: null,
    signal: null,
    done: new Promise(resolve => { finish = resolve }),
    readOutput: () => ({ delta: 'legacy output\n', lossy: false }),
    kill: () => true,
    observed: { stdout: makeReader(), stderr: makeReader() },
    ...overrides,
  }
  return {
    process,
    settle (status = 'completed', exitCode = 0, signal = null) {
      process.status = status
      process.exitCode = exitCode
      process.signal = signal
      finish()
    },
  }
}

/**
 * A pull-source registry: start() invokes run() synchronously, then consumers
 * advance each source's own cursor. Completion and output polling are separate.
 */
class PullRegistry {
  constructor ({ invokeRun = true } = {}) {
    this.invokeRun = invokeRun
    this.jobs = []
    this.runCalls = 0
    this.deliveries = new Map()
  }

  start (spec) {
    const job = {
      id: `job-${this.jobs.length + 1}`,
      spec,
      hooks: undefined,
      cursors: new Map(),
      outcome: undefined,
    }
    this.jobs.push(job)
    if (this.invokeRun) {
      this.runCalls += 1
      job.hooks = spec.run({ transport: 'pull-sources' })
    }
    return job.id
  }

  poll (job) {
    assert.ok(Array.isArray(job.spec.output), 'the producer supplies output pull-sources')
    const reads = job.spec.output.map(source => {
      const from = job.cursors.get(source) ?? 0
      const result = source.read(from)
      job.cursors.set(source, result.nextOffset)
      return { channel: source.channel ?? 'stdout', ...result }
    })
    const delivered = this.deliveries.get(job) ?? []
    delivered.push(...reads)
    this.deliveries.set(job, delivered)
    return reads
  }

  async wait (job) {
    assert.ok(job.hooks, 'the process is attached before completion is awaited')
    job.outcome = await job.hooks.done
    this.poll(job)
    return job.outcome
  }
}

function harness ({ processes = [makeProcess()], jobs, shellEnv } = {}) {
  const registry = jobs ?? new PullRegistry()
  const pending = [...processes]
  const requests = []
  const starts = []
  const shell = {
    resolve (request) {
      requests.push(request)
      return { resolved: request }
    },
    start (spec) {
      starts.push(spec)
      const next = pending.shift()
      assert.ok(next, 'each run starts one supplied process')
      return next.process
    },
  }
  const services = {
    jobs: registry,
    shell,
    shellEnv: shellEnv ?? { collect: () => ({ DSH_SESSION_ID: 'session-a' }) },
  }
  const ctx = fakeContext(services)
  return {
    registry,
    requests,
    starts,
    services,
    start: async (args = { command: 'printf hello' }, exec = {}) => startBackgroundJob(ctx, args, exec),
  }
}

const EXEC = {
  agent: {
    id: 'session-a',
    session: { header: { cwd: '\\\\wsl.localhost\\Ubuntu\\home\\tester\\workspace' } },
  },
}

test('without a jobs registry no job or process is created', async () => {
  const h = harness()
  delete h.services.jobs
  await assert.rejects(h.start(), /no jobs registry/)
  assert.equal(h.starts.length, 0)
  assert.deepEqual(h.requests, [])
})

test('without a background-capable shell no job or process is created', async () => {
  for (const mutate of [
    services => { delete services.shell },
    services => { services.shell = { resolve () {}, start: undefined } },
    services => { services.shell = { start () {}, resolve: undefined } },
  ]) {
    const h = harness()
    mutate(h.services)
    await assert.rejects(h.start(), /no shell with background support/)
    assert.equal(h.starts.length, 0)
  }
})

test('one started job exposes pull sources, including reads before run attaches the process', async () => {
  const process = makeProcess()
  process.process.observed.stdout.append('hello\n')
  const registry = new PullRegistry({ invokeRun: false })
  const h = harness({ processes: [process], jobs: registry })
  const id = await h.start()

  assert.equal(id.jobId, 'job-1')
  const job = h.registry.jobs[0]
  assert.equal(job.spec.kind, 'bash')
  assert.equal(job.spec.label, 'printf hello')
  assert.deepEqual(job.spec.output.map(source => source.channel), [undefined, 'stderr'])
  assert.equal(h.registry.runCalls, 0)
  assert.deepEqual(h.registry.poll(job), [
    { channel: 'stdout', text: '', nextOffset: 0, lossy: false },
    { channel: 'stderr', text: '', nextOffset: 0, lossy: false },
  ], 'reads before run() attach no bytes and preserve their cursors')

  registry.invokeRun = true
  registry.runCalls += 1
  job.hooks = job.spec.run({ transport: 'pull-sources' })
  assert.equal(h.starts.length, 1)
  assert.deepEqual(h.requests[0].onExpiry, 'none')
  assert.deepEqual(h.registry.poll(job).map(read => read.text), ['hello\n', ''])

  process.settle()
  assert.deepEqual(await h.registry.wait(job), { status: 'completed', detail: 'exit code: 0' })
  assert.deepEqual(h.registry.poll(job).map(read => read.text), ['', ''])
  assert.equal(h.registry.runCalls, 1)
})

test('N concurrent jobs keep processes, output cursors and outcomes independent', async () => {
  const processes = Array.from({ length: 3 }, (_, index) => {
    const process = makeProcess()
    process.process.observed.stdout.append(`job-${index + 1}-a\n`)
    process.process.observed.stderr.append(`job-${index + 1}-err\n`)
    return process
  })
  const h = harness({ processes })
  const ids = await Promise.all(processes.map((_, index) => h.start({ command: `job-${index + 1}` }, EXEC)))

  assert.deepEqual(ids.map(id => id.jobId), ['job-1', 'job-2', 'job-3'])
  assert.equal(h.registry.runCalls, 3)
  assert.equal(h.starts.length, 3)
  assert.deepEqual(h.requests.map(request => request.command), ['job-1', 'job-2', 'job-3'])
  const jobs = h.registry.jobs
  assert.notEqual(jobs[0].spec.output[0].read, jobs[1].spec.output[0].read)

  processes[1].settle('completed', 7)
  assert.deepEqual(await h.registry.wait(jobs[1]), { status: 'completed', detail: 'exit code: 7' })
  assert.equal(jobs[0].outcome, undefined)
  assert.equal(jobs[2].outcome, undefined)
  assert.deepEqual(h.registry.poll(jobs[0]).map(read => read.text), ['job-1-a\n', 'job-1-err\n'])
  assert.deepEqual(h.registry.poll(jobs[2]).map(read => read.text), ['job-3-a\n', 'job-3-err\n'])

  processes[0].settle()
  processes[2].settle('killed', null, 'SIGTERM')
  assert.deepEqual(await Promise.all([h.registry.wait(jobs[0]), h.registry.wait(jobs[2])]), [
    { status: 'completed', detail: 'exit code: 0' },
    { status: 'killed', detail: 'signal: SIGTERM' },
  ])
})

test('empty output remains empty across polling and completion', async () => {
  const process = makeProcess()
  const h = harness({ processes: [process] })
  h.start()
  const job = h.registry.jobs[0]
  assert.deepEqual(h.registry.poll(job).map(read => read.text), ['', ''])
  process.settle()
  await h.registry.wait(job)
  assert.deepEqual(h.registry.poll(job).map(read => read.text), ['', ''])
  assert.deepEqual(h.registry.poll(job).map(read => read.nextOffset), [0, 0])
  assert.equal(job.hooks.readOutput(), 'legacy output\n', 'the legacy reader is independent of pull output')
  assert.equal(h.registry.runCalls, 1)
  assert.equal(h.starts.length, 1)
})

test('incremental output advances each cursor without replaying earlier chunks', async () => {
  const process = makeProcess()
  const h = harness({ processes: [process] })
  h.start()
  const job = h.registry.jobs[0]

  process.process.observed.stdout.append('alpha\n')
  process.process.observed.stderr.append('warning\n')
  let reads = h.registry.poll(job)
  assert.deepEqual(reads.map(read => [read.channel, read.text, read.nextOffset]), [
    ['stdout', 'alpha\n', 6],
    ['stderr', 'warning\n', 8],
  ])
  assert.deepEqual(h.registry.poll(job).map(read => read.text), ['', ''])

  process.process.observed.stdout.append('beta\n')
  process.process.observed.stderr.append('again\n')
  reads = h.registry.poll(job)
  assert.deepEqual(reads.map(read => read.text), ['beta\n', 'again\n'])
  assert.deepEqual(reads.map(read => read.nextOffset), [11, 14])
  assert.deepEqual(reads.map(read => read.lossy), [false, false])

  process.settle()
  await h.registry.wait(job)
  assert.deepEqual(h.registry.poll(job).map(read => read.text), ['', ''])
})

test('overflow output preserves loss and spill metadata without duplicate replay', async () => {
  const process = makeProcess()
  process.process.observed.stdout = makeReader([], { overflow: true, overflowBytes: 4, spillPath: '/tmp/stdout.full' })
  process.process.observed.stderr = makeReader([], { overflow: true, overflowBytes: 9, spillPath: '/tmp/stderr.full' })
  const h = harness({ processes: [process] })
  h.start()
  const job = h.registry.jobs[0]

  const first = h.registry.poll(job)
  assert.deepEqual(first, [
    { channel: 'stdout', text: '', nextOffset: 4, lossy: true, spillPath: '/tmp/stdout.full' },
    { channel: 'stderr', text: '', nextOffset: 9, lossy: true, spillPath: '/tmp/stderr.full' },
  ])
  process.settle()
  await h.registry.wait(job)
  const afterCompletion = h.registry.poll(job)
  assert.deepEqual(afterCompletion.map(read => read.text), ['', ''])
  assert.deepEqual(afterCompletion.map(read => read.nextOffset), [12, 27])
  assert.deepEqual(afterCompletion.map(read => read.lossy), [true, true])
})

test('completion racing repeated polling delivers each output chunk exactly once', async () => {
  for (const completionFirst of [false, true]) {
    const process = makeProcess()
    process.process.observed.stdout.append('once\n')
    const h = harness({ processes: [process] })
    h.start()
    const job = h.registry.jobs[0]
    process.settle()
    if (completionFirst) await h.registry.wait(job)

    const batches = await Promise.all([
      h.registry.wait(job),
      Promise.resolve().then(() => h.registry.poll(job)),
      Promise.resolve().then(() => h.registry.poll(job)),
    ])
    assert.deepEqual(batches[0], { status: 'completed', detail: 'exit code: 0' })
    batches.push(h.registry.poll(job))
    const delivered = h.registry.deliveries.get(job)
      .filter(read => read.channel === 'stdout')
      .map(read => read.text)
    assert.equal(delivered.join(''), 'once\n')
    assert.equal(delivered.filter(text => text !== '').length, 1)
  }
})

test('the 0.2.x owner is a session id and cancellation settles with the process signal', async () => {
  const process = makeProcess()
  let kills = 0
  process.process.kill = () => { kills += 1; return true }
  const registry = new PullRegistry()
  registry.resolveOwner = id => ({ id })
  const h = harness({ processes: [process], jobs: registry })
  h.start({ command: 'sleep 30' }, EXEC)
  const job = h.registry.jobs[0]
  assert.equal(job.spec.owner, 'session-a')

  job.hooks.cancel('requested by caller')
  assert.equal(kills, 1)
  process.settle('killed', null, 'SIGTERM')
  assert.deepEqual(await h.registry.wait(job), { status: 'killed', detail: 'signal: SIGTERM' })
  assert.equal(h.registry.runCalls, 1)
})

test('missing agent identity omits owner on both registry owner contracts', async () => {
  for (const resolveOwner of [undefined, id => ({ id })]) {
    const registry = new PullRegistry()
    if (resolveOwner) registry.resolveOwner = resolveOwner
    const h = harness({ jobs: registry })
    h.start()
    assert.equal(Object.hasOwn(h.registry.jobs[0].spec, 'owner'), false)
  }
})

test('legacy registries receive the agent object, or no owner when its id is absent', async () => {
  const legacy = harness()
  legacy.start({}, EXEC)
  assert.equal(legacy.registry.jobs[0].spec.owner, EXEC.agent)

  const modern = harness({ jobs: Object.assign(new PullRegistry(), { resolveOwner: id => ({ id }) }) })
  modern.start({}, { agent: { session: EXEC.agent.session } })
  assert.equal(Object.hasOwn(modern.registry.jobs[0].spec, 'owner'), false)
})

test('a pre-aborted call creates neither a registry entry nor a process', async () => {
  const h = harness()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    h.start({}, { ...EXEC, signal: controller.signal }),
    error => error.name === 'AbortError',
  )
  assert.equal(h.registry.jobs.length, 0)
  assert.equal(h.starts.length, 0)
  assert.deepEqual(h.requests, [])
})

test('workdir, stdin and collected environment travel with the shell request', async () => {
  const h = harness({ shellEnv: { collect: () => ({ DSH_SESSION_ID: 'session-a', MANAGED: 'yes' }) } })
  h.start({ command: 'cat', stdin: 'payload\n' }, EXEC)
  assert.deepEqual(h.requests, [{
    command: 'cat',
    onExpiry: 'none',
    workdir: EXEC.agent.session.header.cwd,
    stdin: 'payload\n',
    dshEnv: { DSH_SESSION_ID: 'session-a', MANAGED: 'yes' },
  }])
  assert.deepEqual(h.starts, [{ resolved: h.requests[0] }])
})

test('a process that settles while still running reports failure rather than success', async () => {
  const process = makeProcess({ done: Promise.resolve(), exitCode: 0 })
  const h = harness({ processes: [process] })
  h.start()
  assert.deepEqual(await h.registry.wait(h.registry.jobs[0]), { status: 'failed', detail: 'exit code: 0' })
})
