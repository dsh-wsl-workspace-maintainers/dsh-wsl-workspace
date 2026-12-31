/**
 * The session lifecycle, offline: spawn → frame → settle, and the four ways a call can end badly.
 *
 * `src/host/wsl-bash-session.ts` is the plugin's most defection-dense core (the 2026-10-24 audit:
 * 1 026 lines with 7 offline cases, all of them spill arithmetic), and until this file its
 * lifecycle was reachable only on a real distribution — an ubuntu contributor or CI job could
 * change it blind. These tests drive the class through its own protocol — real `encodeFrame` lines
 * in, real NUL records out — over a fake `subprocess.spawn` handle, so what is under test is the
 * session's state machine, not its collaborators:
 *
 *   · one command round-trips, and the shell's echo of the frame never reaches the answer;
 *   · a command that wedges runs exactly once — the deadline rebuilds the session and does not
 *     re-execute a live command (`git commit`, `rm`) a second time;
 *   · a dead shell is rebuilt for the next call without replaying a submitted command;
 *   · a caller abort reports itself as the caller's action, not a timeout, and does not re-run;
 *   · two concurrent calls serialise on the one-frame-in-flight protocol;
 *   · a disposed session refuses further work.
 *
 * Deliberately not here: the watchdog's `/proc` reads (`tests/wsl-bash-starve.test.ts` pins the
 * reading against transcribed real rows), spill arithmetic (`tests/wsl-bash-spill.test.ts`), and
 * how a real 9P pipe fragments (`scripts/compatibility/bash-session-real.mjs`).
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { workspaceStore } from './support/workspace-store.ts'
import { listWorkspaceKeys, listWorkspaceRecords, registerWindowsWorkspace, setWorkspaceUsername, unregisterWorkspace } from '../src/shared/wsl-credentials.ts'

import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { BOOTSTRAP_COMMAND, RECORD_TAG, STATE_TAG } from '../src/host/wsl-bash-protocol.ts'
import { apply as applyBash } from '../src/host/wsl-bash-tool.ts'
import { fakeContext } from './support/fake-context.ts'
import { WslBashSession, type WslBashSpawnHost, type WslBashSessionSpec } from '../src/host/wsl-bash-session.ts'

/** One scripted outcome for a command. `silent` never answers; `exit` ends the shell instead. */
interface Answer {
  stdout?: string
  stderr?: string
  stderrChunks?: Buffer[]
  status?: number
  /** Never write the completion record: the frame wedges until its deadline. */
  silent?: boolean
  /** Write stdout, then end the shell with this code and no completion record. */
  exit?: number
  /** Hold the answer until this resolves, so a test can prove another call is queued behind it. */
  gate?: Promise<void>
}

/** The command text a frame line carries (its payload is base64 inside the `eval`). */
function commandOf(frame: string): string {
  // Anchor on the eval payload: a stdin-bearing frame also has an earlier base64 `printf` for stdin.
  return Buffer.from(/eval "\$\(printf %s '([A-Za-z0-9+/=]+)' \| base64 -d\)"/.exec(frame)?.[1] ?? '', 'base64').toString('utf8')
}

/** The nonce a frame line will answer with (printed beside `$__dsh_status`). */
function nonceOf(frame: string): string {
  return /'([^']+)' "\$__dsh_status"/.exec(frame)?.[1] ?? ''
}

/**
 * A `wsl.exe` stand-in that speaks the protocol: on a frame it echoes the line to stderr (the
 * shell's line editor does), answers with the scripted bytes, writes the stderr-end marker, the
 * completion record, and — a few ms later, as the real shell does — the state record.
 */
