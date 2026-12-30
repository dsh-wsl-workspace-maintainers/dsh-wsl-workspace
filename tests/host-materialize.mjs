// Boot the shipped directory channel with seven sources. Keep it independent of
// the pathless declaration channel and verify both shell tiers against real files.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { checks } from './support/checks.mjs'
import { listen } from './support/loopback.mjs'
import { boot, findRow, loadPlugin, sessionTier, tempHome, variantPath, waitFor, write } from './support/plugin-host.mjs'
import {
  bash, complete, compose, customBash, dataExport, dataPersona, editor, fixed, folded, fs, group,
  persona, pwsh, row, skill, source, suffix, terminalRows,
} from './support/preset-source.ts'

const { home, cleanup } = tempHome('dsh-wsl-home-')
const { apply } = loadPlugin()
const { check: assert } = checks('preset materialization', { failFast: true })
const yaml = createRequire(import.meta.url)('js-yaml')
const path = (...parts) => variantPath(home, ...parts)
const agent = 'agent.cordis.yml'
const read = (id, file = agent) => readFileSync(path('wsl-' + id, file), 'utf8')
const model = 'You are a coding agent powered by the {{model}} model.'
const standard = compose('# standard\n' + persona(folded('text', model)),
  group('delegation', '', row('tool-subagent-fork', '', 'tool-subagent')), bash, pwsh, fs,
  row('tool-fs-search', 'sampleOverCapGlobResults: false'),
  row('skill-filesystem', 'directories:\n  - .agents/skills'))
const filesystem = id => group(id, 'fs: true', row('fs-local') + '\n' + editor)
const minimal = compose(persona(complete),
  group('persistent-shell', 'terminals: true', terminalRows('timeoutMs: 300000').join('\n')),
  filesystem('filesystem'), skill)
const prefab = compose('# prefab-like source preset (win32-only custom bash + local fs group)\n' + fixed,
  customBash, filesystem('bootstrap-filesystem'))
// #22: v0.1.3-alpha.2 replaced the persona's text with a suffix and folded prefix.
const modern = compose('# v0.1.3-alpha.2+ persona shape\n' + persona('suffix: ' + suffix + '\n' + folded('prefix', model)), bash, fs)
const optOut = compose(persona('suffix: ' + suffix + '\n' + folded('prefix') + '\ncomplete: true'))
// A copied variant carries stale providers and duplicate user ids. Either can
// make the loader reject the entire preset if the old world survives.
const copied = compose('# user preset copied from a generated WSL variant\n' + dataPersona,
  group('wsl-world', 'shell: true\nfs: true', [
    "- id: shell-wsl\n  name: 'C:/stale-install/lib/shell.js'",
    "- id: fs-wsl\n  name: 'C:/stale-install/lib/fs.js'", bash, fs, editor,
  ].join('\n\n')),
  row('tool-str-replace-editor', 'maxOutputChars: 16000'), dataExport, dataExport)
const sources = {
  standard: source('标准模式', 1, standard),
  ptc: source('PTC 模式', 2, standard),
  minimal: source('极简模式', 3, minimal),
  'third-party-local': source('Third Party Local', 8, prefab),
  'standard-new': source('New Shape', 9, modern),
  'standard-new-complete': source('New Shape Complete', 10, optOut),
  'copied-variant': source("'Data mode（数据模式）'", 8, copied),
}
for (const [id, item] of Object.entries(sources)) {
  const dir = join(home, id === 'third-party-local' ? 'src-third-party' : 'src-' + id)
  item.path = join(dir, agent)
  write(join(dir, 'preset.yml'), `name: ${item.name}\norder: ${item.order}\n`)
}
const asset = join('plugin-data', 'trajectory.bin')
const sourceAsset = join(home, 'src-third-party', asset)
write(sourceAsset, 'opaque preset data\n')
write(path('wsl', agent), '# legacy\n')

