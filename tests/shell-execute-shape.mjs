// #51 The 0.2.x host calls execute(resolve(...)).result() on the shipped
// lib. Typecheck once missed that whole method plus onExpiry and observed.
// Run both API generations against a real Cordis mount with no WSL child.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { WslShellExecutor } from '../lib/shell.js'

const members = ['done', 'exitCode', 'kill', 'observed', 'readOutput', 'result', 'signal', 'status']
const config = {
  distro: 'Ubuntu', wslPath: 'wsl.exe', loginShell: true, timeoutMs: 120_000, maxTimeoutMs: 600_000,
  maxOutputBytes: 64_000, maxSpillBytes: 64_000, graceMs: 1_000,
}
const reader = text => ({ readFrom: offset => ({ text: text.slice(offset), nextOffset: text.length, lossy: false }) })

async function harness(stdout = '', { settleOnSpawn, throwOnSpawn } = {}) {
  const ctx = new Context()
  const spawns = []
  const ok = { exitCode: 0, signal: null }
  const { promise: done, resolve, reject } = Promise.withResolvers()
  // The provider may reject even when a background consumer never asks for result().
  done.catch(() => {})
  const handle = {
    stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
    collected: { stdout: reader(stdout), stderr: reader('') },
    done, killedBySignal: false, waitForExit: async () => true,
    terminate: () => resolve({ exitCode: null, signal: 'SIGTERM' }),
  }
  function spawn(spec) {
    if (throwOnSpawn) throw new Error('fake spawn threw')
    spawns.push(spec)
    spec.signal?.addEventListener('abort', () => {
      handle.killedBySignal = true
      handle.terminate()
    }, { once: true })
    if (settleOnSpawn) queueMicrotask(() => resolve(ok))
    return handle
  }
  await ctx.plugin({ name: 'fake-subprocess', inject: [], apply: inner => inner.provide('subprocess', { spawn }) })
  await ctx.plugin(WslShellExecutor, { ...config })
  const spec = (command = 'x', options) => ctx.shell.resolve({ command, workdir: '/home/tester', ...options })
  const execute = (command, options) => ctx.shell.execute(spec(command, options))
  return { shell: ctx.shell, spec, execute, spawns, handle, settle: () => resolve(ok), reject }
}

{
  const { shell, spec } = await harness('host\n', { settleOnSpawn: true })
  assert.equal(typeof shell.execute, 'function', '(1) the mounted provider answers the 0.2.x `execute` seam')
  const result = await (await shell.execute(shell.resolve({ command: 'echo host', workdir: '/home/tester' }))).result()
  assert.equal(result.exitCode, 0, '(1) host call resolves a result')
  assert.equal(result.stdout.text, 'host\n', '(1) host call captures stdout')
  assert.equal(spec('echo hi').onExpiry, 'kill', '(1) default foreground expiry')
}

{
  const { execute, settle } = await harness('hi\n')
  const job = await execute('echo hi')
  assert.deepEqual(Object.keys(job).sort(), members, '(2) ShellExecution members')
  assert.equal(job.status, 'running', '(2) live handle')
  assert.equal(job.result(), job.result(), '(2) result() memoized per handle')
  settle()
  const result = await job.result()
  for (const [field, value] of Object.entries({ exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 120_000 })) {
    assert.equal(result[field], value, `(2) clean result.${field}`)
  }
  assert.equal(result.stdout.text, 'hi\n', '(2) whole collected stdout')
  assert.equal(result.stdout.truncated, false, '(2) no bytes dropped')
  assert.equal(result.stderr.text, '', '(2) even empty stderr is present')
  await job.done
  assert.equal(job.status, 'completed', '(2) clean settlement')
  assert.equal(job.exitCode, 0, '(2) handle exit code')
}

{
  const { execute, settle } = await harness('first\nsecond\n')
  const job = await execute()
  assert.ok(job.observed?.stdout !== undefined && job.observed.stderr !== undefined, '(3) both observed streams')
  assert.equal(job.observed.stdout.readFrom(6).text, 'second\n', '(3) read at an independent offset')
  assert.equal(job.readOutput().delta, 'first\nsecond\n', '(3) observer leaves the consuming cursor alone')
  assert.equal(job.readOutput().delta, '', '(3) consuming cursor advances')
  settle()
  await job.done
}