class FakeShell {
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()
  readonly frames: string[] = []
  terminated = false
  private settle!: (outcome: { exitCode: number | null }) => void
  readonly done: Promise<{ exitCode: number | null }>
  readonly stdin = {
    write: (frame: string): void => {
      this.frames.push(frame)
      const command = commandOf(frame)
      const nonce = nonceOf(frame)
      const answer = this.script(command)
      const state = Buffer.from('#dsh-section pwd\nPWD=/tmp/ws\n#dsh-section pid\nPID=4242\n#dsh-section functions-count\n0\n', 'utf8')
      void (async () => {
        await answer.gate
        await new Promise(resolve => setTimeout(resolve, 1))
        if (answer.silent === true) return
        if (answer.exit !== undefined) {
          this.stdout.emit('data', Buffer.from(answer.stdout ?? '', 'utf8'))
          if (answer.stderr) this.stderr.emit('data', Buffer.from(answer.stderr))
          this.settle({ exitCode: answer.exit })
          return
        }
        this.stderr.emit('data', Buffer.from(`\r${frame.slice(-70).trimEnd()}\n`, 'utf8'))
        if (answer.stderr !== undefined) this.stderr.emit('data', Buffer.from(answer.stderr, 'utf8'))
        for (const chunk of answer.stderrChunks ?? []) this.stderr.emit('data', chunk)
        this.stderr.emit('data', Buffer.from([0]))
        if (answer.stdout !== undefined) this.stdout.emit('data', Buffer.from(answer.stdout, 'utf8'))
        this.stdout.emit('data', Buffer.from(`\0${RECORD_TAG}\0${nonce}\0${answer.status ?? 0}\0`, 'latin1'))
        setTimeout(() => this.stdout.emit('data', Buffer.from(`\0${STATE_TAG}\0${nonce}\0${state.toString('base64')}\0`, 'latin1')), 3)
      })()
    },
  }

  private readonly script: (command: string) => Answer

  constructor(script: (command: string) => Answer) {
    this.script = script
    this.done = new Promise(resolve => { this.settle = resolve })
  }

  terminate(): void {
    this.terminated = true
    this.settle({ exitCode: null })
  }
}

/** A spawn seam that hands out scripted shells and remembers every one it made. */
function fakeHost(script: (command: string) => Answer): { host: WslBashSpawnHost, shells: FakeShell[] } {
  const shells: FakeShell[] = []
  return {
    shells,
    host: {
      subprocess: {
        spawn: (): SubprocessHandle => {
          const shell = new FakeShell(script)
          shells.push(shell)
          return shell as unknown as SubprocessHandle
        },
      },
    },
  }
}

/** A spec with the watchdog switched off (`reaperArgv: []`), so these tests are about the lifecycle. */
function spec(): WslBashSessionSpec {
  return {
    argv: ['wsl.exe', '-d', 'Ubuntu'],
    cwd: 'C:\\tmp',
    env: {},
    graceMs: 50,
    bootTimeoutMs: 2_000,
    maxOutputBytes: 1024 * 1024,
    sessionToken: 'offline-test',
    reaperArgv: [],
    witnessArgv: [],
  }
}

const BOOT: Answer = {}
const tick = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function bashTool(host: WslBashSpawnHost) {
  let execute!: (args: unknown, exec: unknown) => Promise<unknown>
  const tools = { register(tool: { execute: typeof execute }) { execute = tool.execute } }
  let dispose!: () => void
  const ctx = { effect: (fn: () => () => void) => { dispose = fn() } }
  const events = new Map<string, (...args: unknown[]) => void>()
  const scope = Object.assign(fakeContext({ ...host, tools }), {
    on(name: string, handler: (...args: unknown[]) => void) { events.set(name, handler) },
  })
  applyBash(scope)
  return { execute, ctx, close: () => dispose?.(), events }
}

test('a live shell accepts aliases but never executes in a different workspace', async () => {
  const { host, shells } = fakeHost(() => BOOT)
  const { execute, ctx, close } = bashTool(host)
  const run = (cwd: string, workdir?: string) => execute(
    { command: 'pwd', description: 'check workspace', ...(workdir ? { workdir } : {}) },
    { agent: { ctx, id: 'fixed', session: { header: { cwd } } } },
  )
  try {
    await run('//wsl.localhost/Debian/repo')
    await run('//wsl$/Debian/repo/')
    await run('//wsl$/debian/repo', 'D:\\Work\\Repo')
    await run('//wsl$/Debian/repo', 'docs')
    await assert.rejects(run('//wsl$/Debian/repo', '//wsl$/Alpine/repo'), /Alpine.*Debian/)
    await assert.rejects(run('//wsl$/Debian/Repo'), /workspace changed/)
    assert.equal(shells.length, 1)
    assert.deepEqual(shells[0]!.frames.map(commandOf), [
      BOOTSTRAP_COMMAND, 'pwd', 'pwd', "cd -- '/mnt/d/Work/Repo' && { pwd\n}", "cd -- '/repo/docs' && { pwd\n}",
    ])
  } finally { close() }
})

