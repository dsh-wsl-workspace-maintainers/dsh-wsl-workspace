/**
 * The preset face: what the four `wsl-*` declarations actually say on the running host, plus the
 * pure transforms that produce them.
 *
 * The live half reads `GET /dsh-backroom/declarations` (the authority the running host serves, not
 * a fixture) and checks the invariants #22/#87/#105/#143/#144 stand for. The pure half drives
 * `transformPresetForWsl`, `hostLacksSubagentGate` and `archiveCandidates` with synthetic inputs, so
 * a mutation in those functions reddens here even when the host is down.
 *
 * Usage: node probes/preset-surface.mjs [--port=3586]
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const PORT = process.argv.find(value => value.startsWith('--port='))?.split('=')[1] ?? '3586'
const BASE = `http://127.0.0.1:${PORT}`
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

const { transformPresetForWsl, hostLacksSubagentGate } = await import('../src/host/variants.ts')
const { archiveCandidates, hostFamilyVersion, readArchiveMember } = await import('../src/host/host-version.ts')

// ---------------------------------------------------------------- pure transforms

/** A source composition carrying a persona scalar in one of the three target fields. */
const sourceWithPersona = field => `- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    ${field}: 'You are a coding agent powered by the {{model}} model.'
- id: tool-bash
  name: '@deepseek-ai/dsh-tool-bash'
`

const transformed = field => transformPresetForWsl(sourceWithPersona(field), '/x/shell.js', '/x/fs.js')
const personaBlock = text => {
  const lines = text.split('\n')
  const start = lines.findIndex(line => line === '- id: persona')
  if (start < 0) return ''
  const end = lines.findIndex((line, index) => index > start && /^- id: /.test(line))
  return lines.slice(start, end < 0 ? undefined : end).join('\n')
}

const fields = { prefix: false, text: false, suffix: false }
for (const field of Object.keys(fields)) {
  const block = personaBlock(transformed(field))
  fields[field] = block.includes('working directory is inside a WSL')
}
const completeSource = `- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    prefix: 'minimal words'
    complete: true
- id: tool-bash
  name: '@deepseek-ai/dsh-tool-bash'
`
const completeBlock = personaBlock(transformPresetForWsl(completeSource, '/x/shell.js', '/x/fs.js'))
say('persona-fields', {
  fields,
  completeSkipped: !completeBlock.includes('working directory is inside a WSL'),
  completePreserved: completeBlock.includes('complete: true'),
})

const appended = transformed('prefix')
say('persona-placeholder', {
  // Only the sentence this plugin adds must be template-free; the host owns `{{model}}` above it.
  appendedSentenceHasTemplateGroup: /\{\{[^}]*\}\}/.test(
    (appended.split('\n').find(line => line.includes('working directory is inside a WSL')) ?? ''),
  ),
  modelPlaceholderPreserved: appended.includes('{{model}}'),
})

const withDelegation = `- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    prefix: 'p'
- id: delegation
  name: cordis:group
  group: true
  config:
    - id: subagent
      name: '@deepseek-ai/dsh-tool-subagent'
    - id: subagent-fork
      name: '@deepseek-ai/dsh-tool-subagent-fork'
- id: tool-bash
  name: '@deepseek-ai/dsh-tool-bash'
`
const kept = transformPresetForWsl(withDelegation, '/x/shell.js', '/x/fs.js', undefined, undefined, undefined, undefined, { dropSubagentDelegation: false })
const dropped = transformPresetForWsl(withDelegation, '/x/shell.js', '/x/fs.js', undefined, undefined, undefined, undefined, { dropSubagentDelegation: true })
say('delegation-window', {
  kept: kept.includes('@deepseek-ai/dsh-tool-subagent'),
  dropped: dropped.includes('@deepseek-ai/dsh-tool-subagent'),
  gate: {
    '0.2.1-rc.5': hostLacksSubagentGate('0.2.1-rc.5'),
    '0.2.2-alpha.1': hostLacksSubagentGate('0.2.2-alpha.1'),
    '0.2.2-alpha.2': hostLacksSubagentGate('0.2.2-alpha.2'),
    '0.2.2-rc.5': hostLacksSubagentGate('0.2.2-rc.5'),
    unreadable: hostLacksSubagentGate(undefined),
    malformed: hostLacksSubagentGate('not-a-release'),
  },
})

