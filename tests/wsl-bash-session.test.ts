// A deadline must never replay a live command. A dead shell can safely retry.
// See wsl-bash-starve for measured /proc samples and bash-session-real for 9P.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test, type TestContext } from 'node:test'
import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import { BOOTSTRAP_COMMAND as boot } from '../src/host/wsl-bash-protocol.ts'
import { apply } from '../src/host/wsl-bash-tool.ts'
import { fakeContext } from './support/fake-context.ts'
import { fakeHost, start, type Script } from './support/bash-session.ts'

const cwd = '//wsl.localhost/Debian/repo'
const alias = '//wsl$/Debian/repo'
const wedge = (command: string) => command === 'sleep 99' ? { silent: true } : { status: 0 }

function tool(t: TestContext, script: Script) {
  const { host, shells } = fakeHost(script)
  type Execute = (args: unknown, exec: unknown) => Promise<{ stdout: { text: string } }>
  let execute!: Execute
  const tools = { register(tool: { execute: Execute }) { execute = tool.execute } }
  const ctx = { effect: (fn: () => () => void) => { t.after(fn()) } }
  const events = new EventEmitter()
  apply(Object.assign(fakeContext({ ...host, tools }), { on: events.on.bind(events) }))
  function call(command: string, description: string, dir = cwd, workdir?: string, id?: string) {
    const session = { header: { cwd: dir }, ...(id ? { id } : {}) }
    return execute({ command, description, ...(workdir ? { workdir } : {}) }, { agent: { ctx, id: 'fixed', session } })
  }
  return { call, shells, events }
}

test('a live shell accepts aliases but never executes in a different workspace', async t => {
  const { call, shells } = tool(t, () => ({}))
  const run = (dir: string, workdir?: string) => call('pwd', 'check workspace', dir, workdir)
  await run(cwd)
  await run(alias + '/')
  await run('//wsl$/debian/repo', 'D:\\Work\\Repo')
  await run(alias, 'docs')
  await assert.rejects(run(alias, '//wsl$/Alpine/repo'), /Alpine.*Debian/)
  await assert.rejects(run('//wsl$/Debian/Repo'), /workspace changed/)
  assert.equal(shells.length, 1)
  assert.deepEqual(shells[0]!.commands, [boot, 'pwd', 'pwd', "cd -- '/mnt/d/Work/Repo' && { pwd\n}", "cd -- '/repo/docs' && { pwd\n}"])
})

test('replacing a checkout at the same path never reuses the removed shell directory', async t => {
  const { call, shells, events } = tool(t, () => ({}))
  const run = () => call('pwd', 'check restored directory', alias + '/trees/review', undefined, 'review')
  await run()
  events.emit('workspace/session-archived', { sessionId: 'other' })
  await run()
  assert.equal(shells.length, 1)
  events.emit('workspace/session-archived', { sessionId: 'review' })
  await run()
  assert.equal(shells[0]!.terminated, true)
  assert.equal(shells.filter(shell => shell.frames.length > 0).length, 2)
})

test('concurrent first calls share one bootstrap instead of writing before the shell is ready', async t => {
  const { call, shells } = tool(t, cmd => cmd === boot ? {} : { stdout: cmd === 'first' ? 'A\n' : 'B\n' })
  const first = call('first', 'first call', cwd, undefined, 's1')
  const second = call('second', 'second call', cwd, undefined, 's1')
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual([a.stdout.text, b.stdout.text], ['A\n', 'B\n'])
  assert.equal(shells.length, 1, 'concurrent calls share the session of their owner')
  assert.deepEqual(shells[0]!.commands, [boot, 'first', 'second'])
})

test('a failed bootstrap rejects all waiters and a later call gets a fresh shell', async t => {
  let boots = 0
  const { call, shells } = tool(t, cmd => cmd === boot && ++boots === 1 ? { exit: 1 } : {})
  const run = () => call('pwd', 'after startup', alias)
  await Promise.all([assert.rejects(run(), /bootstrap/), assert.rejects(run(), /bootstrap/)])
  assert.deepEqual(shells[0]!.commands, [boot])
  assert.equal(shells[0]!.terminated, true)
  await run()
  assert.equal(shells.length, 2)
  assert.deepEqual(shells[1]!.commands, [boot, 'pwd'])
})

test('one command round-trips, and the frame echo never reaches the answer', async t => {
  const { session, shells } = await start(t, () => ({ stdout: 'hi\n', stderr: 'warn\n', status: 0 }))
  const { stdout, stderr, exitCode, timedOut, aborted, shellExited, restarted } = await session.run('echo hi', 2_000)
  assert.deepEqual({ stdout, stderr, exitCode, timedOut, aborted, shellExited, restarted },
    { stdout: 'hi\n', stderr: 'warn\n', exitCode: 0, timedOut: false, aborted: false, shellExited: false, restarted: false },
    'the echoed frame is protocol and must stay out of stderr')
  assert.equal(shells.length, 1, 'a healthy session keeps its shell')
  assert.deepEqual(shells[0]!.commands, [boot, 'echo hi'])
})