test('replacing a checkout at the same path never reuses the removed shell directory', async () => {
  const { host, shells } = fakeHost(() => BOOT)
  const { execute, ctx, close, events } = bashTool(host)
  const session = { id: 'review', header: { cwd: '//wsl$/Debian/repo/trees/review' } }
  const run = () => execute({ command: 'pwd', description: 'check restored directory' }, { agent: { id: 'owner', ctx, session } })
  try {
    await run()
    events.get('workspace/session-archived')?.({ sessionId: 'other' })
    await run()
    assert.equal(shells.length, 1)
    events.get('workspace/session-archived')?.({ sessionId: session.id })
    await run()
    assert.equal(shells[0]!.terminated, true)
    assert.equal(shells.filter(shell => shell.frames.length > 0).length, 2)
  } finally { close() }
})

test('concurrent first calls share one bootstrap instead of writing before the shell is ready', async () => {
  const { host, shells } = fakeHost(command =>
    command === BOOTSTRAP_COMMAND ? BOOT : command === 'first' ? { stdout: 'A\n' } : { stdout: 'B\n' })
  const { execute, ctx, close } = bashTool(host)
  const agent = { agent: { ctx, id: 'fixed', session: { id: 's1', header: { cwd: '//wsl.localhost/Debian/repo' } } } }
  try {
    const first = execute({ command: 'first', description: 'first call' }, agent)
    const second = execute({ command: 'second', description: 'second call' }, agent)
    const [a, b] = await Promise.all([first, second]) as [{ stdout: { text: string } }, { stdout: { text: string } }]
    assert.deepEqual([a.stdout.text, b.stdout.text], ['A\n', 'B\n'])
    assert.equal(shells.length, 1, 'both calls use the one session created for the owner')
    assert.deepEqual(shells[0]!.frames.map(commandOf), [BOOTSTRAP_COMMAND, 'first', 'second'])
  } finally { close() }
})

test('a failed bootstrap rejects all waiters and a later call gets a fresh shell', async () => {
  let boots = 0
  const { host, shells } = fakeHost(command =>
    command === BOOTSTRAP_COMMAND && ++boots === 1 ? { exit: 1 } : BOOT)
  const { execute, ctx, close } = bashTool(host)
  const call = () => execute({ command: 'pwd', description: 'after startup' },
    { agent: { ctx, id: 'fixed', session: { header: { cwd: '//wsl$/Debian/repo' } } } })
  try {
    await Promise.all([assert.rejects(call(), /bootstrap/), assert.rejects(call(), /bootstrap/)])
    assert.deepEqual(shells[0]!.frames.map(commandOf), [BOOTSTRAP_COMMAND])
    assert.equal(shells[0]!.terminated, true)
    await call()
    assert.equal(shells.length, 2)
    assert.deepEqual(shells[1]!.frames.map(commandOf), [BOOTSTRAP_COMMAND, 'pwd'])
  } finally { close() }
})

test('one command round-trips, and the frame echo never reaches the answer', async () => {
  const { host, shells } = fakeHost(command =>
    command === BOOTSTRAP_COMMAND ? BOOT : { stdout: 'hi\n', stderr: 'warn\n', status: 0 })
  const session = new WslBashSession(host, spec())
  await session.start()
  const run = await session.run('echo hi', 2_000)
  assert.deepEqual(
    { stdout: run.stdout, stderr: run.stderr, exitCode: run.exitCode, timedOut: run.timedOut, aborted: run.aborted, shellExited: run.shellExited, restarted: run.restarted },
    { stdout: 'hi\n', stderr: 'warn\n', exitCode: 0, timedOut: false, aborted: false, shellExited: false, restarted: false },
    'the answer is the command\'s own bytes — the echoed frame line is protocol, not stderr')
  assert.equal(shells.length, 1, 'a healthy session never spawns a second shell')
  assert.deepEqual(shells[0]!.frames.map(commandOf), [BOOTSTRAP_COMMAND, 'echo hi'])
  await session.dispose()
})

