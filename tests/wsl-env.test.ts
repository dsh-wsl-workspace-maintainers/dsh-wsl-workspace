// #51 The Windows host supplies readiness markers. WSL imports only names
// in WSLENV. The live conpty-relay case checks the actual prompt.
import test from 'node:test'
import assert from 'node:assert/strict'
import { READINESS_COPY_KEY, READINESS_KEYS, bridgeReadiness, readinessReassertion, setShellTarget } from '../src/shared/wsl-env.ts'

const injected = { PS1: 'dsh> ', PROMPT_COMMAND: 'printf x' }
const count = (entries: string | undefined, name: string) =>
  entries?.split(':').filter(entry => entry.replace(/\/[plu]$/, '') === name).length

test('a target switch removes stale user bindings and retains unrelated WSLENV flags', () => {
  const env = { WSLENV: 'KEEP/p:DSH_WSL_DISTRO:DSH_WSL_USER/u', dsh_wsl_user: 'old', DSH_WSL_DISTRO: 'Old' }
  setShellTarget(env, 'New', undefined)
  assert.deepEqual(env, { WSLENV: 'KEEP/p', DSH_WSL_DISTRO: 'New' })
})

test('the contract keys are named when the host injected them', () => {
  const merged = bridgeReadiness({ PATH: 'C:\\Windows', ...injected })
  assert.equal(merged.WSLENV, `PS1:PROMPT_COMMAND:${READINESS_COPY_KEY}`, 'both keys and the copy named, in declaration order')
  assert.equal(merged.PATH, 'C:\\Windows', 'the rest of the environment survives')
  assert.equal(merged[READINESS_COPY_KEY], 'printf x',
    'the copy carries the host value verbatim, so a login pass rewriting PROMPT_COMMAND cannot take it away')
})

test('a key the host did not inject is not named', () => {
  const bare = bridgeReadiness({ PATH: 'x' })
  assert.equal(bare.WSLENV, undefined, 'no bridge for an unrelated environment')
  assert.equal(bare[READINESS_COPY_KEY], undefined, 'no copy without a host contract')
  for (const [key, expected] of [
    ['PS1', `PROMPT_COMMAND:${READINESS_COPY_KEY}`],
    ['PROMPT_COMMAND', 'PS1'],
  ] as const) {
    assert.equal(bridgeReadiness({ ...injected, [key]: '' }).WSLENV, expected, `empty ${key}`)
  }
})

test('ambient WSLENV is preserved and never duplicated', () => {
  const merged = bridgeReadiness({ WSLENV: 'FOO/p:BAR', ...injected })
  assert.equal(merged.WSLENV, `FOO/p:BAR:PS1:PROMPT_COMMAND:${READINESS_COPY_KEY}`, 'existing entries keep their flags and order')
  const already = bridgeReadiness({ WSLENV: 'PS1/p', PS1: 'dsh> ' })
  assert.equal(already.WSLENV, 'PS1/p', 'a name already present is not added a second time')
  assert.equal(count(already.WSLENV, 'PS1'), 1,
    'exactly one PS1 entry — a duplicate would make wsl.exe resolve it twice')
  const twice = bridgeReadiness({ WSLENV: `${READINESS_COPY_KEY}`, PROMPT_COMMAND: 'printf x' })
  assert.equal(count(twice.WSLENV, READINESS_COPY_KEY), 1,
    'the copy is named once too, for the same reason')
})

test('prompt values never get the path-translation flag', () => {
  // /p would rewrite prompt punctuation as a path during import.
  const merged = bridgeReadiness({ PS1: 'dsh> ', PROMPT_COMMAND: 'C:\\Users\\x; printf y' })
  assert.ok(merged.WSLENV !== undefined, 'both keys were injected, so WSLENV exists to inspect')
  for (const entry of merged.WSLENV.split(':')) {
    assert.ok(!/\/p$/.test(entry), `${entry} must not carry /p`)
  }
  assert.equal(merged.PROMPT_COMMAND, 'C:\\Users\\x; printf y', 'the value itself is handed over untouched')
})

test('the caller environment object is not mutated', () => {
  const source = { PS1: 'dsh> ' }
  const merged = bridgeReadiness(source)
  merged.WSLENV = 'mutated'
  assert.equal((source as { WSLENV?: string }).WSLENV, undefined, 'the input stays as the caller left it')
})

test('the declared key list is the only place the names appear', () => {
  assert.deepEqual([...READINESS_KEYS], ['PS1', 'PROMPT_COMMAND'],
    'a second list would let the two halves drift apart')
})

test('the re-assertion clears the array attribute before it re-assigns', () => {
  // A login script can leave an array that bash will not export. Unset it first.
  const text = readinessReassertion()
  const unset = text.indexOf('unset PROMPT_COMMAND')
  assert.ok(unset >= 0 && unset < text.indexOf('PROMPT_COMMAND="${'),
    'unset has to come first: ' + text)
  assert.ok(text.includes('export PROMPT_COMMAND'), 'and the scalar value has to be exported for `exec bash -i`')
  assert.ok(text.includes(`\${${READINESS_COPY_KEY}:-}`), 'it reads the copy, not whatever the login pass left behind')
  assert.ok(!text.includes('\n'), 'one line — it is spliced into the command `bash -lc` is handed')
})