type Shells = ReturnType<typeof fakeHost>['shells']
function sent(shells: Shells, index: number, command: string, count: number) {
  assert.equal(shells[index]!.commands.filter(cmd => cmd === command).length, count,
    `shell ${index + 1} must receive ${command} exactly ${count} times`)
}

test('a wedged command runs exactly once: the deadline rebuilds without re-executing a live command', async t => {
  const { session, shells } = await start(t, cmd => cmd === 'git commit' ? { silent: true } : { status: 0 })
  const run = await session.run('git commit', 150)
  assert.equal(run.timedOut, true, 'the deadline ended the call')
  assert.equal(run.restarted, true, 'the next call must not queue behind the wedge')
  assert.equal(run.exitCode, -1, 'the deadline never read a shell status')
  sent(shells, 0, 'git commit', 1)
  assert.equal(shells.length, 2, 'a replacement shell started')
  assert.ok(shells[1]!.commands.some(cmd => cmd.includes('cd "/tmp/ws"')), 'restore the recorded cwd on rebuild')
  sent(shells, 1, 'git commit', 0)
})

test('a shell that dies mid-call is rebuilt and the command re-runs there', async t => {
  const command = 'echo out; exit 3'
  let deaths = 0
  const { session, shells } = await start(t, cmd => cmd !== command ? { status: 0 }
    : deaths++ === 0 ? { stdout: 'out\n', exit: 3 } : { stdout: 'out\n', status: 0 })
  const run = await session.run(command, 2_000)
  assert.equal(run.restarted, true)
  assert.equal(run.exitCode, 0, 'return the second shell’s answer')
  assert.equal(shells[0]!.terminated, true, 'take down the dead shell')
  sent(shells, 0, command, 1)
  sent(shells, 1, command, 1)
})

// Record helper calls and launcher lifecycle together so order checks cross both processes.
async function tracked(t: TestContext, script: Script = wedge, checkKill = false) {
  const stdinCleanups: string[] = []
  const helper = (body: string, env: Record<string, string>, events: string[]) => {
    if (body.startsWith('rm -f --')) {
      stdinCleanups.push(body)
      events.push('stdin-cleanup')
      assert.equal(env.DSH_WSL_SESSION, undefined, 'the stdin cleanup helper must not inherit the session token')
    } else if (body.includes('/proc/4242/environ') && (checkKill || body.includes('kill -KILL'))) {
      if (checkKill) {
        assert.equal(env.DSH_WSL_SESSION, undefined, 'the helper does not inherit the token it checks')
        assert.ok(body.includes("grep -Fzxq -- 'DSH_WSL_SESSION=offline-test' /proc/4242/environ"))
        assert.match(body, /kill -KILL -- 4242;/)
        assert.doesNotMatch(body, /[*?]/, 'only the owned shell PID')
      }
      events.push('linux-shell')
    } else events.push('reap')
    return { done: Promise.resolve({ exitCode: 0 }) }
  }
  const fixture = await start(t, script, helper, checkKill ? { env: { DSH_WSL_SESSION: 'offline-test' } } : {})
  return { ...fixture, stdinCleanups }
}

function abortSoon() {
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 60)
  return controller.signal
}

test('a caller abort is the caller\'s action, never a timeout, and the command is not re-run', async t => {
  const { session, shells, events } = await tracked(t, wedge, true)
  const run = await session.run('sleep 99', 10_000, abortSoon())
  assert.equal(run.aborted, true, 'the caller cancelled')
  assert.equal(run.timedOut, false)
  assert.equal(run.restarted, true, 'a cancelled wedge still requires a rebuild')
  sent(shells, 0, 'sleep 99', 1)
  sent(shells, 1, 'sleep 99', 0)
  assert.deepEqual(events, ['spawn-launcher', 'linux-shell', 'terminate-launcher', 'reap', 'spawn-launcher'],
    'stop Linux before the launcher interrupts its child')
  events.length = 0
  assert.equal((await session.run('sleep 99', 120)).timedOut, true)
  assert.deepEqual(events, ['terminate-launcher', 'reap', 'spawn-launcher'], 'only explicit cancellation changes teardown order')
})

test('two concurrent calls serialise on the one-frame-in-flight protocol', async t => {
  const gate = Promise.withResolvers<void>()
  const { session, shells } = await start(t, cmd => cmd === 'first' ? { stdout: 'A\n', gate: gate.promise } : { stdout: 'B\n' })
  const first = session.run('first', 5_000)
  const second = session.run('second', 5_000)
  await delay(30)
  const { commands } = shells[0]!
  assert.ok(commands.includes('first') && !commands.includes('second'), 'two writers would make the records ambiguous')
  gate.resolve()
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual([a.stdout, b.stdout], ['A\n', 'B\n'], 'each call settles with its own answer')
  assert.ok(commands.indexOf('first') < commands.indexOf('second'), 'preserve call order')
})

