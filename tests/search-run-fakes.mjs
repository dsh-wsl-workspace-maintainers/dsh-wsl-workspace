// Run each transport scenario through the shipped registration in its own
// process. Every invocation has to prove the fake answered all spawns.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checks } from './support/checks.mjs'
import { childProbe } from './support/child-probe.mjs'

const { check: assert, finish } = checks('SEARCH RUN FAKES')
const RAW_MAX = 100, TIMEOUT_MS = 12345
const CHECKOUT = '/project/.agents/worktrees/review'
const ROOT_HEADER = CHECKOUT + '\0'
const config = { distro: 'Ubuntu', timeoutMs: TIMEOUT_MS, rawOutputMaxBytes: RAW_MAX, wslPath: 'wsl.exe' }
const nulFree = text => text.replace(/\u0000/g, '')
const nulCount = text => text.length - nulFree(text).length
const work = mkdtempSync(join(tmpdir(), 'dsh-search-run-fakes-'))
const scenarios = []
function runScenario(label, entry, options = {}) {
  const script = { calls: [{ match: { file: 'wsl.exe' }, ...entry }], default: 'error' }
  const report = childProbe('./search-execute.mjs', work, label, script, { config, cwd: CHECKOUT, ...options })
  scenarios.push([label, report])
  return report
}

