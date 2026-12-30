import { existsSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolveRelayNode } from '../src/shared/relay-node.ts'
import { checks } from './support/checks.mjs'
import {
  already, boot, declarations, findRow, loadPlugin, sessionTier, tempHome, variantPath, waitFor, write,
} from './support/plugin-host.mjs'
import {
  bash, compose, dataExport, dataPreset, fs, jobs, minimalPreset, persona, pwsh, search,
  skill, source, standardPersona, terminalRows, winDisabled,
} from './support/preset-source.ts'

// The declaration channel has no paths. Its !!js nodes, anchors and recursive
// references must survive the host dialect, even when sibling rows are replaced.
const standardSource = compose(standardPersona, bash, pwsh + winDisabled, fs, search, jobs, skill,
  '# A kept row carrying a !!js expression: the dialect must survive the parse.\n' + dataExport + winDisabled,
  `- id: delegation
  name: cordis:group
  group: true
  config:
    - id: tool-subagent-control
      name: '@deepseek-ai/dsh-tool-subagent-control'
    - id: tool-subagent-fork
      name: '@deepseek-ai/dsh-tool-subagent'
      config: &settings
        provider: fork
    - id: workflow-ptc
      name: '@deepseek-ai/dsh-workflow-ptc'

- id: keep-delegation-example
  name: '@me/dsh-data-export'
  config:
    name: '@deepseek-ai/dsh-tool-subagent'
    text: |-
      name: '@deepseek-ai/dsh-tool-subagent'
    savedSettings: *settings
    loop: &loop { self: *loop }`)
const sources = {
  standard: source('Standard mode', 1, standardSource),
  ptc: source('PTC 模式', 2, compose(persona('text: You are a PTC agent.'), fs)),
  minimal: source('极简模式', 3, minimalPreset(...terminalRows())),
  data: dataPreset,
}
const { home, cleanup } = tempHome('dsh-wsl-declare-')
const { apply } = loadPlugin()
const { check: assert } = checks('preset declaration', { failFast: true })
const { agentPresets, registered, disposed } = declarations(sources, [
  { id: 'broken-source', broken: 'row "present" names a plugin that cannot be resolved' }, already,
])
const path = (...parts) => variantPath(home, ...parts)
write(path('wsl-standard', 'agent.cordis.yml'), '# stale\n')
write(path('wsl', 'agent.cordis.yml'), '# legacy\n')
const { disposers } = boot(apply, { agentPresets })
await waitFor(() => registered.length >= Object.keys(sources).length)
assert(registered.length === Object.keys(sources).length, 'one declaration per healthy source')

const byId = new Map(registered.map(definition => [definition.id, definition]))
assert([...byId.keys()].sort().join(',') === 'wsl-data,wsl-minimal,wsl-ptc,wsl-standard', 'variant ids derive from the source ids')
assert(!byId.has('wsl-already'), 'a source that is already a variant is skipped')
assert(byId.size === registered.length, 'no source is registered twice')

const standard = byId.get('wsl-standard')
const ptc = byId.get('wsl-ptc')
const minimal = byId.get('wsl-minimal')
assert(standard.name === 'WSL · Standard mode（标准模式）', 'shipped modes get bilingual display names')
assert(ptc.name === 'WSL · PTC mode（PTC 模式）',
  'the `ptc` id gets a shipped label, not its bare id (0.1.7 publishes no display name to fall back on)')
assert(minimal.name === 'WSL · Minimal mode（极简模式）', 'the shipped label wins over the published name')
assert(byId.get('wsl-data').name === 'WSL · Data mode', 'a custom preset keeps the display name it published')
assert(standard.order === 1 && ptc.order === 2
  && minimal.order === 3 && byId.get('wsl-data').order === 8,
  'each variant inherits the source roster order')
assert(standard.description === ptc.description,
  'every variant carries the same one-line description — the row title already names the mode')
assert(standard.description.includes('模式选择器'),
  'the description still says where the way out is')