// #78, #146, #153: capture the installed guards, then call through the host channel.
const guards = []
const NINE_P_ROOT = '\\\\wsl.localhost\\Ubuntu-24.04\\home\\u\\proj'
const start = () => boot(apply, {
  tools: { guard(fn) { guards.push(fn); return () => {} } },
  sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: NINE_P_ROOT }) },
  agentPresets: {
    list: async () => Object.entries(sources).map(([id, item]) => ({ id, path: item.path })),
    read: async id => sources[id].text,
  },
}).registrations
const registrations = start()
assert(registrations.length === 1 && registrations[0].kind === 'exact' && registrations[0].path === '/wsl-workspace/api', 'route registered')
assert(guards.length === 2, `the boot installs the run_code and worktree guards — both refusals must travel with the world the host loads, got ${guards.length}`)
{
  const exec = (name) => ({ name, arguments: {}, agent: { session: {} } })
  const refusal = guards.map(guard => guard(exec('run_code'))).find(value => typeof value === 'string')
  assert(typeof refusal === 'string' && /GetNamedSecurityInfoW/.test(refusal),
    `the mounted guard refuses run_code on a 9P root under workspace-write, got: ${JSON.stringify(refusal)}`)
  for (const name of ['create_worktree', 'enter_worktree']) {
    const worktreeRefusal = guards.map(guard => guard(exec(name))).find(value => typeof value === 'string')
    assert(typeof worktreeRefusal === 'string' && /not a git repository/.test(worktreeRefusal) && /git worktree add/.test(worktreeRefusal),
      `the mounted guard refuses ${name} on a 9P root with the in-distro alternative, got: ${JSON.stringify(worktreeRefusal)}`)
  }
}

const stdVariant = path('wsl-standard')
await waitFor(() => existsSync(join(stdVariant, agent)))
assert(existsSync(join(stdVariant, agent)), 'variant generation settles')
assert(!existsSync(path('wsl')), 'legacy standalone wsl preset removed')
const stdYaml = read('standard')
const stdMeta = read('standard', 'preset.yml')
assert(existsSync(stdVariant), 'wsl-standard variant generated')
assert(existsSync(join(stdVariant, 'preset.yml')), 'wsl-standard metadata generated')
assert(stdMeta.includes("name: 'WSL · Standard mode（标准模式）'"), 'shipped modes get bilingual display names')
assert(stdMeta.includes("description: 'bash 与文件工具在发行版内运行"), 'the materialized variant carries the one-line exit description')
assert(stdMeta.includes('order: 1'), 'variant inherits the source roster order')
const ptcMeta = read('ptc', 'preset.yml')
assert(ptcMeta.includes("name: 'WSL · PTC mode（PTC 模式）'"), 'the ptc id gets its shipped label rather than its bare id')
assert(ptcMeta.includes('order: 2'), 'the ptc variant inherits its source order')
// Regression guard: a `: ` inside an unquoted plain scalar makes the whole
// preset.yml unparsable, silently dropping name/description/order.
const stdParsed = yaml.load(stdMeta)
assert((stdYaml.match(/^- id: delegation$/gm) ?? []).length === 1 && stdYaml.includes('id: tool-subagent-fork'),
  '#144 the pinned host keeps delegation on the directory channel too')
assert(stdParsed !== null && typeof stdParsed === 'object', 'variant metadata parses as YAML')
assert(stdParsed.name === 'WSL · Standard mode（标准模式）', 'variant metadata name survives YAML parsing')
assert(typeof stdParsed.description === 'string' && stdParsed.description.includes('bash 与文件工具在发行版内运行'), 'variant metadata description survives YAML parsing')
assert(!/^- id: tool-pwsh$/m.test(stdYaml), 'variant drops pwsh row')
assert(!/^- id: tool-bash$/m.test(stdYaml), 'variant drops top-level bash row')
assert(!/^- id: tool-fs-search$/m.test(stdYaml), 'the host search-suite row is replaced by the world\'s own')
assert(stdYaml.includes('- id: search-wsl'), 'the world mounts its in-distribution grep/glob twin')
const searchRow = /name: '(.+wsl-search\.js)'/.exec(stdYaml)
assert(searchRow !== null && existsSync(searchRow[1]), 'the search row points at a real lib file')
// #54: one image provider alongside tool-fs, pointing to this installation.
assert((stdYaml.match(/- id: read-image-wsl\n/g) ?? []).length === 1, 'the world mounts exactly one image read row')
const imageRow = /- id: read-image-wsl\n\s+name: '(.+wsl-image-tool\.js)'/.exec(stdYaml)
assert(imageRow !== null && existsSync(imageRow[1]), 'the image read row points at a real lib file')
assert((stdYaml.match(/name: '@deepseek-ai\/dsh-tool-fs-search'/g) ?? []).length === 0, 'no row mounts the Windows ripgrep suite')
assert(stdYaml.includes('- id: wsl-world'), 'variant injects wsl realm')
assert(stdYaml.includes('inside a WSL'), 'variant persona amended')
const shellRow = /name: '(.+shell\.js)'/.exec(stdYaml)
assert(shellRow !== null && existsSync(shellRow[1]), 'variant shell row points at a real lib file')

