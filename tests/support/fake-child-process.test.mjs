import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isolatedProbe } from './child-probe.mjs'

function run(script, manual = false) {
  return isolatedProbe('./exec-file.mjs', 'fake-cp', script, manual)
}

test('a scripted answer reaches a static ESM import of execFile', () => {
  const report = run({
    calls: [{ match: { file: 'wsl.exe', argsContains: ['-l'] }, code: 0, stdout: { utf16le: 'Ubuntu\nDebian\n' } }],
  })
  assert.equal(report.armed, true, 'the fake must report it answered a call')
  assert.equal(report.calls, 1)
  assert.equal(report.error, null)
  assert.equal(report.stdoutIsBuffer, true, 'the caller asked for encoding: buffer')
  assert.equal(report.decodedUtf16, 'Ubuntu\nDebian\n')
})

test('the positive control: without --import the fake is not armed', () => {
  const report = run()
  assert.notEqual(report, undefined, 'unpatched probe must still answer')
  assert.equal(report.armed, false, 'the counter cannot be armed when the wrapper never ran')
  assert.equal(report.calls, 0)
})

test('installing is what arms it: a static import alone does nothing', () => {
  const report = run(undefined, true)
  assert.equal(report.beforeImport, false, 'importing the library must not patch anything')
  assert.equal(report.armed, true, 'installFakeChildProcess() must reach a static ESM import')
})

test('an unmatched call is reported as a fixture gap, never spawned for real', () => {
  const report = run({ calls: [{ match: { file: 'something-else.exe' }, code: 0, stdout: '' }] })
  assert.equal(report.armed, true)
  assert.equal(report.error?.code, 'FAKE_UNMATCHED')
  assert.match(report.error.message, /no scripted answer for wsl\.exe/)
})

test('a scripted SIGKILL arrives as a killed error with the options the caller passed', () => {
  const report = run({
    calls: [{ match: { file: 'wsl.exe' }, code: null, signal: 'SIGKILL', killed: true, stderr: 'gone' }],
  })
  assert.equal(report.error?.signal, 'SIGKILL')
  assert.equal(report.error?.code, undefined, 'a killed run carries no exit code')
  assert.equal(report.sawWindowsHide, null, 'the fake must not invent options the caller did not pass')
})