// Only the provider's abort listener can settle these processes.
{
  const { execute, spawns, handle } = await harness()
  const timed = await execute('sleep 2', { timeoutMs: 60 })
  assert.equal(spawns.length, 1, '(4) one provider request')
  assert.ok(spawns[0].signal !== undefined, '(4) deadline arms a signal')
  const result = await timed.result()
  assert.equal(handle.killedBySignal, true, '(4) deadline fired at the provider')
  assert.equal(result.timedOut, true, '(4) executor timeout')
  assert.equal(result.aborted, false, '(4) no caller cancellation')
  assert.equal(timed.status, 'killed', '(4) timeout kills the handle')
}
{
  const { execute, spawns } = await harness()
  const controller = new AbortController()
  const job = await execute('sleep 2', { timeoutMs: 60_000, signal: controller.signal })
  assert.notEqual(spawns[0].signal, controller.signal, '(4) fuse the caller signal')
  controller.abort()
  const result = await job.result()
  assert.equal(result.aborted, true, '(4) caller signal is first cause')
  assert.equal(result.timedOut, false, '(4) no timeout')
}

{
  const { shell, spec, spawns, settle } = await harness()
  const job = shell.start(spec('npm run dev', { timeoutMs: 40, onExpiry: 'none' }))
  assert.equal(spawns[0].signal, undefined, '(5) background has no deadline signal')
  await sleep(120)
  assert.equal(job.status, 'running', '(5) job_* depends on outliving timeoutMs')
  assert.deepEqual(Object.keys(job).sort(), members, '(5) start and execute must agree')
  assert.equal(job.kill(), true, '(5) kill stops it')
  assert.equal(job.kill(), false, '(5) kill is idempotent')
  settle()
  await job.done
}

{
  const { execute, reject } = await harness()
  let unobserved = 0
  const onUnhandled = () => { unobserved++ }
  process.on('unhandledRejection', onUnhandled)
  try {
    const job = await execute()
    reject(new Error('provider exploded'))
    await job.done
    assert.equal(job.status, 'killed', '(6) provider failed')
    assert.match(job.readOutput().delta, /\[stderr\]\nspawn failed: Error: provider exploded/, '(6) failure on read path')
    assert.equal(job.readOutput().delta, '', '(6) deliver the note once')
    assert.equal(job.observed.stderr.readFrom(0).text, '', '(6) keep synthesized notes out of the stream')
    await assert.rejects(job.result(), /provider exploded/, '(6) provider failure rejects result()')
    await sleep(10)
  } finally { process.off('unhandledRejection', onUnhandled) }
  assert.equal(unobserved, 0, '(6) no unhandled rejection')
}

{
  const { shell, spec } = await harness('', { throwOnSpawn: true })
  const request = spec()
  await assert.rejects(shell.execute(request), /fake spawn threw/, '(7) execute rejects')
  assert.throws(() => shell.start(spec('x', { onExpiry: 'none' })), /fake spawn threw/, '(7) start throws synchronously')
  await assert.rejects(shell.run(request), /fake spawn threw/, '(7) legacy run rejects')
}

{
  const { shell, spec, settle } = await harness('kept\n')
  const pending = shell.run(spec('echo kept'))
  settle()
  const result = await pending
  assert.equal(Object.keys(result).sort().join(','), 'aborted,exitCode,signal,stderr,stdout,timedOut,timeoutMs',
    '(8) unchanged 0.1.x result members')
  assert.equal(result.stdout.text, 'kept\n', '(8) legacy stdout')
  assert.equal(result.timedOut, false, '(8) same classification as result()')
}

// A leaked deadline holds the event loop for 120 seconds. Count real timers.
{
  const { execute, settle } = await harness()
  const job = await execute()
  settle()
  await job.done
  await sleep(20)
  const timers = process.getActiveResourcesInfo().filter(kind => kind === 'Timeout').length
  assert.ok(timers <= 1, `(9) no deadline timer survived settlement (live Timeout handles: ${timers})`)
}

console.log('SHELL EXECUTE SHAPE PASSED')