test('a wedged command runs exactly once: the deadline rebuilds without re-executing a live command', async () => {
  const { host, shells } = fakeHost(command =>
    command === BOOTSTRAP_COMMAND ? BOOT : command === 'git commit' ? { silent: true } : { status: 0 })
  const session = new WslBashSession(host, spec())
  await session.start()
  const run = await session.run('git commit', 150)
  assert.equal(run.timedOut, true, 'the deadline the caller asked for is what ended the call')
  assert.equal(run.restarted, true, 'the session rebuilt so the next call does not queue behind the wedge')
  assert.equal(run.exitCode, -1, 'a killed deadline reports -1, not a shell status it never read')
  assert.equal(shells[0]!.frames.filter(frame => commandOf(frame) === 'git commit').length, 1,
    'the command went out exactly once — a merely-slow command must not be executed twice')
  assert.equal(shells.length, 2, 'the rebuild spawned a replacement shell')
  assert.ok(shells[1]!.frames.some(frame => commandOf(frame).includes('cd "/tmp/ws"')),
    'the rebuilt shell is brought back to the recorded working directory before anything else')
  await session.dispose()
})

test('a shell exit after a write preserves the first result and rebuilds for the next command', async () => {
  const effects: string[] = []
  const { host, shells } = fakeHost(command => {
    if (command === 'independent') return { stdout: 'ready' }
    if (command !== 'append; exit 3') return BOOT
    effects.push('write')
    return effects.length === 1 ? { stdout: 'out', stderr: 'err', exit: 3 } : { status: 0 }
  })
  const session = new WslBashSession(host, spec())
  try {
    const run = await session.run('append; exit 3', 2_000)
    assert.equal(run.restarted, true)
    assert.equal(run.shellExited, true)
    assert.equal(run.exitCode, 3)
    assert.equal(run.stdout, 'out')
    assert.equal(run.stderr, 'err')
    assert.equal(shells[0]!.terminated, true)
    assert.equal((await session.run('independent', 2_000)).stdout, 'ready')
    assert.equal(shells[1]!.frames.map(commandOf).at(-1), 'independent')
    assert.deepEqual(effects, ['write'])
  } finally { await session.dispose() }
})

test('a completed command keeps its status when the shell exits between requests', async () => {
  const { host, shells } = fakeHost(command => command === 'append'
    ? { stdout: 'written', status: 4 } : command === 'next' ? { stdout: 'ready' } : BOOT)
  const session = new WslBashSession(host, spec())
  try {
    const first = await session.run('append', 2_000)
    assert.equal(first.exitCode, 4)
    assert.equal(first.stdout, 'written')
    shells[0]!.terminate()
    await new Promise<void>(resolve => setImmediate(resolve))
    const [next, last] = await Promise.all([session.run('next', 2_000), session.run('last', 2_000)])
    assert.equal(next.stdout, 'ready')
    assert.equal(next.restarted, true)
    assert.equal(last.restarted, false)
    assert.equal(shells.length, 2)
    assert.deepEqual(shells[0]!.frames.map(commandOf), [BOOTSTRAP_COMMAND, 'append'])
    const replacement = shells[1]!.frames.map(commandOf)
    assert.equal(replacement[0], BOOTSTRAP_COMMAND)
    assert.ok(replacement.some(frame => frame.includes('/tmp/ws')))
    assert.deepEqual(replacement.filter(frame => ['append', 'next', 'last'].includes(frame)), ['next', 'last'])
  } finally { await session.dispose() }
})

