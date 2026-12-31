// Ubuntu normally bypasses the Windows PTY inspection. Load the shipped plugin
// before overriding platform, leaving the runner's native path semantics intact.
import { checks } from './support/checks.mjs'
import { boot, declarations, findRow, loadPlugin, tempHome, waitFor } from './support/plugin-host.mjs'
import { bash, compose, folded, fs, jobs, persona, search, skill, source, suffix } from './support/preset-source.ts'

const { apply, isTerminalInspectionUnsupported } = loadPlugin(false)
Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
const { check: assert, finish } = checks('PERSISTENT SHELL FALLBACK')
const INSPECTION_MESSAGE = 'subprocess-local: terminal inspection is unsupported on platform win32'
const text = compose('# standard-like\n' + persona(folded('suffix', suffix)), bash, fs, search, jobs, skill)

// Inspect all nested rows, including the backend config. Only the subprocess
// service differs between the three fresh boots.
function* objects(value) {
  if (!value || typeof value !== 'object') return
  yield value
  for (const [key, child] of Object.entries(value)) if (key !== 'backendType') yield* objects(child)
}

async function runOnce(subprocess) {
  const { cleanup } = tempHome('dsh-wsl-fallback-')
  const { registered, agentPresets } = declarations({ standard: source('Standard mode', 1, text) })
  const started = Date.now()
  const { disposers } = boot(apply, { agentPresets, subprocess })
  try {
    await waitFor(() => registered.length > 0, 25)
    const elapsed = Date.now() - started
    const world = registered.length === 1 && findRow(registered[0].plugins, 'wsl-world')
    const rows = [...objects(world?.config)]
    return {
      published: !!world, elapsed,
      ids: new Set(rows.map(row => row.id).filter(id => typeof id === 'string')),
      backendTypes: rows.filter(row => Object.hasOwn(row, 'backendType')).map(row => row.backendType),
    }
  } finally {
    for (const dispose of disposers) dispose()
    cleanup()
  }
}

const rejected = await runOnce({ async spawnTerminal() { throw new Error(INSPECTION_MESSAGE) } })
const resolved = await runOnce({ async spawnTerminal() { return { terminate: async () => {} } } })
const absent = await runOnce(undefined)
assert(rejected.published && resolved.published && absent.published, 'each probe outcome publishes one WSL world variant (fixture sanity)')

const PTY_SHELL_ROW = 'persistent-bash'
assert(!rejected.ids.has(PTY_SHELL_ROW), '(1) fallback world has no persistent-bash row')
assert(!rejected.ids.has('terminal-wsl'), '(1) fallback world has no terminal-wsl row')
assert(!rejected.backendTypes.includes('wsl'), '(1) fallback world declares no backendType: wsl')
assert(!rejected.ids.has('sandbox-wsl'), '(1) fallback world has no sandbox-wsl row')
assert(!rejected.ids.has('jobs-wsl'), '(1) fallback world has no jobs-wsl row (no producer without a persistent shell)')

assert(rejected.ids.has('tool-bash'), '(2) fallback keeps the one-shot tool-bash row')
assert(rejected.ids.has('shell-wsl'), '(2) fallback still mounts the WSL shell provider')
assert(rejected.ids.has('fs-wsl'), '(2) fallback still mounts the WSL fs provider')
assert(rejected.ids.has('search-wsl'), '(2) fallback still mounts the in-distribution search twin')

assert(resolved.ids.has(PTY_SHELL_ROW), '(3) positive control: resolving spawnTerminal mounts persistent-bash')
assert(resolved.ids.has('terminal-wsl'), '(3) positive control: resolving spawnTerminal mounts terminal-wsl')
assert(resolved.backendTypes.includes('wsl'), '(3) positive control: resolving spawnTerminal declares backendType: wsl')
assert(!resolved.ids.has('tool-bash'), '(3) positive control: the persistent bash takes the one-shot row\'s place (same `bash` name)')

assert(absent.ids.has(PTY_SHELL_ROW), '(4) absent subprocess service still mounts the persistent shell')
assert(
  absent.elapsed > 1_000 && absent.elapsed < 3_000,
  `(4) the absent-service wait is bounded to the ~2s poll, not shorter and not blocking (${absent.elapsed}ms)`,
)

// The phrase matters. A different platform word still matches.
for (const [message, expected, label] of [
  [INSPECTION_MESSAGE, true, 'the inspection Error is recognised'],
  ['spawn ENOENT', false, 'an ordinary spawn failure is NOT the inspection error'],
  ['EPERM: operation not permitted', false, 'an unrelated Error message is NOT the inspection error'],
  [undefined, false, 'a non-Error value is false: messageOf() stringifies it ("undefined") and the pattern is absent'],
  ['terminal inspection is unsupported on platform linux', true,
    'a non-win32 platform word still matches: the regex checks the phrase, not the OS token (spec said "false"; the code says "true")'],
]) {
  const error = message === undefined ? undefined : new Error(message)
  assert(isTerminalInspectionUnsupported(error) === expected, '(5) ' + label)
}

// Derive timing from the measurement, so a different polling policy is observable.
const signature = ({ ids, elapsed }) =>
  `${ids.has(PTY_SHELL_ROW) ? 'persistent' : 'one-shot'}/${elapsed < 1_000 ? 'fast' : 'slow'}`
const [rejectKey, resolveKey, absentKey] = [rejected, resolved, absent].map(signature)
assert(
  new Set([rejectKey, resolveKey, absentKey]).size === 3,
  `(6) the three branches yield three distinct (shell, timing) answers: ${rejectKey} | ${resolveKey} | ${absentKey}`,
)
assert(
  rejected.ids.has(PTY_SHELL_ROW) !== resolved.ids.has(PTY_SHELL_ROW)
  && rejected.elapsed < 1_000 && resolved.elapsed < 1_000,
  `(6) reject vs resolve differ in content while both settle fast (${rejected.elapsed}ms vs ${resolved.elapsed}ms)`,
)
assert(
  resolved.ids.has(PTY_SHELL_ROW) === absent.ids.has(PTY_SHELL_ROW)
  && resolved.elapsed < absent.elapsed,
  `(6) resolve vs absent share a world but differ in wait (${resolved.elapsed}ms vs ${absent.elapsed}ms)`,
)

finish()