try {
  const empty = { code: 0, stdout: '', stderr: '' }
  const hit = ROOT_HEADER + './src/file.ts\0' + '7:TODO\n'
  const plain = runScenario('contract', { ...empty, stdout: hit })
  const call = plain.calls[0]
  assert(plain.calls?.length === 1, `exactly one spawn per search (got ${plain.calls?.length})`)
  assert(call?.file === 'wsl.exe', `the spawn targets config.wslPath (got ${call?.file})`)
  assert(Array.isArray(call?.args) && call.args[0] === '-d' && call.args[1] === 'Ubuntu',
    `the argv selects the resolved distribution (got ${JSON.stringify(call?.args?.slice(0, 2))})`)
  assert(call?.sync !== true, 'the executor uses the async execFile, never execFileSync')
  assert(call?.options?.encoding === 'buffer',
    'the stream must be captured as bytes so a UTF-16LE answer can be decoded')
  assert(call?.hasSignal === false && !(call?.optionKeys ?? []).includes('signal'),
    `no signal key is spread in when the caller passed none (keys ${JSON.stringify(call?.optionKeys)})`)
  for (const [option, expected] of Object.entries({
    maxBuffer: RAW_MAX + 1_048_576, timeout: TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true,
  })) {
    assert(call?.options?.[option] === expected,
      `execFile ${option} must be ${expected} (got ${call?.options?.[option]})`)
  }
  const withSignal = runScenario('contract-signal', { ...empty, stdout: hit }, { signal: true })
  assert(withSignal.calls[0]?.hasSignal === true, 'the signal key IS spread in when the caller passed one')
  assert(withSignal.calls[0]?.signalIdentity === true,
    'the forwarded signal is the very AbortSignal the tool execution carried, not a copy')

  // Timeout, caller cancellation and an unstartable process have distinct
  // callback shapes. Only the first two become SEARCH_ABORTED.
  const killed = runScenario('killed', { code: null, signal: 'SIGKILL', killed: true, stderr: '' })
  assert(killed.outcome?.kind === 'thrown', 'a killed run throws rather than returning a result')
  assert(killed.outcome?.code === 'SEARCH_ABORTED',
    `a killed run surfaces SEARCH_ABORTED (got ${JSON.stringify(killed.outcome?.code)})`)
  assert(/cancelled or timed out before it finished/.test(String(killed.outcome?.message)),
    `its message matches /cancelled or timed out before it finished/ ("${String(killed.outcome?.message)}")`)
  assert(killed.outcome?.name === 'SearchError', 'the killed answer is a SearchError, host-suite vocabulary')
  assert(killed.calls?.[0]?.matched === true,
    'the killed scenario really did go through the faked spawn')
  const aborted = runScenario('preabort', {
    error: true, message: 'The operation was aborted', abortIfSignalled: true,
  }, { preAbort: true })
  assert(aborted.signalAborted === true, 'the scenario premise holds: exec.signal was already aborted')
  assert(aborted.calls?.[0]?.hasSignal === true && aborted.calls?.[0]?.matched === true,
    'the aborted run still reached the faked spawn with the signal forwarded')
  assert(aborted.outcome?.kind === 'thrown', 'an aborted run throws rather than returning a result')
  assert(aborted.outcome?.code === 'SEARCH_ABORTED',
    `an already-aborted signal surfaces SEARCH_ABORTED (got ${JSON.stringify(aborted.outcome?.code)})`)
  assert(/cancelled or timed out before it finished/.test(String(aborted.outcome?.message)),
    'the aborted answer uses the same message as the killed answer')
  assert(aborted.outcome?.code !== 'ENOENT' && aborted.outcome?.name === 'SearchError',
    `the abort is NOT reported as a spawn failure (name ${aborted.outcome?.name}, code ${aborted.outcome?.code})`)
  const missing = runScenario('enoent', { code: 'ENOENT' })
  assert(missing.outcome?.kind === 'thrown', 'a process that never started throws')
  assert(missing.outcome?.code === 'ENOENT',
    `the rejection carries ENOENT itself (got ${JSON.stringify(missing.outcome?.code)})`)
  assert(missing.outcome?.name !== 'SearchError' && missing.outcome?.isSearchError === false,
    `it is NOT wrapped as a SearchError (name ${missing.outcome?.name})`)
  assert(missing.calls?.[0]?.matched === true && missing.calls?.[0]?.sync !== true,
    'the ENOENT came from the faked spawn, not from a real one')

  // Only grep treats exit 1 as an empty result. A failed listing must be reported.
  const noMatch = runScenario('exit1', { ...empty, code: 1 })
  assert(noMatch.outcome?.kind === 'result',
    `grep exiting 1 returns a result, it does not throw (outcome kind ${JSON.stringify(noMatch.outcome?.kind)})`)
  assert(Array.isArray(noMatch.outcome?.value?.matches) && noMatch.outcome.value.matches.length === 0,
    'the exiting-1 result is the honest empty match list')
  const noHits = runScenario('exit1-framed', { ...empty, code: 1, stdout: ROOT_HEADER })
  assert(noHits.outcome?.value?.matches?.length === 0, 'the wrapper header alone on exit 1 also means no matches')
  for (const [label, code, stdout] of [
    ['missing-root', 0, 'not framed'],
    ['empty-root', 0, '\0' + hit],
    ['relative-root', 0, 'src\0' + hit],
    ['invalid-exit1', 1, 'not framed'],
  ]) {
    const result = runScenario(label, { ...empty, code, stdout })
    assert(result.outcome?.code === 'SEARCH_FAILED', `${label}: malformed grep output must fail`)
  }
  const globOne = runScenario('glob-exit1', { ...empty, code: 1 }, { tool: 'glob' })
  assert(globOne.outcome?.code === 'SEARCH_FAILED',
    `glob exiting 1 is still a failure, not a silent empty listing (got ${JSON.stringify(globOne.outcome?.code)})`)

  // More than 300 significant characters on line one and later lines test
  // both truncations. Compare against the original characters after decoding.
  const firstLine = `grep: ${'A'.repeat(420)}`
  const secondLine = 'SECONDLINE-MUST-NEVER-REACH-THE-ANSWER'
  const thirdLine = 'B'.repeat(430)
  const noisyStderr = `${firstLine}\n${secondLine}\n${thirdLine}`
  assert(Buffer.byteLength(noisyStderr) > 850 && Buffer.byteLength(noisyStderr) <= 1000,
    `the stderr fixture is a real multi-line ~900-byte blob (${Buffer.byteLength(noisyStderr)} bytes, 3 lines)`)
  const expectedDetail = firstLine.slice(0, 300)

  for (const [code, prefix] of [
    [3, 'grep needs a GNU grep inside the distribution'],
    [127, 'grep could not start its search command inside the distribution'],
  ]) {
    const failed = runScenario('exit' + code, { code, stdout: '', stderr: noisyStderr })?.outcome
    const expected = code === 3 ? prefix + ' (' + expectedDetail + ')' : prefix + ': ' + expectedDetail
    assert(failed?.kind === 'thrown' && failed.code === 'SEARCH_FAILED', 'exit ' + code + ' fails')
    assert(failed?.message === expected, 'exit ' + code + ' retains exactly 300 characters from line one')
  }

  const wideFirstLine = `grep: ${'A'.repeat(639)}`
  const wideStderr = `${wideFirstLine}\n${secondLine}\n${thirdLine}`
  const wideBytes = Buffer.from(wideStderr, 'utf16le')
  assert(wideBytes.length === wideStderr.length * 2 && wideBytes[1] === 0 && wideBytes.includes(0),
    `the utf16le fixture is real UTF-16LE (${wideBytes.length} B for ${wideStderr.length} chars, `
      + `byte 1 = ${wideBytes[1]})`)
  const exit3Utf16 = runScenario('exit3-utf16', { code: 3, stdout: '', stderr: { utf16le: wideStderr } })
  const message = String(exit3Utf16.outcome?.message)
  const prefix = 'grep needs a GNU grep inside the distribution'
  const detail = message.startsWith(`${prefix} (`) && message.endsWith(')')
    ? message.slice(prefix.length + 2, -1)
    : message
  assert(exit3Utf16.outcome?.code === 'SEARCH_FAILED',
    `utf16le exit 3 still surfaces SEARCH_FAILED (got ${JSON.stringify(exit3Utf16.outcome?.code)})`)
  assert(!nulFree(message).includes(secondLine) && !nulFree(message).includes('B'.repeat(40)),
    `utf16le: no later stderr line leaks into the detail (${nulFree(detail).length} significant chars kept)`)
  assert(nulCount(detail) === 0,
    `utf16le: the detail carries no NUL (found ${nulCount(detail)} in ${detail.length} chars, `
      + `so the reader sees ${nulFree(detail).length} of the 300 they are owed)`)
  assert(nulFree(detail) === wideFirstLine.slice(0, 300),
    `utf16le: the detail is the first stderr line cut AT 300 significant characters `
      + `(kept ${nulFree(detail).length})`)

  // Identical text with different encodings distinguishes classification from decoding.
  const invalidStderr = 'grep: Unmatched [, [^, [:, [., or [='
  for (const [encoding, stderr] of [['utf8', invalidStderr], ['utf16', { utf16le: invalidStderr }]]) {
    const outcome = runScenario('exit2-' + encoding, { code: 2, stdout: '', stderr })?.outcome
    assert(outcome?.code === 'SEARCH_INVALID_PATTERN', encoding + ' invalid pattern classification')
  }

  const missingDistro = '找不到指定的发行版。'
  for (const stream of ['stdout', 'stderr']) {
    const reason = runScenario('exit127-' + stream + '-reason', {
      code: 127, stdout: 'fallback', [stream]: { utf16le: missingDistro + '\r\n' },
    })
    assert(reason?.outcome?.code === 'SEARCH_FAILED' && reason.outcome.message.endsWith(missingDistro),
      'localized error survives on ' + stream)
  }
  const bytes = '/work/real\0/work/real/src/a.ts\0' + '2:needle 中文\n/work/real/other/b.js\0' + '3:needle\n'
  for (const [i, include, count] of [[1, 'src/*.ts', 1], [2, 'real/src/*.ts', 0], [3, '{other/*.js,*.ts}', 2]]) {
    const reply = runScenario('include-' + i, { code: 0, stdout: bytes }, {
      cwd: '/work', input: { path: 'link', include },
    })
    const matches = reply?.outcome?.value?.matches
    assert(matches?.length === count && (!count || (matches[0].path === 'real/src/a.ts' && matches[0].line === 'needle 中文')),
      'physical search root and all include branches: ' + include)
  }

  // The root and both NUL separators count against the wire budget.
  const padding = 'x'.repeat(RAW_MAX - Buffer.byteLength(hit))
  const exact = hit.replace('TODO', 'TODO' + padding)
  const over = exact.replace('TODO', 'TODOx')
  assert(Buffer.byteLength(exact) === RAW_MAX && Buffer.byteLength(over) === RAW_MAX + 1,
    'the two valid grep records straddle the byte limit exactly')
  const overflow = runScenario('overflow', { ...empty, stdout: over }).outcome
  assert(overflow?.kind === 'thrown' && overflow.code === 'SEARCH_RAW_OUTPUT_OVERFLOW',
    `one byte past the raw-output budget is SEARCH_RAW_OUTPUT_OVERFLOW (got ${overflow?.code})`)
  assert(String(overflow?.message).includes(String(RAW_MAX)), `the overflow message names the budget (${overflow?.message})`)
  const atBudget = runScenario('at-budget', { ...empty, stdout: exact }).outcome
  assert(atBudget?.kind === 'result', `exact budget is accepted (got ${atBudget?.code ?? 'result'})`)
  const matches = atBudget?.value?.matches
  assert(matches?.length === 1 && matches[0].path === 'src/file.ts'
    && matches[0].lineNumber === 7 && matches[0].line === 'TODO' + padding,
    'the at-budget match is complete and relative to the active worktree')

  for (const [label, report] of scenarios) {
    assert(report.armedAfter === true, `${label}: fakeArmed() was true once the probe ran (positive control)`)
    assert(report.armedBefore === false, `${label}: the probe armed nothing before the search ran`)
    assert((report.calls ?? []).length > 0, `${label}: the search really did spawn (through the fake)`)
    assert((report.calls ?? []).every((call) => call.matched === true),
      `${label}: every recorded call matched the script, so no real process was ever spawned`)
    assert((report.calls ?? []).every((call) => call.file === 'wsl.exe'),
      `${label}: the only spawn recorded is the scripted wsl.exe`)
  }
  // This also verifies that callback registration remained visible with --import alone.
  assert((plain.calls ?? []).length === 1 && plain.calls[0].matched === true && plain.armedAfter === true,
    'the fake is visible to the search executor through --import alone (no live distribution needed)')
} finally {
  rmSync(work, { recursive: true, force: true })
}
finish()
process.exit(process.exitCode)
