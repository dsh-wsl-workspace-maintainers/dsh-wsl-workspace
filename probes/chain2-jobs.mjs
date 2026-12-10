/**
 * Chain probe: background jobs (chain 2).
 *
 * `startBackgroundJob` is the join between three services: it asks `ctx.jobs` for a registry entry,
 * `ctx.shell` for a process, and `ctx.shellEnv` for the session fact. Both are stubbed here, so what
 * is measured is the *shape this plugin asks for* — the request it builds, the sources it exposes,
 * and what cancelling looks like. The real WSL process is already covered by B1.
 *
 * Usage: node probes/chain2-jobs.mjs
 */
import { Context } from '@deepseek-ai/cordis'
import { startBackgroundJob } from '../src/host/wsl-jobs.ts'

const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

const seen = { resolve: [], start: [], jobs: [] }

function makeCtx({ withJobs = true, withShell = true, withEnv = true, cwdGuard } = {}) {
  const ctx = new Context()
  if (withJobs) {
    ctx.provide('jobs')
    ctx.set('jobs', {
      resolveOwner: undefined,
      start(request) {
        seen.jobs.push({ kind: request.kind, label: request.label, owner: request.owner, sources: request.output.length })
        // The registry calls `run()` on a later tick and keeps the handle it returns.
        const handle = request.run()
        seen.handle = handle
        return 'job-42'
      },
    })
  }
  if (withShell) {
    ctx.provide('shell')
    ctx.set('shell', {
      resolve(request) {
        seen.resolve.push(request)
        return { ...request, resolved: true }
      },
      ...(cwdGuard === undefined ? {} : { async checkWorkdir(path) { if (cwdGuard === 'throw') throw new Error('wsl-shell: the working directory does not exist') } }),
      start(spec) {
        seen.start.push(spec)
        let release
        const done = new Promise(resolve => { release = resolve })
        seen.release = release
        return {
          done,
          kill() { seen.killed = true; release({}) },
          readOutput() { return { stdout: 'out', stderr: 'err' } },
          observed: { stdout: { readFrom: () => ({ text: 'chunk', nextOffset: 5, lossy: false }) }, stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
          exitCode: 0,
        }
      },
    })
  }
  if (withEnv) {
    ctx.provide('shellEnv')
    ctx.set('shellEnv', { collect: () => ({ DSH_WSL_DISTRO: 'Ubuntu' }) })
  }
  return ctx
}

const exec = { signal: undefined, agent: { id: 'agent-1', session: { id: 'sess-1', header: { cwd: '\\\\wsl.localhost\\Ubuntu\\home\\ruler\\demo' } } } }

// 1. The happy path: what request does it build?
{
  const ctx = makeCtx()
  const { jobId } = await startBackgroundJob(ctx, { command: 'sleep 5; echo done' }, exec)
  const spec = seen.resolve[0] ?? {}
  say('job-request', {
    jobId,
    onExpiry: spec.onExpiry ?? null,
    workdir: spec.workdir ?? null,
    command: spec.command ?? null,
    dshEnv: spec.dshEnv ?? null,
    started: seen.start.length,
    sources: seen.jobs[0]?.sources ?? null,
  })
  // 2. Cancelling through the registry handle must kill the process, not the job id.
  seen.handle.cancel()
  say('job-cancel', { killed: seen.killed === true })
}

// 3. An explicit workdir wins over the session cwd.
{
  seen.resolve.length = 0
  const ctx = makeCtx()
  await startBackgroundJob(ctx, { command: 'true', workdir: '/tmp' }, exec)
  say('job-explicit-workdir', { workdir: seen.resolve[0]?.workdir ?? null })
}

// 4. stdin travels the same way a foreground call's does.
{
  seen.resolve.length = 0
  const ctx = makeCtx()
  await startBackgroundJob(ctx, { command: 'cat', stdin: 'hello' }, exec)
  say('job-stdin', { stdin: seen.resolve[0]?.stdin ?? null })
}

// 5. The absence branches: no jobs registry, no shell, and an already-cancelled call.
for (const [id, options] of [['no-jobs', { withJobs: false }], ['no-shell', { withShell: false }]]) {
  try {
    await startBackgroundJob(makeCtx(options), { command: 'true' }, exec)
    say(`job-${id}`, { threw: false })
  } catch (error) {
    say(`job-${id}`, { threw: true, message: String(error.message).slice(0, 70) })
  }
}
try {
  await startBackgroundJob(makeCtx(), { command: 'true' }, { ...exec, signal: AbortSignal.abort() })
  say('job-pre-aborted', { threw: false })
} catch (error) {
  say('job-pre-aborted', { threw: true, name: error.name ?? null })
}
// 6. The background path asks the executor's cwd guard before it creates a job.
{
  seen.jobs.length = 0
  try {
    await startBackgroundJob(makeCtx({ cwdGuard: 'throw' }), { command: 'true', workdir: '/nope-9c1f' }, exec)
    say('job-cwd-guard', { threw: false })
  } catch (error) {
    say('job-cwd-guard', { threw: true, jobsCreated: seen.jobs.length, message: String(error.message).slice(0, 60) })
  }
}