// A failed chokidar watch on UNC withholds the entire skill catalog.
assert(stdYaml.includes('- id: skill-filesystem'), 'variant keeps the skill-filesystem row')
assert(
  /- id: skill-filesystem\n(?:.*\n)*?\s+config:\n\s+watch: false\n/.test(stdYaml),
  'skill watch is disabled as the first config child of a row that already had config',
)
assert(stdYaml.includes('directories:\n      - .agents/skills'), 'the row\'s pre-existing config survives the merge')
assert(!/watch: true/.test(stdYaml), 'no variant leaves the skill watcher enabled')

assert(existsSync(path('wsl-standard-new')), 'v0.1.3+ persona-shape variant generated')
const newYaml = read('standard-new')
assert(newYaml.includes('inside a WSL'), 'v0.1.3+ persona shape is amended (issue #22 guard)')
assert(
  /suffix: >-\n\s+Your working directory is \{\{cwd\}\}\.\n\s+Your working directory is inside a WSL/.test(newYaml),
  'the note joins the suffix sentence it belongs to',
)
assert(newYaml.indexOf('inside a WSL') < newYaml.indexOf('prefix: >-'), 'the note stays in the suffix block, not the prefix')

// #87: use the real host interpolator and an empty registry. A dependency on
// any prompt variable would fail before the first model request.
const hostPrompt = await import('@deepseek-ai/dsh-system-prompt')
  .catch(() => import('../ci/deps/node_modules/@deepseek-ai/dsh-system-prompt/lib/index.js'))
  .catch(() => null)
assert(
  hostPrompt !== null,
  'the host prompt module resolves — run `node ci/install-pinned.mjs` first, this cell is NOT VERIFIED without it',
)
const { renderPrompt } = hostPrompt
function renderError(text) {
  try {
    renderPrompt({ sections: [{ name: 'deployment:persona-prefix', text }], variables: {} })
    return null
  } catch (error) { return error }
}
const appendedNote = /^[^\n]*inside a WSL[^\n]*/m.exec(newYaml)?.[0]?.trim() ?? ''
assert(appendedNote.length > 0, 'the appended sentence is present in the generated variant to interpolate')
const noteFailure = renderError(appendedNote)
assert(
  noteFailure === null,
  noteFailure === null
    ? 'the appended sentence interpolates with no variable registered at all'
    : `the appended sentence must interpolate with nothing registered, and the host refused it: ${noteFailure.message}`,
)
const controlOutcome = renderError('Your working directory {{cwd}} is inside a WSL (Windows Subsystem for Linux) distribution.')?.message
assert(
  controlOutcome === 'unknown prompt variable "{{cwd}}" in section "deployment:persona-prefix"; registered variables: (none)',
  'the host interpolator refuses an unregistered group exactly as the live failure did',
)