assert(!ptc.description.includes('PTC'),
  'and it does not repeat the mode name the title shows (the eight-copy sentence this replaces)')
assert(!existsSync(path('wsl-standard', 'preset.yml')), 'no preset.yml is written on this channel')

assert(Array.isArray(standard.plugins), 'the declaration carries a plugin row list')
assert(standard.plugins.every(row => typeof row.id === 'string' && typeof row.name === 'string'),
  'every declared row has an id and a module specifier')

const world = findRow(standard.plugins, 'wsl-world')
assert(world !== undefined, 'the declaration injects the WSL world realm')
assert(world.group === true && world.isolate.shell === true && world.isolate.fs === true, 'the world is an isolating group')
// Registry entry imports require file URLs, but the spawned relay needs native
// paths. Compare both tiers to the product resolver (the launcher may be Electron).
const providerIds = ['shell-wsl', 'fs-wsl', 'sandbox-wsl', 'search-wsl', 'jobs-wsl']
for (const id of providerIds) {
  const row = findRow(world.config, id)
  assert(row !== undefined, `${id} is declared inside the world`)
  assert(row.name.startsWith('file://'), `${id} names its provider as a file: URL`)
  assert(existsSync(fileURLToPath(row.name)), `${id} points at a real built file`)
}
assert(standard.plugins.some(row => row.id === 'tool-fs-search') === false, 'the host search suite is replaced by the world\'s own')
assert(world.config.some(row => row.id === 'tool-fs' && row.name === '@deepseek-ai/dsh-tool-fs'),
  'bare package specifiers are left untouched')
const relayNode = await resolveRelayNode()
assert(relayNode.fallback === false,
  `a real node interpreter was found (resolved ${relayNode.path} from ${relayNode.source})`)
function checkBackend(group, door) {
  const { shellPath, shellArgs, backendType } = findRow(group.config, 'terminal-wsl').config
  const title = door ? "the door's interpreter" : 'the interpreter'
  assert(shellPath === relayNode.path.replaceAll('\\', '/'),
    `${title} is the one resolveRelayNode() picks, normalised (got ${shellPath}, resolved ${relayNode.path} from ${relayNode.source})`)
  assert(shellArgs[0].endsWith('/lib/wsl-relay.js'),
    door ? "the door runs this installation's relay" : 'the relay stays a native path')
  if (!door) {
    assert(!shellArgs[0].startsWith('file://'), 'the relay is not rewritten to a file: URL')
    assert(backendType === 'wsl', 'the persistent shell uses the WSL backend')
  }
}
if (sessionTier) {
  const sessionRow = findRow(world.config, 'bash-wsl')
  assert(sessionRow !== undefined, 'the world mounts its own session bash tool')
  assert(sessionRow.name.startsWith('file://'), 'the session tool is declared as a file: URL like our other providers')
  assert(existsSync(fileURLToPath(sessionRow.name)), 'and it points at a real built file')
  const door = findRow(world.config, 'terminal-door')
  assert(door !== undefined && door.group === true, 'the keyboard door is declared in the session tier')
  const doorTool = findRow(door.config, 'terminal-door-tool')
  assert(doorTool !== undefined && doorTool.name.startsWith('file://'), 'the door tool is a file: URL')
  assert(existsSync(fileURLToPath(doorTool.name)), 'and it points at a real built file')
  checkBackend(door, true)
  assert(!world.config.some(row => row.id === 'persistent-shell'), 'no host PTY group is declared in the session tier')
} else {
  const shellGroup = findRow(world.config, 'persistent-shell')
  assert(shellGroup !== undefined, 'the world mounts its own persistent shell')
  checkBackend(shellGroup, false)
}

assert(standard.plugins.some(row => row.id === 'tool-pwsh') === false, 'a world row is replaced rather than re-declared')
const jsRow = findRow(standard.plugins, 'data-export')
assert(jsRow !== undefined, 'a kept row survives the transform')
assert(typeof jsRow.disabled === 'object' && jsRow.disabled.__jsExpr === "process.platform === 'win32'",
  'a !!js disabled expression round-trips as an expression node')