test('a foreground read on the shell survives the early watchdog observations', async t => {
  const gate = Promise.withResolvers<void>()
  let probes = 0, stops = 0
  const { session } = await start(t, () => ({ gate: gate.promise, stdout: 'RC=142\n' }), body => {
    const stdout = new EventEmitter()
    const done = Promise.resolve().then(() => {
      if (body.startsWith('root=')) {
        stdout.emit('data', Buffer.from('P 4242 4242 4242 Ss+ w=wait_woken c=1,2 tty=1 comm=bash role=shell\nDSH_PROBE_DONE\n'))
        if (++probes === 2) gate.resolve()
      } else {
        stops++
        gate.resolve()
      }
      return { exitCode: 0 }
    })
    return { stdout, done }
  }, { reaperArgv: ['watchdog'] })
  const run = await session.run('read -t 2 x < /dev/tty; echo RC=$?', 8_000)
  assert.ok(probes >= 2, 'the watchdog saw the wait more than once')
  assert.equal(stops, 0, 'an early foreground wait must not restart the shell')
  assert.equal(run.stdout, 'RC=142\n')
  assert.equal(run.restarted, false)
  assert.equal(run.starved, undefined)
})

test('a disposed session refuses further work and takes its shell down', async t => {
  const { session, shells } = await start(t)
  await session.dispose()
  assert.equal(shells[0]!.terminated, true, 'dispose terminates the child')
  await assert.rejects(session.run('echo hi', 1_000), /the session is closed/, 'never queue work on an unowned shell')
})

test('disposing an in-flight call prevents recovery from resurrecting the session', async t => {
  const sent = Promise.withResolvers<void>()
  const { session, shells } = await start(t, cmd => {
    if (cmd === 'sleep 99') sent.resolve()
    return { silent: cmd === 'sleep 99' }
  })
  const pending = session.run('sleep 99', 5_000)
  await sent.promise
  const rejected = assert.rejects(pending, /the session is closed/)
  await session.dispose()
  await rejected
  assert.equal(shells.length, 1, 'dispose leaves no replacement shell behind')
  assert.equal(shells[0]!.terminated, true)
})

test('closing during recovery cannot spawn a replacement after the reaper returns', async t => {
  const entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>()
  const { session, shells } = await start(t, cmd => cmd === 'exit' ? { exit: 2 } : {}, () => {
    entered.resolve()
    return { done: gate.promise }
  })
  const pending = assert.rejects(session.run('exit', 5_000), /the session is closed/)
  await entered.promise
  const closed = session.dispose()
  gate.resolve()
  await Promise.all([closed, pending])
  assert.equal(shells.length, 1, 'a retired owner never gets a second shell')
  assert.equal(shells[0]!.terminated, true)
})

test('a queued cancellation skips the frame and leaves its neighbours on the same shell', { timeout: 3_000 }, async t => {
  const gate = Promise.withResolvers<void>(), sent = Promise.withResolvers<void>()
  const { session, shells } = await start(t, cmd => {
    if (cmd !== 'first') return {}
    sent.resolve()
    return { gate: gate.promise }
  })
  const controller = new AbortController()
  const first = session.run('first', 5_000)
  await sent.promise
  const skipped = session.run('must-not-run', 5_000, controller.signal)
  const last = session.run('last', 5_000)
  controller.abort()
  const cancelled = await skipped
  assert.equal(cancelled.aborted, true)
  assert.equal(cancelled.restarted, false)
  await setImmediate()
  assert.deepEqual(shells[0]!.commands, [boot, 'first'])
  gate.resolve()
  await Promise.all([first, last])
  assert.equal(shells.length, 1)
  assert.deepEqual(shells[0]!.commands, [boot, 'first', 'last'])
})

test('a stdin frame that settles normally cleans its own file and never needs session cleanup', async t => {
  const { session, stdinCleanups } = await tracked(t, () => ({ status: 0 }))
  assert.equal((await session.run('cat', 5_000, undefined, false, 'payload-line\n')).exitCode, 0)
  assert.equal(stdinCleanups.length, 0, 'the shell already removed settled input')
  await session.dispose()
  assert.equal(stdinCleanups.length, 0)
})

test('[invariant] a killed stdin frame is cleaned after shell death and before rebuild, at most once', async t => {
  const { session, shells, stdinCleanups, events } = await tracked(t)
  const run = await session.run('sleep 99', 10_000, abortSoon(), false, 'secret staged input')
  assert.equal(run.aborted, true)
  assert.equal(stdinCleanups.length, 1, 'exactly one cleanup pass for unsettled input')
  const staged = /\/tmp\/dsh-stdin-[0-9a-f-]+/.exec(shells[0]!.frames.find(f => f.includes('/tmp/dsh-stdin-')) ?? '')
  assert.ok(staged !== null, 'the first shell received a staged path')
  assert.ok(stdinCleanups[0]!.includes(`'${staged[0]}'`), 'cleanup names the exact staged path')
  const cleanup = events.indexOf('stdin-cleanup'), term = events.indexOf('terminate-launcher')
  const second = events.indexOf('spawn-launcher', term + 1)
  assert.ok(term !== -1 && cleanup > term, 'stdin cleanup follows shell termination')
  assert.ok(second !== -1 && cleanup < second, 'cleanup finishes before rebuild')
  await session.dispose()
  assert.equal(stdinCleanups.length, 1, 'later dispose must not spawn another rm -f')
})