// A Desktop backend that runs as plain node: `execPath` is a runtime node, and only argv carries
// the install. This is the shape that read "unidentified host" on 2026-12-10.
const installResources = 'C:\\Apps\\DeepSeek Harness\\resources'
const backendArgv = [
  'C:\\Apps\\DeepSeek Harness\\DeepSeek Harness.exe',
  `${installResources}\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\index.js`,
]
const candidates = archiveCandidates({ execPath: 'C:\\node\\bin\\node.exe', argv: backendArgv, platform: 'win32' })
say('archive-candidates', {
  fromArgv: candidates.includes(join(installResources, 'app.asar')),
  count: candidates.length,
  unique: new Set(candidates.map(path => path.toLowerCase())).size === candidates.length,
})

// The real install, when this machine has one: read the family manifest straight out of the archive.
const realResources = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness', 'resources')
const realArchive = join(realResources, 'app.asar')
if (existsSync(realArchive)) {
  const text = readArchiveMember(realArchive, 'dsh/node_modules/@deepseek-ai/dsh-tools/package.json')
  const version = text === undefined ? undefined : (JSON.parse(text).version ?? undefined)
  const realArgv = [join(realResources, '..', 'DeepSeek Harness.exe'), join(realArchive, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js')]
  const fromArgv = hostFamilyVersion({ execPath: 'C:\\node\\bin\\node.exe', argv: realArgv, platform: 'win32' })
  say('host-identify', {
    identified: version !== undefined,
    version: version ?? null,
    fromArgv: fromArgv !== undefined && fromArgv === version,
  })
} else {
  say('host-identify', { none: `no packaged Desktop at ${realArchive}` })
}

// #47: the range, not "some js-yaml", is the install-time contract.
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
say('package-deps', {
  jsYaml: manifest.dependencies?.['js-yaml'] ?? null,
  pinnedTo4: /^\^4\./.test(manifest.dependencies?.['js-yaml'] ?? ''),
})

// #5: the producer row follows the source's own job tools, not a guess from the world group.
const jobsSource = `- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    prefix: 'p'
- id: tool-jobs
  name: '@deepseek-ai/dsh-tool-jobs'
`
const noJobsSource = `- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    prefix: 'p'
`
const persistent = { relayPath: '/x/relay.js', nodePath: '/x/node', sandboxPath: '/x/sandbox.js', bashPath: '/x/bash.js', terminalTool: '/x/terminal.js', mode: 'session' }
const jobsKept = transformPresetForWsl(jobsSource, '/x/shell.js', '/x/fs.js', persistent, undefined, '/x/jobs.js')
const jobsDropped = transformPresetForWsl(noJobsSource, '/x/shell.js', '/x/fs.js', persistent, undefined, '/x/jobs.js')
say('jobs-producer', {
  withJobs: jobsKept.includes('/x/jobs.js'),
  withoutJobs: jobsDropped.includes('/x/jobs.js'),
})

// #95: the committed bundle must carry the source's decision constants, not yesterday's. This is
// not a rebuild (CI owns that); it is the one-line check that a hand-edited `lib/` or a stale
// build cannot ship a different persona/gate/catalog budget than the source it claims to be.
const sourceText = file => readFileSync(new URL(`../src/host/${file}`, import.meta.url), 'utf8')
const libText = readFileSync(join(import.meta.dirname, '..', 'lib', 'index.js'), 'utf8')
const personaAppend = /const PERSONA_APPEND = '([^']*)'/.exec(sourceText('variants.ts'))?.[1] ?? ''
const gateRelease = /export const SUBAGENT_GATE_RELEASE = '([^']*)'/.exec(sourceText('variants.ts'))?.[1] ?? ''
const visitedCap = /const MAX_VISITED_DIRECTORIES = (\d+)/.exec(sourceText('wsl-skills.ts'))?.[1] ?? ''
const truncationWarn = /console\.warn\(`(dsh-wsl-workspace: WSL skill catalog truncated[^`$]*)/.exec(sourceText('wsl-skills.ts'))?.[1] ?? ''
const syncPairs = {
  'persona-append': personaAppend !== '' && libText.includes(personaAppend),
  'gate-release': gateRelease !== '' && libText.includes(gateRelease),
  'visited-cap': visitedCap !== '' && libText.includes(`MAX_VISITED_DIRECTORIES = ${visitedCap}`),
  'truncation-warn': truncationWarn !== '' && libText.includes(truncationWarn),
  'archive-fs': libText.includes('archiveFs'),
}
say('lib-source-sync', { pairs: syncPairs, ok: Object.values(syncPairs).every(Boolean) })