test('a failed idle restart leaves the new command unsent and another call can start fresh', async () => {
  const { host, shells } = fakeHost(() => BOOT)
  const spawn = host.subprocess.spawn
  let starts = 0
  host.subprocess.spawn = request => {
    if (++starts === 2) throw new Error('idle restart failed')
    return spawn(request)
  }
  const session = new WslBashSession(host, spec())
  try {
    await session.start()
    shells[0]!.terminate()
    await assert.rejects(session.run('unsent', 2_000), /idle restart failed/)
    assert.equal((await session.run('fresh', 2_000)).exitCode, 0)
    assert.deepEqual(shells.flatMap(shell => shell.frames.map(commandOf)),
      [BOOTSTRAP_COMMAND, BOOTSTRAP_COMMAND, 'fresh'])
  } finally { await session.dispose() }
})

test('stderr marker closes an unterminated UTF-8 tail even across chunks', async () => {
  const tail = Buffer.from('诊断')
  const { host } = fakeHost(command => command === 'first'
    ? { stderr: 'one\n', stderrChunks: [tail.subarray(0, 2), tail.subarray(2)] }
    : command === 'second' ? { stderr: 'second' } : BOOT)
  const session = new WslBashSession(host, spec())
  try {
    assert.equal((await session.run('first', 2_000)).stderr, 'one\n诊断')
    assert.equal((await session.run('second', 2_000)).stderr, 'second')
  } finally { await session.dispose() }
})

test('failure to spawn the replacement shell cannot mask the submitted command result', async () => {
  const { host } = fakeHost(command => command === 'exit 4' ? { stdout: 'first', exit: 4 } : BOOT)
  const spawn = host.subprocess.spawn
  let starts = 0
  host.subprocess.spawn = request => {
    if (++starts === 2) throw new Error('replacement unavailable')
    return spawn(request)
  }
  const session = new WslBashSession(host, spec())
  try {
    const run = await session.run('exit 4', 2_000)
    assert.equal(run.recoveryFailed, true)
    assert.equal(run.exitCode, 4)
    assert.equal(run.stdout, 'first')
    assert.equal((await session.run('next', 2_000)).exitCode, 0)
    assert.equal(starts, 3)
  } finally { await session.dispose() }
})

test('damaged session registrations reject reads and writes without losing the original bytes', t => {
  const file = workspaceStore(t)
  const cwd = '//wsl$/Debian/tmp'
  setWorkspaceUsername(cwd, 'first')
  const saved = readFileSync(file)
  for (const invalid of [saved.subarray(0, -2), Buffer.from('[]'), Buffer.from('{"D:/work":null}'),
    Buffer.from('{"D:/work":{"distro":42}}'), Buffer.from([0xff])]) {
    writeFileSync(file, invalid)
    assert.throws(listWorkspaceKeys, /repair/)
    assert.throws(() => setWorkspaceUsername(cwd, 'second'), /repair/)
    assert.throws(() => registerWindowsWorkspace('D:/work', 'Debian', undefined), /repair/)
    assert.throws(() => unregisterWorkspace(cwd), /repair/)
    assert.deepEqual(readFileSync(file), invalid)
  }
  writeFileSync(file, saved)
  setWorkspaceUsername(cwd, 'second')
  assert.equal(listWorkspaceRecords()[0]?.username, 'second')
})

test('UNC exit persists across user aliases and default-user sessions until explicit re-entry', t => {
  workspaceStore(t)
  for (const user of [undefined, 'dev']) {
    const cwd = '//wsl$/Debian/Repo'
    setWorkspaceUsername(cwd, user)
    const path = unregisterWorkspace('//wsl.localhost/debian/Repo', true)
    assert.ok(path)
    assert.deepEqual(listWorkspaceRecords(true), [{ path, autoBind: false }])
    assert.deepEqual(listWorkspaceKeys(), [])
    setWorkspaceUsername(cwd, user)
    assert.equal(listWorkspaceRecords(true).length, user ? 1 : 0)
    assert.equal(listWorkspaceRecords(true)[0]?.username, user)
  }
})