// #132/#144: losing either member would leave delegation unusable.
const delegationRows = standard.plugins.filter(row => row.id === 'delegation')
assert(delegationRows.length === 1, '#144 the gated host keeps the delegation group exactly once')
const delegationMembers = delegationRows[0]?.config?.map(row => row.id) ?? []
assert(delegationMembers.includes('tool-subagent-control'),
  `#132 a kept group keeps its dependent tools (got ${JSON.stringify(delegationMembers)})`)
assert(delegationMembers.includes('tool-subagent-fork'),
  `#144 a gated host keeps the delegation rows, so WSL sessions have subagent (got ${JSON.stringify(delegationMembers)})`)
console.log('ok: #144 the delegation group survives whole on the pinned gated host')
const keptExample = findRow(standard.plugins, 'keep-delegation-example')
assert(keptExample?.config.name === '@deepseek-ai/dsh-tool-subagent', '#132 keeps ordinary config and prompt data')
assert(keptExample?.config.text === "name: '@deepseek-ai/dsh-tool-subagent'", '#132 keeps the literal example')
assert(keptExample?.config.savedSettings.provider === 'fork', '#132 keeps data referenced through the removed group')
assert(keptExample?.config.loop.self === keptExample?.config.loop, '#132 preserves references without expanding them')
assert(world.config.some(row => row.id === 'jobs-wsl'), 'a source with job tools gets the world\'s background-job producer')

const minWorld = findRow(minimal.plugins, 'wsl-world')
assert(minimal.plugins.some(row => row.id === 'persistent-shell') === false, 'the source PTY group is replaced, not duplicated')
assert(minWorld.config.some(row => row.id === (sessionTier ? 'bash-wsl' : 'persistent-shell')), 'the world provides its own shell instead')
assert(minWorld.config.some(row => row.id === 'search-wsl') === false, 'a mode with no search suite gains none')
assert(minimal.plugins.some(row => row.id === 'skill-filesystem') === false, 'minimal declares no skill row to amend')

const declaredPersona = findRow(standard.plugins, 'persona')
assert(declaredPersona.config.suffix.includes('inside a WSL'), 'the persona is amended for a WSL working directory')
const skillRow = findRow(standard.plugins, 'skill-filesystem')
assert(skillRow.config.watch === false, 'the skill watcher is pinned off for the UNC share')

assert(!existsSync(path('wsl-standard')), 'the retired per-variant directory is not rewritten')
assert(!existsSync(path('wsl')), 'the legacy standalone wsl directory is removed')
assert(disposers.length >= 1, 'apply installs effect disposers')
for (const dispose of disposers.splice(0)) dispose()
assert(disposed.sort().join(',') === 'wsl-data,wsl-minimal,wsl-ptc,wsl-standard', 'disposing the plugin retires every declaration')

// An in-flight registration can finish after unload. Retire that one result, then stop:
// no further registrations, no sweep of a later boot's files.
const entered = Promise.withResolvers()
const release = Promise.withResolvers()
const retired = Promise.withResolvers()
const calls = []
const marker = path('wsl-newer')
mkdirSync(marker, { recursive: true })
const pendingRoster = {
  ...agentPresets,
  async register(definition) {
    calls.push(definition.id)
    entered.resolve()
    await release.promise
    return () => retired.resolve()
  },
}
const pending = boot(apply, {
  agentPresets: pendingRoster,
  // The unload race does not depend on Windows service discovery.
  subprocess: { spawnTerminal() { throw new Error('terminal inspection is unsupported on platform') } },
})
await entered.promise
for (const dispose of pending.disposers) dispose()
release.resolve()
await retired.promise
await new Promise(resolve => setImmediate(resolve))
assert(calls.length === 1, 'an unloaded publisher stops after retiring the pending declaration')
assert(existsSync(marker), 'a retired boot cannot sweep a newer directory')

cleanup()
console.log('HOST DECLARE PASSED')