// #89: the mounted files may only import what the host closure or this package declares.
const allowedBare = new Set([
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-fs',
  '@deepseek-ai/dsh-fs-local',
  '@deepseek-ai/dsh-sandbox',
  '@deepseek-ai/dsh-shell',
  '@deepseek-ai/dsh-timeout',
  '@deepseek-ai/dsh-tool-fs-search',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/schemastery',
  'react',
  'react-dom/client',
  'react/jsx-runtime',
])
const unknown = new Set()
const libFiles = readdirSync(join(import.meta.dirname, '..', 'lib')).filter(file => file.endsWith('.js'))
/** Strip comments so a sentence like `from "the registry said nothing"` is not read as an import. */
const codeOnly = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
for (const file of libFiles) {
  const text = codeOnly(readFileSync(join(import.meta.dirname, '..', 'lib', file), 'utf8'))
  for (const match of text.matchAll(/(?:from\s*|require\()\s*["']([^"']+)["']/g)) {
    const specifier = match[1]
    if (specifier.startsWith('.') || specifier.startsWith('node:')) continue
    if (!allowedBare.has(specifier)) unknown.add(specifier)
  }
}
say('bare-imports', { files: libFiles.length, unknown: [...unknown].sort() })

// ---------------------------------------------------------------- the running host

async function json(path) {
  const response = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(20_000) })
  const text = await response.text()
  try {
    return { status: response.status, body: JSON.parse(text) }
  } catch {
    return { status: response.status, body: text.slice(0, 200) }
  }
}

let declarations
try {
  declarations = await json('/dsh-backroom/declarations')
} catch (error) {
  say('host', { skipped: true, reason: `no host at ${BASE}: ${String(error.message).slice(0, 60)}` })
  process.exit(0)
}
if (declarations.status !== 200) {
  say('host', { skipped: true, reason: `declarations answered ${declarations.status}` })
  process.exit(0)
}

const rows = Array.isArray(declarations.body?.declarations) ? declarations.body.declarations : []
const byId = new Map(rows.map(row => [row.id, row]))
const wslIds = ['wsl-standard', 'wsl-ptc', 'wsl-minimal', 'wsl-cordis']
say('declarations', {
  ok: rows.length >= 8,
  count: rows.length,
  wslPresent: wslIds.filter(id => byId.has(id)).length,
})

for (const id of wslIds) {
  const row = byId.get(id)
  if (row === undefined) {
    say('wsl-variant', { variant: id, present: false })
    continue
  }
  const content = String(row.content ?? '')
  const entries = Array.isArray(row.rows) ? row.rows.map(entry => entry.entryId) : []
  const duplicates = entries.length - new Set(entries).size
  const persona = personaBlock(content)
  const delegation = Array.isArray(row.rows)
    ? row.rows.filter(entry => String(entry.moduleName ?? '').includes('dsh-tool-subagent')).length
    : -1
  say('wsl-variant', {
    variant: id,
    present: true,
    rows: entries.length,
    duplicateEntries: duplicates,
    personaRow: persona !== '',
    personaSentence: (persona.match(/working directory is inside a WSL/g) ?? []).length,
    personaComplete: /^\s*complete:\s*true\s*$/m.test(persona),
    cwdPlaceholder: /\{\{cwd\}\}/.test(content),
    modelPlaceholder: /\{\{model\}\}/.test(persona),
    delegationRows: delegation,
    imageRows: entries.filter(entry => entry === 'read-image-wsl').length,
  })
}

// `standard` is the source the generator copies the delegation row from.
const standard = byId.get('standard')
const sourceDelegation = Array.isArray(standard?.rows)
  ? standard.rows.filter(entry => String(entry.moduleName ?? '').includes('dsh-tool-subagent')).length
  : -1
const delegationOf = id => {
  const row = byId.get(id)
  return Array.isArray(row?.rows)
    ? row.rows.filter(entry => String(entry.moduleName ?? '').includes('dsh-tool-subagent')).length
    : -1
}
const liveDelegation = Object.fromEntries(wslIds.map(id => [id, delegationOf(id)]))
// Each variant copies its OWN source: `minimal` has no delegation rows, the other three have the
// subagent/fork/control trio. "All four equal" is only correct while every variant drops them.
const expectedDelegation = Object.fromEntries(wslIds.map(id => [id, delegationOf(id.slice('wsl-'.length))]))
const matchesSource = Object.fromEntries(wslIds.map(id => [id, liveDelegation[id] === expectedDelegation[id]]))
say('delegation-live', {
  sourceRows: sourceDelegation,
  variantRows: liveDelegation,
  expectedRows: expectedDelegation,
  matchesSource,
  allMatch: Object.values(matchesSource).every(Boolean),
})