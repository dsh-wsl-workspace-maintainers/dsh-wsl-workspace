// #51 A working inspector can still produce a shell that never reaches
// the host prompt. Exercise real probe nonces against both observed prompts.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  probePersistentShellReadiness,
  stripTerminalEscapes,
} from '../src/host/pty-readiness.ts'

const PATHS = { relayPath: 'D:/fake/lib/wsl-relay.js', nodePath: 'D:/fake/node.exe' }
const BUDGET_MS = 400
const PROBE_CWD = String.raw`\\wsl.localhost\Ubuntu\home`
const READY_PROMPT = '\u001b]133;D;0\u0007\u001b[?2004hdsh> '
const DEFAULT_PROMPT = 'ruler@ENMUSUBI\u001b[m:\u001b[m/home$ '

async function probe(options = {}, budget = 2_000, cwd = PROBE_CWD) {
  const prompt = options.prompt ?? DEFAULT_PROMPT
  const calls = { spawned: [], wrote: [], terminated: 0 }
  let emit = () => {}
  const handle = {
    output: {
      setEncoding() {},
      on(_event, listener) { emit = listener },
    },
    write: async (data) => {
      calls.wrote.push(data)
      // A PTY can echo a command without running it. Only the computed answer proves execution.
      const echoed = /echo (dshwslprobe)\$\(\( (\d+) \* 2 \)\)/.exec(data)
      if (options.silent !== true) setTimeout(() => emit(`${data.trim()}\r\n`), 0)
      if (echoed === null || options.executes === false || options.silent === true) return
      const answer = `${echoed[1]}${Number(echoed[2]) * 2}`
      setTimeout(() => emit(`${answer}\r\n${prompt}`), 5)
    },
    terminate: async () => { calls.terminated += 1 },
    done: options.exit === undefined
      ? new Promise(() => {})
      : Promise.reject(new Error(options.exit)),
  }
  if (options.noOutputStream === true) delete handle.output
  if (options.noWrite === true) delete handle.write
  const face = {
    spawnTerminal: async (spec) => {
      calls.spawned.push(spec)
      if (options.rejects !== undefined) throw new Error(options.rejects)
      // Wait for the listener installed after the awaited spawn.
      setTimeout(() => emit(`Welcome to Ubuntu\r\n${prompt}`), 0)
      return handle
    },
  }
  const result = await probePersistentShellReadiness(face, PATHS, cwd, budget)
  return { result, calls }
}

test('a shell that prints the controlled prompt and runs the command is ready', async () => {
  const { result, calls } = await probe({ prompt: READY_PROMPT })
  assert.equal(result.ready, true, result.detail)
  assert.match(result.detail, /command round-tripped with the readiness contract in \d+ms/)
  assert.equal(calls.spawned.length, 1, 'exactly one PTY allocated')
  assert.deepEqual(calls.spawned[0].argv, [PATHS.nodePath, PATHS.relayPath],
    'the relay is started the way the backend starts it')
  assert.equal(calls.terminated, 1, 'the probe process is taken down')
  assert.match(calls.wrote[0] ?? '', /^echo dshwslprobe\$\(\( \d{7,8} \* 2 \)\)\r$/,
    `the probe must send a command whose answer is not its own text, saw ${JSON.stringify(calls.wrote[0])}`)
})

function failure(title, options, pattern, reason, budget = BUDGET_MS) {
  test(title, async () => {
    const { result, calls } = await probe(options, budget)
    assert.equal(result.ready, false, reason ?? result.detail)
    assert.match(result.detail, pattern)
    if (options.prompt === DEFAULT_PROMPT) assert.match(result.detail, /prompt/, 'and the missing prompt')
    if (options.rejects === undefined) assert.equal(calls.terminated, 1, 'the probe shell is still taken down')
  })
}

failure('the distribution default prompt is NOT readiness (issue #51 point 2)',
  { prompt: DEFAULT_PROMPT }, /no OSC 133;D marker/, 'the host cannot recognise the default prompt')
failure('a shell that echoes but never executes is not ready',
  { prompt: READY_PROMPT, executes: false }, /never produced its computed answer/, 'an echo is not an execution')