test('a caller abort is the caller\'s action, never a timeout, and the command is not re-run', async () => {
  const { host, shells } = fakeHost(command =>
    command === BOOTSTRAP_COMMAND ? BOOT : command === 'sleep 99' ? { silent: true } : { status: 0 })
  const events: string[] = []
  const spawnShell = host.subprocess.spawn
  host.subprocess.spawn = request => {
    const { argv, env } = request as { argv: readonly string[]; env: Record<string, string> }
    if (argv[0] === 'reaper') {
      const script = argv.at(-1) ?? ''
      if (script.includes('/proc/4242/environ')) {
        assert.equal(env.DSH_WSL_SESSION, undefined, 'the helper does not inherit the token it checks')
        assert.ok(script.includes("grep -Fzxq -- 'DSH_WSL_SESSION=offline-test' /proc/4242/environ"))
        assert.match(script, /kill -KILL -- 4242;/)
        assert.doesNotMatch(script, /[*?]/, 'the cancellation helper names only the owned shell PID')
        events.push('linux-shell')
      } else {
        events.push('reap')
      }
      return { done: Promise.resolve({ exitCode: 0 }) } as unknown as SubprocessHandle
    }
    const handle = spawnShell(request)
    const shell = shells.at(-1)!
    const terminate = shell.terminate.bind(shell)
    shell.terminate = () => { events.push('windows-launcher'); terminate() }
    return handle
  }
  const session = new WslBashSession(host, { ...spec(), reaperArgv: ['reaper'], env: { DSH_WSL_SESSION: 'offline-test' } })
  await session.start()
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 60)
  const run = await session.run('sleep 99', 10_000, controller.signal)
  assert.equal(run.aborted, true, 'the caller cancelled, and the answer says so rather than inventing a timeout')
  assert.equal(run.timedOut, false)
  assert.equal(run.restarted, true, 'the session still rebuilt — a wedged pipe is wedged whoever ended the call')
  assert.equal(shells[0]!.frames.filter(frame => commandOf(frame) === 'sleep 99').length, 1)
  assert.equal(shells[1]!.frames.filter(frame => commandOf(frame) === 'sleep 99').length, 0,
    'a cancelled command is not executed a second time')
  assert.deepEqual(events, ['linux-shell', 'windows-launcher', 'reap'], 'stop Linux before the launcher can interrupt its child')
  events.length = 0
  const timedOut = await session.run('sleep 99', 120)
  assert.equal(timedOut.timedOut, true)
  assert.deepEqual(events, ['windows-launcher', 'reap'], 'only explicit caller cancellation changes teardown order')
  await session.dispose()
})

test('two concurrent calls serialise on the one-frame-in-flight protocol', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  const { host, shells } = fakeHost(command =>
    command === BOOTSTRAP_COMMAND ? BOOT : command === 'first' ? { stdout: 'A\n', gate } : { stdout: 'B\n' })
  const session = new WslBashSession(host, spec())
  await session.start()
  const first = session.run('first', 5_000)
  const second = session.run('second', 5_000)
  await tick(30)
  const sentEarly = shells[0]!.frames.map(commandOf)
  assert.ok(sentEarly.includes('first') && !sentEarly.includes('second'),
    'the second frame must not be written while the first is in flight — two writers would make the records ambiguous')
  release()
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual([a.stdout, b.stdout], ['A\n', 'B\n'], 'each call settles with its own answer')
  const order = shells[0]!.frames.map(commandOf)
  assert.ok(order.indexOf('first') < order.indexOf('second'), 'the calls answer in the order they were made')
  await session.dispose()
})

