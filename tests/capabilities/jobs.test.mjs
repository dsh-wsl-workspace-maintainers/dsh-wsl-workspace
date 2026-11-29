import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startBackgroundJob } from '../../src/host/wsl-jobs.ts'
import { fakeContext } from '../support/fake-context.ts'

function makeReader ({ overflowBytes, spillPath } = {}) {
  let text = ''
  return {
    append (chunk) { text += chunk },
    readFrom (from) {
      if (overflowBytes !== undefined) {
        return { text: '', nextOffset: from + overflowBytes, lossy: true, spillPath }
      }
      return { text: text.slice(from), nextOffset: text.length, lossy: false }
    },
  }
}

function makeProcess (overrides = {}) {
  let finish
  const process = {
    status: 'running', exitCode: null, signal: null,
    done: new Promise(resolve => { finish = resolve }),
    kill: () => true,
    observed: { stdout: makeReader(), stderr: makeReader() },
    ...overrides,
  }
  return {
    process,
    settle (status = 'completed', exitCode = 0, signal = null) {
      Object.assign(process, { status, exitCode, signal })
      finish()
    },
  }
}

/** A pull-source registry whose consumers advance each source's own cursor. */
class PullRegistry {
  constructor () {
    this.jobs = []
    this.deliveries = new Map()
  }

  start (spec) {
    const job = { id: `job-${this.jobs.length + 1}`, spec, hooks: undefined, cursors: new Map(), outcome: undefined }
    this.jobs.push(job)
    job.hooks = spec.run({ transport: 'pull-sources' })
    return job.id
  }

  poll (job) {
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
    job.outcome = await job.hooks.done
    this.poll(job)
    return job.outcome
  }
}

function harness ({ processes = [makeProcess()] } = {}) {
  const registry = new PullRegistry()
  const pending = [...processes]
  const ctx = fakeContext({
    jobs: registry,
    shell: {
      resolve: request => ({ resolved: request }),
      start () {
        const next = pending.shift()
        assert.ok(next, 'each run starts one supplied process')
        return next.process
      },
    },
    shellEnv: { collect: () => ({ DSH_SESSION_ID: 'session-a' }) },
  })
  return {
    registry,
    start: (args = { command: 'printf hello' }, exec = {}) => startBackgroundJob(ctx, args, exec),
  }
}

// @risk S-JOBS/concurrency rep=concurrent:n role=assert
test('N concurrent jobs keep processes, output cursors and outcomes independent', async () => {
  const processes = Array.from({ length: 3 }, (_, index) => {
    const process = makeProcess()
    process.process.observed.stdout.append(`job-${index + 1}-a\n`)
    process.process.observed.stderr.append(`job-${index + 1}-err\n`)
    return process
  })
  const h = harness({ processes })
  const ids = await Promise.all(processes.map((_, index) => h.start({ command: `job-${index + 1}` })))

  assert.deepEqual(ids.map(id => id.jobId), ['job-1', 'job-2', 'job-3'])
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

// @risk S-JOBS/output-once rep=event:race role=control
test('overflow output preserves loss and spill metadata without duplicate replay', async () => {
  const process = makeProcess()
  process.process.observed.stdout = makeReader({ overflowBytes: 4, spillPath: '/tmp/stdout.full' })
  process.process.observed.stderr = makeReader({ overflowBytes: 9, spillPath: '/tmp/stderr.full' })
  const h = harness({ processes: [process] })
  h.start()
  const job = h.registry.jobs[0]

  assert.deepEqual(h.registry.poll(job), [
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

// @risk S-JOBS/output-once rep=event:race role=assert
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