assert(existsSync(path('wsl-standard-new-complete')), 'v0.1.3+ opt-out variant generated')
const newCompleteYaml = read('standard-new-complete')
assert(!newCompleteYaml.includes('inside a WSL'), 'a v0.1.3+ persona with complete: true is left alone')
assert(newCompleteYaml.includes('suffix: Your working directory is {{cwd}}.'), 'its suffix stays a plain inline scalar')
const minYaml = read('minimal')
assert(existsSync(path('wsl-minimal')), 'wsl-minimal variant generated')
assert(!minYaml.includes('fs-local'), 'minimal variant drops fs-local')
assert(!minYaml.includes('search-wsl'), 'minimal mode gains no search tools: its source mounts none')
assert(minYaml.includes('str-replace-editor'), 'minimal variant re-injects the editor over the WSL fs')
const world = findRow(yaml.load(minYaml), 'wsl-world')
if (sessionTier) {
  assert(!minYaml.includes('persistent-shell'), 'the source PTY group is gone, not re-declared')
  assert(!minYaml.includes('dsh-tool-bash-persistent'), 'the host persistent tool is not mounted either')
  assert((minYaml.match(/- id: bash-wsl\n/g) ?? []).length === 1, 'minimal variant mounts exactly one bash-wsl row')
  assert(minYaml.includes('wsl-bash-tool.js'), 'the row points at this installation\'s session tool')
  // The keyboard door needs a PTY stack without the host bash tool (#51).
  assert(minYaml.includes('- id: terminal-door'), 'the session tier also mounts the keyboard door')
  assert(minYaml.includes('wsl-terminal-tool.js'), 'the door points at this installation\'s own tool')
  assert(minYaml.includes('wsl-relay.js'), 'and starts its shell through this installation\'s relay')
  assert(!minYaml.includes("name: '@deepseek-ai/dsh-tool-bash-persistent'"), 'the host tool stays unmounted')
  const sessionRow = findRow(world.config, 'bash-wsl')
  assert(sessionRow !== undefined, 'the parsed world carries the session bash row')
  assert(typeof sessionRow.config.timeoutMs === 'number' && typeof sessionRow.config.bootTimeoutMs === 'number',
    `its config survives YAML as a mapping: ${JSON.stringify(sessionRow.config)}`)
  const door = findRow(world.config, 'terminal-door')
  assert(door !== undefined && door.group === true && door.isolate.terminals === true,
    'the door keeps the terminal registry in its own realm')
  const doorBackend = findRow(door.config, 'terminal-wsl')
  assert(doorBackend.config.backendType === 'wsl' && doorBackend.config.idleSilenceMs === 1200,
    `the door backend is WSL-typed with a bounded quiet window: ${JSON.stringify(doorBackend.config)}`)
  assert(door.config.some(row => row.id === 'terminal-door-tool'), 'and the door tool is a row of its own')
} else {
  // Both bash tools claim the same name. Only the host persistent tool may remain.
  assert(!minYaml.includes('persistent-shell"') && minYaml.includes('- id: persistent-shell'), 'the source PTY group is replaced by the world\'s own')
  assert((minYaml.match(/- id: persistent-bash\n/g) ?? []).length === 1, 'minimal variant mounts exactly one persistent-bash row')
  assert(minYaml.includes("name: '@deepseek-ai/dsh-tool-bash-persistent'"), 'the persistent bash tool is mounted')
  assert(minYaml.includes('- id: terminal-wsl'), 'the host PTY backend is mounted for it')
  assert(minYaml.includes('- id: pty'), 'the terminals service it needs is provided')
  assert(minYaml.includes('terminals: true'), 'the registry keeps its own terminals realm')
  assert(minYaml.includes('backendType: wsl'), 'the persistent shell uses the WSL backend')
  // Parsing catches a mis-indented description escaping the config mapping.
  const shellGroup = findRow(world.config, 'persistent-shell')
  const shellTool = findRow(shellGroup.config, 'persistent-bash')
  assert(shellTool !== undefined, 'the parsed world carries the persistent tool row')
  assert(shellTool.config.backendType === 'wsl', 'its parsed backendType survives YAML')
  assert(typeof shellTool.config.description === 'string' && shellTool.config.description.includes('persists across calls'),
    'the shell description parses as one string and warns about cross-call state')
  assert(shellTool.config.description.includes('Never end a `&&` chain with `&`'), 'the & footgun is spelled out for the model')
  assert(shellTool.config.description.includes('( long-job > log 2>&1 ) &'), 'the safe backgrounding form is given')
  assert(Object.keys(shellTool.config).length === 2, `the tool row carries only backendType and description: ${Object.keys(shellTool.config).join(',')}`)
  assert(minYaml.includes('wsl-relay.js'), 'the backend runs this installation\'s relay')
}
assert(minYaml.includes('wsl-sandbox.js'), 'the world provides its own sandbox capability')
assert(minYaml.includes('sandbox: true'), 'the sandbox capability is world-local')
assert(!minYaml.includes("name: '@deepseek-ai/dsh-tool-bash'"), 'the one-shot bash tool row is replaced, not duplicated')
assert((minYaml.match(/name: 'bash'/g) ?? []).length <= 1, 'no two rows claim the bash tool name')
assert(
  /- id: skill-filesystem\n  name: '[^']+'\n  config:\n    watch: false\n/.test(minYaml),
  'a skill-filesystem row with no config gets one carrying watch: false',
)

const prefabVariant = path('wsl-third-party-local')
const prefabYaml = read('third-party-local')
assert(existsSync(prefabVariant), 'third-party WSL variant generated')
assert(!prefabYaml.includes('custom-bash'), 'third-party variant drops custom-bash (would double-register bash)')
assert(!prefabYaml.includes('bootstrap-filesystem'), 'third-party variant drops bootstrap-filesystem (host-local fs)')
assert(prefabYaml.includes('- id: wsl-world'), 'third-party variant injects wsl realm')
assert(
  sessionTier
    ? (prefabYaml.match(/name: '@deepseek-ai\/dsh-tool-bash(-persistent)?'/g) ?? []).length === 0
      && (prefabYaml.match(/- id: bash-wsl\n/g) ?? []).length === 1
    : (prefabYaml.match(/name: '@deepseek-ai\/dsh-tool-bash(-persistent)?'/g) ?? []).length === 1,
  'third-party variant registers the bash tool exactly once (our session row, or one host tool, never both)',
)
assert(prefabYaml.includes('str-replace-editor'), 'third-party variant re-injects the editor over the WSL fs')
assert(existsSync(join(prefabVariant, asset)), 'third-party opaque asset directory is mirrored')