test('a foreground read on the shell survives the early watchdog observations', async () => {
  let finish: () => void = () => {}
  const gate = new Promise<void>(resolve => { finish = resolve })
  const { host } = fakeHost(command => command === BOOTSTRAP_COMMAND ? BOOT : { gate, stdout: 'RC=142\n' })
  const spawnShell = host.subprocess.spawn
  let probes = 0
  let stops = 0
  host.subprocess.spawn = request => {
    const { argv } = request as { argv: readonly string[] }
    if (argv[0] !== 'watchdog') return spawnShell(request)
    const stdout = new EventEmitter()
    const done = new Promise<{ exitCode: number }>(resolve => {
      queueMicrotask(() => {
        if (argv.at(-1)?.startsWith('root=')) {
          probes += 1
          stdout.emit('data', Buffer.from('P 4242 4242 4242 Ss+ w=wait_woken c=1,2 tty=1 comm=bash role=shell\nDSH_PROBE_DONE\n'))
          if (probes === 2) finish()
        } else {
          stops += 1
          finish()
        }
        resolve({ exitCode: 0 })
      })
    })
    return { stdout, done } as unknown as SubprocessHandle
  }
  const session = new WslBashSession(host, { ...spec(), reaperArgv: ['watchdog'] })
  await session.start()
  try {
    const run = await session.run('read -t 2 x < /dev/tty; echo RC=$?', 8_000)
    assert.ok(probes >= 2, 'the watchdog really saw the terminal wait more than once')
    assert.equal(stops, 0, 'an early foreground wait must not restart the shell')
    assert.equal(run.stdout, 'RC=142\n')
    assert.equal(run.restarted, false)
    assert.equal(run.starved, undefined)
  } finally {
    await session.dispose()
  }
})

test('a disposed session refuses further work and takes its shell down', async () => {
  const { host, shells } = fakeHost(() => BOOT)
  const session = new WslBashSession(host, spec())
  await session.start()
  await session.dispose()
  assert.equal(shells[0]!.terminated, true, 'dispose terminates the child rather than leaking it')
  await assert.rejects(session.run('echo hi', 1_000), /the session is closed/,
    'a disposed session must fail loudly, not queue work onto a shell nobody owns')
})

test('disposing an in-flight call prevents recovery from resurrecting the session', async () => {
  const sent = Promise.withResolvers<void>()
  const { host, shells } = fakeHost(command => {
    if (command === 'sleep 99') sent.resolve()
    return { silent: command === 'sleep 99' }
  })
  const session = new WslBashSession(host, spec())
  await session.start()
  const pending = session.run('sleep 99', 5_000)
  await sent.promise
  const rejected = assert.rejects(pending, /the session is closed/)
  await session.dispose()
  await rejected
  assert.equal(shells.length, 1, 'dispose leaves no replacement shell behind')
  assert.equal(shells[0]!.terminated, true)
})

test('closing during recovery cannot spawn a replacement after the reaper returns', async () => {
  const { host, shells } = fakeHost(command => command === 'exit' ? { exit: 2 } : BOOT)
  const spawn = host.subprocess.spawn
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  host.subprocess.spawn = (request) => {
    if ((request as { argv: string[] }).argv[0] !== 'reaper') return spawn(request)
    entered.resolve()
    return { done: gate.promise } as unknown as SubprocessHandle
  }
  const session = new WslBashSession(host, { ...spec(), reaperArgv: ['reaper'] })
  await session.start()
  const pending = assert.rejects(session.run('exit', 5_000), /the session is closed/)
  await entered.promise
  const closed = session.dispose()
  gate.resolve()
  await Promise.all([closed, pending])
  assert.equal(shells.length, 1, 'a retired owner never gets a second shell')
  assert.equal(shells[0]!.terminated, true)
})

test('a queued cancellation skips the frame and leaves its neighbours on the same shell', { timeout: 3_000 }, async () => {
  const gate = Promise.withResolvers<void>()
  const sent = Promise.withResolvers<void>()
  const { host, shells } = fakeHost(command => {
    if (command !== 'first') return BOOT
    sent.resolve()
    return { gate: gate.promise }
  })
  const session = new WslBashSession(host, spec())
  await session.start()
  const controller = new AbortController()
  try {
    const first = session.run('first', 5_000)
    await sent.promise
    const skipped = session.run('must-not-run', 5_000, controller.signal)
    const last = session.run('last', 5_000)
    controller.abort()
    const cancelled = await skipped
    assert.equal(cancelled.aborted, true)
    assert.equal(cancelled.restarted, false)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(shells[0]!.frames.map(commandOf), [BOOTSTRAP_COMMAND, 'first'])
    gate.resolve()
    await Promise.all([first, last])
    assert.equal(shells.length, 1)
    assert.deepEqual(shells[0]!.frames.map(commandOf), [BOOTSTRAP_COMMAND, 'first', 'last'])
  } finally { await session.dispose() }
})

