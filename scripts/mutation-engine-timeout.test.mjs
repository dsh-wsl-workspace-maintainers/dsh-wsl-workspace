// Builtins only. A timeout must terminate the whole process tree, keep
// earlier assertion evidence and never count as an ordinary gate exit.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { scratch, testEnv } from '../tests/support/scratch.ts'
import { gateTimeoutMs, observedFailure, runTimedCommand, failureEvidence } from './mutation-engine.mjs'

test('replay associates the assertion with its failing check in TAP and spec reports', () => {
  const check = (output, props) => failureEvidence('unit', { status: 1, output, ...props }, { evidence: /workdir/ })
  const tap = "not ok 2 - workdir round trip\n  code: 'ERR_ASSERTION'"
  const spec = '✖ workdir round trip (2.1ms)\n  AssertionError [ERR_ASSERTION]: mismatch'
  for (const output of ['process crashed', 'ok 1 - workdir\nnot ok 2 - unrelated',
    '✖ workdir\n  Error: EACCES\n✖ unrelated\n  AssertionError [ERR_ASSERTION]: workdir',
    tap.replace('ERR_ASSERTION', 'ENOENT'), tap.replace('round trip', 'file.test.mjs'),
    'SyntaxError: bad import\n' + spec, 'ERR_MODULE_NOT_FOUND\n' + tap]) assert.deepEqual(check(output), [])
  for (const report of [tap, spec]) {
    assert.deepEqual(check(report, { status: 7 }), [])
    assert.deepEqual(check(report, { timedOut: true }), [])
    assert.deepEqual(check(report), ['workdir round trip'])
  }
})

test('libsync must name the planted artifact, never incidental changes from a rebuild', () => {
  const red = { status: 1, output: 'verify-lib-sync: RED\n     M lib/index.js' }
  const check = file => failureEvidence('libsync', red, { evidence: /lib/ }, file)
  assert.deepEqual(check('src/index.ts'), [])
  assert.deepEqual(check('lib/client.js'), [])
  assert.deepEqual(check('lib/index.js'), ['lib/index.js differs from HEAD'])
})

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

async function goneWithin(pids, ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (pids.every(pid => !alive(pid))) return true
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return pids.every(pid => !alive(pid))
}

test('runTimedCommand passes through clean exit and ordinary non-zero exit without flagging timeout', () => {
  for (const [script, status, text] of [
    ['process.stdout.write("中文输出 complete")', 0, '中文输出 complete'],
    ['process.stderr.write("real failure\\n"); process.exit(7)', 7, 'real failure'],
  ]) {
    const result = runTimedCommand(process.execPath, ['-e', script], { timeoutMs: 15_000 })
    assert.equal(result.ok, status === 0)
    assert.equal(result.timedOut, false)
    assert.equal(result.status, status)
    assert.ok(result.output.includes(text), 'expected ' + text + ' in ' + JSON.stringify(result.output))
  }
})

test('a hung process tree (parent plus grandchild) is killed on timeout and never reported ok', async t => {
  const pidFile = join(scratch(t, 'dsh-gate-timeout-'), 'pids.json')
  const script = [
    "const { spawn } = require('node:child_process')",
    "const fs = require('node:fs')",
    "const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe'] })",
    'fs.writeFileSync(process.argv[1], JSON.stringify({ parent: process.pid, grand: grand.pid }))',
    'setInterval(() => {}, 1000)',
  ].join('\n')
  const started = Date.now()
  const result = runTimedCommand(process.execPath, ['-e', script, pidFile], { timeoutMs: 1_200 })
  const elapsed = Date.now() - started
  assert.equal(result.ok, false, 'a timed-out run is never ok')
  assert.equal(result.timedOut, true, `expected timedOut, got ${JSON.stringify({ status: result.status, output: result.output })}`)
  assert.equal(result.status, 124, `wrapper timeout exit code 124, got ${result.status}`)
  assert.equal(result.timedOutAfterFailure, false, 'a silent hang has no assertion failure')
  assert.ok(elapsed < 20_000, `timeout must fire promptly, took ${elapsed} ms`)

  const pids = JSON.parse(readFileSync(pidFile, 'utf8'))
  assert.ok(await goneWithin([pids.parent, pids.grand], 6_000), `timed-out tree must be gone: ${JSON.stringify(pids)}`)
})

test('a timeout that already observed a real assertion failure is flagged separately', () => {
  const script = "process.stdout.write('not ok 1 - simulated failure\\n'); setInterval(() => {}, 1000)"
  const result = runTimedCommand(process.execPath, ['-e', script], { timeoutMs: 1_200 })
  assert.equal(result.ok, false)
  assert.equal(result.timedOut, true)
  assert.equal(result.timedOutAfterFailure, true)
})

test('observedFailure never mistakes wrapper timeout noise for an assertion failure', () => {
  assert.equal(observedFailure('ETIMEDOUT\nETIMEDOUT: taskkill timed out'), false)
  assert.equal(observedFailure('timeout waiting for socket close'), false)
  assert.equal(observedFailure('not ok 2 - guard fired'), true)
  assert.equal(observedFailure('✖ render test'), true)
  assert.equal(observedFailure('AssertionError [ERR_ASSERTION]: expected true'), true)
})

test('gateTimeoutMs prefers explicit override, then env, then per-gate default', t => {
  testEnv(t, { DSH_GATE_TIMEOUT_MS: undefined })
  assert.equal(gateTimeoutMs('unit'), 180_000)
  assert.equal(gateTimeoutMs('node'), 300_000)
  process.env.DSH_GATE_TIMEOUT_MS = '4321'
  assert.equal(gateTimeoutMs('unit'), 4321)
  assert.equal(gateTimeoutMs('unit', 99), 99, 'explicit override beats env')
  assert.throws(() => gateTimeoutMs('unit', 0), /invalid gate timeout/)
})