const copiedYaml = read('copied-variant')
const copiedMeta = read('copied-variant', 'preset.yml')
assert(existsSync(path('wsl-copied-variant')), 'copied-variant WSL variant generated')
assert((copiedYaml.match(/^- id: wsl-world$/gm) ?? []).length === 1, 'a copied variant carries exactly one world group')
assert(!copiedYaml.includes('C:/stale-install'), 'the copied world group is replaced, not duplicated')
const copiedShellRow = /name: '(.+shell\.js)'/.exec(copiedYaml)
assert(copiedShellRow !== null && existsSync(copiedShellRow[1]), "the copied variant mounts this install's shell provider")
const copiedIds = [...copiedYaml.matchAll(/^- id: ([A-Za-z0-9_.-]+)$/gm)].map(match => match[1])
assert(copiedIds.length === new Set(copiedIds).size, 'no duplicate top-level row id survives the transform')
assert((copiedYaml.match(/name: '@deepseek-ai\/dsh-tool-str-replace-editor'/g) ?? []).length === 1, 'the copied variant mounts the editor once')
assert(copiedYaml.includes('- id: data-export'), 'the user row survives')
const copiedParsed = yaml.load(copiedMeta)
assert(copiedParsed.name === 'WSL · Data mode（数据模式）', 'a quoted source display name loses its quotes')

// Regenerate after deleting an opaque asset and orphaning a preset.
write(path('wsl-ghost', agent), '- id: x\n')
rmSync(sourceAsset)
start()
await waitFor(() => !existsSync(path('wsl-ghost')))
assert(!existsSync(path('wsl-ghost')), 'stale variant cleaned up')
assert(existsSync(path('wsl-standard')), 'kept variant survives rerun')
assert(!existsSync(join(prefabVariant, asset)), 'removed source asset does not survive regeneration')

// #52: force a real mirror failure. Wait for this boot's partial result over
// the actual socket, then verify the previous complete bytes and sweep.
const previous = read('third-party-local')
sources['third-party-local'].text = prefab + '\n# incomplete-update-must-not-publish\n'
sources['third-party-local'].path = join(home, 'missing-source', agent)
const server = await listen(start().at(-1))
let outcome
try {
  await waitFor(async () => {
    const response = await server.postHost(undefined, { method: 'variantStatus' })
    if (!response.envelope) throw new Error('Invalid variantStatus response: ' + response.text)
    outcome = response.envelope.value
    return outcome?.state === 'partial'
  })
} finally { server.close() }
const retained = read('third-party-local')
assert(retained === previous && !retained.includes('incomplete-update-must-not-publish'),
  'failed regeneration preserves the previous complete variant')
assert(outcome !== undefined && outcome.state === 'partial',
  `the last boot's outcome is 'partial', not a bare count (got ${JSON.stringify(outcome)})`)
assert(outcome.produced === 6 && outcome.sources === 7,
  `the counts are the ones the log line carries: 6/7 (got ${outcome?.produced}/${outcome?.sources})`)
assert(outcome.failed.length >= 1 && outcome.failed[0].id === 'wsl-third-party-local',
  `the failing variant is NAMED (got ${JSON.stringify(outcome?.failed)})`)
assert(typeof outcome.failed[0].reason === 'string' && outcome.failed[0].reason.length > 0,
  `and it carries the cause the log line carried (got ${JSON.stringify(outcome?.failed?.[0]?.reason)})`)
assert(outcome.failed[0].source === 'third-party-local',
  'and which source preset it came from')
assert(outcome.truncated === 0, 'a single failure is under the cap, so nothing was truncated')
assert(typeof outcome.generation === 'number' && outcome.generation >= 1,
  'the outcome carries the generation counter a stale read is detected by')
assert(typeof outcome.at === 'number' && outcome.at >= 0,
  'and a readable age, so "4 minutes old" is sayable in the dialog')
assert(existsSync(join(prefabVariant, 'agent.cordis.yml')), 'the retained variant is still on disk')
assert(!existsSync(path('wsl-ghost')), 'and the sweep still ran for the others')
cleanup()
console.log('HOST MATERIALIZE PASSED')