/** Spawn wrapper that answers `reaper` helper scripts locally and records `rm -f` stdin cleanups. */
function trackingReaperHost(script: (command: string) => Answer): {
  host: WslBashSpawnHost
  shells: FakeShell[]
  stdinCleanups: string[]
  events: string[]
} {
  const base = fakeHost(script)
  const stdinCleanups: string[] = []
  const events: string[] = []
  const innerSpawn = base.host.subprocess.spawn
  base.host.subprocess.spawn = request => {
    const { argv, env } = request as { argv: readonly string[]; env: Record<string, string> }
    if (argv[0] === 'reaper') {
      const body = argv.at(-1) ?? ''
      if (body.startsWith('rm -f --')) {
        stdinCleanups.push(body)
        events.push('stdin-cleanup')
        assert.equal(env.DSH_WSL_SESSION, undefined, 'stdin cleanup helper must not inherit the session token')
        return { done: Promise.resolve({ exitCode: 0 }) } as unknown as SubprocessHandle
      }
      events.push(body.includes('/proc/4242/environ') && body.includes('kill -KILL') ? 'linux-shell' : 'reap')
      return { done: Promise.resolve({ exitCode: 0 }), stdout: undefined } as unknown as SubprocessHandle
    }
    events.push('spawn-launcher')
    const handle = innerSpawn(request)
    const shell = base.shells.at(-1)!
    const terminate = shell.terminate.bind(shell)
    shell.terminate = () => { events.push('terminate-launcher'); terminate() }
    return handle
  }
  return { host: base.host, shells: base.shells, stdinCleanups, events }
}

test('a stdin frame that settles normally cleans its own file and never needs session cleanup', async () => {
  const { host, stdinCleanups } = trackingReaperHost(command => (command === BOOTSTRAP_COMMAND ? BOOT : { status: 0 }))
  const session = new WslBashSession(host, { ...spec(), reaperArgv: ['reaper'] })
  await session.start()
  const run = await session.run('cat', 5_000, undefined, false, 'payload-line\n')
  assert.equal(run.exitCode, 0)
  assert.equal(stdinCleanups.length, 0, 'the shell already ran rm -f on settled frames; session must not re-remove')
  await session.dispose()
  assert.equal(stdinCleanups.length, 0)
})

test('[invariant] a killed stdin frame is cleaned after shell death and before rebuild, at most once', async () => {
  const { host, shells, stdinCleanups, events } = trackingReaperHost(command =>
    command === BOOTSTRAP_COMMAND ? BOOT : command === 'sleep 99' ? { silent: true } : { status: 0 })
  const session = new WslBashSession(host, { ...spec(), reaperArgv: ['reaper'] })
  await session.start()
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 60)
  const run = await session.run('sleep 99', 10_000, controller.signal, false, 'secret staged input')
  assert.equal(run.aborted, true)
  assert.equal(stdinCleanups.length, 1, 'exactly one cleanup pass for the unsettled staged file')
  const stagedMatch = /\/tmp\/dsh-stdin-[0-9a-f-]+/.exec(shells[0]!.frames.find(f => f.includes('/tmp/dsh-stdin-')) ?? '')
  assert.ok(stagedMatch !== null, 'the first shell received a frame with a staged path')
  assert.ok(stdinCleanups[0]!.includes(`'${stagedMatch[0]}'`), 'cleanup names the exact staged path of the killed frame')

  const cleanupIndex = events.indexOf('stdin-cleanup')
  const termIndex = events.indexOf('terminate-launcher')
  const secondLauncherIndex = events.indexOf('spawn-launcher', termIndex + 1)
  assert.ok(termIndex !== -1 && cleanupIndex > termIndex, 'stdin files are removed only after the shell is terminated')
  assert.ok(secondLauncherIndex !== -1 && cleanupIndex < secondLauncherIndex, 'cleanup finishes before the replacement shell is spawned')

  await session.dispose()
  assert.equal(stdinCleanups.length, 1, 'a later dispose with nothing pending spawns no further rm -f')
})