failure('a shell that swallows the command entirely is not ready',
  { prompt: READY_PROMPT, silent: true }, /never produced its computed answer/, 'no echo and no answer')
failure('a shell that exits during the probe is not ready, and its message survives',
  { exit: 'Error: PTY shell exited during startup' }, /PTY shell exited during startup/, 'the host failure must survive', 2_000)
failure('a spawn that throws is not ready',
  { rejects: 'subprocess-local: terminal inspection is unsupported on platform win32' }, /spawnTerminal rejected the relay/)

test('an unreadable terminal handle is reported unverified, not failed', async () => {
  for (const variant of [{ noOutputStream: true }, { noWrite: true }]) {
    const { result, calls } = await probe({ ...variant, prompt: READY_PROMPT }, BUDGET_MS)
    assert.equal(result.ready, true, `${JSON.stringify(variant)}: an unknown handle is not evidence of a broken host`)
    assert.equal(result.unverifiable, true, `${JSON.stringify(variant)}: and the answer says it was not verified`)
    assert.match(result.detail, /NOT verified/)
    assert.equal(calls.terminated, 1, `${JSON.stringify(variant)}: the handle is still taken down`)
  }
})

test('no subprocess service at all leaves the previous answer intact', async () => {
  const result = await probePersistentShellReadiness(undefined, PATHS, PROBE_CWD, BUDGET_MS)
  assert.equal(result.ready, true)
  assert.equal(result.unverifiable, true)
  assert.match(result.detail, /no subprocess service/)
})

test('the prompt check survives ConPTY rendering the trailing space as a cursor move', () => {
  // Measured 2026-10-04: the wire can carry `dsh>` then `ESC [ 1 C` instead of a space.
  const wire = '\u001b]133;D;0\u0007\u001b[?2004hdsh>\u001b[1C'
  assert.ok(stripTerminalEscapes(wire).includes('dsh>'), 'the escape strip is what makes this check possible')
  assert.ok(!wire.includes('dsh> '), 'and the raw bytes really do not contain the trailing space')
})

test('the injected environment is minimal, not the host process environment', async () => {
  const { calls } = await probe({ prompt: READY_PROMPT })
  const env = calls.spawned[0].env
  assert.ok(!('HOME' in env) && !('USERPROFILE' in env), `a user profile must not ride along: ${Object.keys(env).join(', ')}`)
  assert.ok(!Object.keys(env).some(key => /KEY|PASSWORD|SECRET|TOKEN/i.test(key)), 'no credential-shaped name is forwarded')
  // System32 is joined with the native separator on each host.
  assert.ok(env.PATH.split(';')[0].endsWith('System32'),
    `wsl.exe, resolved by name, must be reachable first, saw ${JSON.stringify(env.PATH.slice(0, 60))}`)
})

test('the probe starts the relay in the SESSION cwd shape, and says so', async () => {
  const { result, calls } = await probe({ prompt: READY_PROMPT })
  assert.equal(calls.spawned[0].cwd, PROBE_CWD,
    'the cwd the backend will use is the cwd the probe must use')
  assert.match(PROBE_CWD, /^\\\\wsl\.localhost\\/, 'the fixture cwd really is a UNC path')
  assert.equal(result.ready, true, result.detail)
  assert.ok(!result.detail.includes('unverified'), `a UNC cwd pass must not carry the caveat: ${result.detail}`)
})

test('a pass at a Windows cwd is reported as NOT covering the UNC startup shape', async () => {
  // Retain the drive-relative input the old escaped literal produced.
  // Also check an actual absolute Windows path. Neither proves UNC startup.
  for (const cwd of ['C:Windows', 'C:\\Windows']) {
    const { result, calls } = await probe({ prompt: READY_PROMPT }, 2_000, cwd)
    assert.equal(calls.spawned[0].cwd, cwd)
    assert.equal(result.ready, true, 'the shell really is ready at that cwd')
    assert.match(result.detail, /NOT a WSL UNC path, so the UNC startup shape is unverified/,
      `and the log must say which shape it did not prove: ${result.detail}`)
  }
})
