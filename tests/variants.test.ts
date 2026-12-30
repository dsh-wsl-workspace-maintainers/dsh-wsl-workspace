import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  compareReleases, hostLacksSubagentGate, isWslVariantId, transformPresetForWsl,
  variantIdFor, withoutSubagentDelegation,
} from '../src/host/variants.ts'

const SHELL = 'D:/plugin/lib/shell.js', FS = 'D:/plugin/lib/fs.js'
const SEARCH = 'D:/plugin/lib/wsl-search.js', JOBS = 'D:/plugin/lib/wsl-jobs.js'
const IMAGE = 'D:/plugin/lib/wsl-image-tool.js'
const paths = {
  relayPath: 'D:/plugin/lib/wsl-relay.js', nodePath: 'C:/Program Files/nodejs/node.exe',
  sandboxPath: 'D:/plugin/lib/wsl-sandbox.js', bashPath: 'D:/plugin/lib/wsl-bash-tool.js',
  terminalTool: 'D:/plugin/lib/wsl-terminal-tool.js',
} as const
const pty = { ...paths, mode: 'pty' } as const
const session = { ...paths, terminalService: 'D:/plugin/lib/wsl-terminal-service.js', mode: 'session' } as const
const transform = (source: string, ...args: [
  persistent?: typeof pty | typeof session, search?: string, jobs?: string, image?: string,
  options?: { dropSubagentDelegation?: boolean; subprocessPath?: string },
]) => {
  if (args[0]) args[0] = { ...args[0] }
  return transformPresetForWsl(source, SHELL, FS, ...args)
}
const dropDelegation = (source: string) =>
  transform(source, undefined, undefined, undefined, undefined, { dropSubagentDelegation: true })

// Keep YAML as text. Whitespace, key order and !!js tags are part of the input.
const compose = (...rows: string[]) => rows.join('\n\n') + '\n'
const indent = (text: string) => text.replace(/^./gm, '    $&')
function row(id: string, config = '', pkg = id) {
  return `- id: ${id}\n  name: '@deepseek-ai/dsh-${pkg}'` + (config ? '\n  config:\n' + indent(config) : '')
}
const group = (id: string, isolate: string, rows: string) =>
  `- id: ${id}\n  name: cordis:group\n  group: true\n  isolate:\n${indent(isolate)}\n  config:\n${indent(rows)}`
const persona = (text: string) => row('persona', text)
const sentence = 'You are a coding agent.'
const suffix = 'Your working directory is {{cwd}}.'
const folded = (key: string, value = sentence) => `${key}: >-\n  ${value}`
const plain = persona('text: ' + sentence)
const fixed = persona('text: You are a helpful software engineer assistant.\ncomplete: true\nincludeRuntimeContext: false')
const editor = row('str-replace-editor', 'maxOutputChars: 16000', 'tool-str-replace-editor')
const standard = compose(
  '# identity\n' + persona(folded('text', 'You are a coding agent powered by the {{model}} model. Your working\n  directory is {{cwd}}.')),
  // The consumer ledger also checks for literal package names in exercised fixtures.
  "- id: agent-instructions\n  name: '@deepseek-ai/dsh-agent-instructions'\n  config:\n    maxBytes: 65536",
  row('tool-bash') + "\n  disabled: !!js process.platform === 'win32'",
  row('tool-pwsh') + "\n  disabled: !!js process.platform !== 'win32'",
  row('tool-fs'), row('tool-fs-search', 'sampleOverCapGlobResults: false'), row('tool-jobs'),
)
const minimal = compose(fixed,
  group('persistent-shell', 'terminals: true', [
    row('pty', '', 'terminal'), row('terminal-bash', 'timeoutMs: 300000'),
    row('persistent-bash', 'timeoutMs: 300000', 'tool-bash-persistent'),
  ].join('\n\n')),
  group('filesystem', 'fs: true', row('fs-local', 'cwd: !!js process.env.DSH_CWD ?? process.cwd()') + '\n\n' + editor),
)
const prefab = compose(fixed, `- id: custom-bash
  name: ./custom-bash.mjs
  disabled: !!js process.platform !== 'win32'
  config:
    bashPath: 'C:\\Program Files\\Git\\bin\\bash.exe'`,
  group('bootstrap-filesystem', 'fs: true', row('fs-local') + '\n' + editor),
)
const copied = compose(plain,
  group('wsl-world', 'shell: true\nfs: true', [
    "- id: shell-wsl\n  name: 'D:/old-install/lib/shell.js'", "- id: fs-wsl\n  name: 'D:/old-install/lib/fs.js'",
    row('tool-bash'), row('tool-fs'), editor,
  ].join('\n\n')),
  "- id: their-own-tool\n  name: '@me/dsh-their-own-tool'",
)

// Report the exact missing or unexpected row, including its indentation.
function has(text: string, ...parts: string[]) {
  for (const part of parts) assert.ok(text.includes(part), `missing ${JSON.stringify(part)} in:\n${text}`)
}
function absent(text: string, ...parts: string[]) {
  for (const part of parts) assert.ok(!text.includes(part), `unexpected ${JSON.stringify(part)} in:\n${text}`)
}
function count(text: string, pattern: RegExp, expected = 1) {
  assert.equal(text.match(pattern)?.length ?? 0, expected, `expected ${expected} × ${pattern} in:\n${text}`)
}
const editorRow = /name: '@deepseek-ai\/dsh-tool-str-replace-editor'/g
const bashRow = /name: '@deepseek-ai\/dsh-tool-bash('|-persistent')/g
const world = '- id: wsl-world'
const oneShot = "      name: '@deepseek-ai/dsh-tool-bash'"
const provider = (path: string) => `name: '${path}'`

test('variantIdFor lowercases source ids', () => {
  assert.equal(variantIdFor('standard'), 'wsl-standard')
  assert.equal(variantIdFor('Code'), 'wsl-code')
})
test('isWslVariantId recognizes plugin-owned preset ids only', () => {
  for (const id of ['wsl', 'wsl-standard', 'wsl-standard-extra']) assert.equal(isWslVariantId(id), true, id)
  assert.equal(isWslVariantId('standard'), false)
})
test('standard-like transform drops world rows and injects the WSL realm', () => {
  const out = transform(standard)
  for (const id of ['tool-pwsh', 'tool-bash', 'tool-fs', 'tool-fs-search']) {
    assert.ok(!new RegExp(`^- id: ${id}$`, 'm').test(out), `unexpected top-level ${id}`)
  }
  has(out, '- id: tool-jobs', world, provider(SHELL), provider(FS),
    'isolate:\n    shell: true\n    fs: true', 'Your working directory is inside a WSL')
  absent(out, 'persistent-shell', 'search-wsl')
})
test('the subprocess realm is opt-in: absent by default, one isolate key and one row when asked for', () => {
  absent(transform(standard), 'subprocess: true', 'subprocess-wsl')
  const out = transform(standard, undefined, undefined, undefined, undefined, { subprocessPath: 'D:/plugin/lib/wsl-subprocess.js' })
  has(out, '    subprocess: true', '    - id: subprocess-wsl', "      name: 'D:/plugin/lib/wsl-subprocess.js'")
  assert.ok(out.indexOf('- id: subprocess-wsl') > out.indexOf(world), 'subprocess belongs inside the world')
  assert.ok(out.indexOf('- id: subprocess-wsl') < out.indexOf('- id: tool-fs'), 'subprocess precedes file tools')
})
test('a mode that mounts the search suite gets the in-distribution twin instead', () => {
  const out = transform(standard, undefined, SEARCH)
  has(out, '    - id: search-wsl', `      name: '${SEARCH}'`)
  absent(out, '@deepseek-ai/dsh-tool-fs-search')
  assert.ok(out.indexOf('- id: search-wsl') > out.indexOf('- id: tool-fs'), 'search follows file tools')
  absent(transform(minimal, undefined, SEARCH), 'search-wsl')
})
test('minimal-like transform keeps persona fixed and uses the cwd-aware fs tools', () => {
  const out = transform(minimal)
  absent(out, 'fs-local', 'persistent-shell', 'persistent-bash', 'inside a WSL')
  has(out, 'str-replace-editor', fixed) // A complete prompt must survive verbatim.
})
test('the world mounts a persistent WSL shell when the relay paths are supplied', () => {
  const out = transform(standard, pty)
  has(out, '    - id: persistent-shell', '      isolate:\n        terminals: true',
    '        - id: pty', "          name: '@deepseek-ai/dsh-terminal'", '        - id: terminal-wsl',
    "          name: '@deepseek-ai/dsh-terminal-bash'", "          name: '@deepseek-ai/dsh-tool-bash-persistent'",
    '        - id: persistent-bash', `            shellPath: '${pty.nodePath}'`, `              - '${pty.relayPath}'`,
    '            shellDialect: bash', '    sandbox: true', '    - id: sandbox-wsl', `      name: '${pty.sandboxPath}'`)
  count(out, /backendType: wsl/g, 2)
  absent(out, oneShot)
  count(out, bashRow)
  const ids = [...out.matchAll(/^\s*- id: ([a-z0-9-]+)$/gm)].map(m => m[1] ?? '')
  assert.equal(new Set(ids).size, ids.length, `duplicate loader entry id in ${ids.join(',')}`)
})
test('the persistent shell tells the model how state and backgrounding behave', () => {
  const block = /            description: \|-\n((?:              .*\n)+)/.exec(transform(standard, pty))
  assert.ok(block !== null, 'the persistent tool carries an explicit description')
  const lines = (block[1] ?? '').split('\n')
  const description = lines.map(line => line.trim()).join('\n')
  assert.ok(description.startsWith('Run commands in a persistent bash shell inside this WSL distribution'),
    'the custom description must replace the host default')
  has(description, 'persists across calls', 'explicit `cd`', '( long-job > log 2>&1 ) &',
    'Never end a `&&` chain with `&`', 'run_in_background', 'resets the shell and discards its state')
  for (const line of lines.filter(Boolean)) assert.ok(line.startsWith('              '), `bad indent: ${line.slice(0, 40)}`)
})
test('the description override does not disturb the rest of the row', () => {
  const out = transform(standard, pty)
  const header = "- id: persistent-bash\n          name: '@deepseek-ai/dsh-tool-bash-persistent'\n"
    + '          config:\n            backendType: wsl\n            description: |-'
  assert.ok(out.includes(header), 'backendType stays the first config key of the tool row')
  count(out, /backendType: wsl/g, 2)
  count(out, /description: \|-/g)
})
test('a persistent world also mounts the background-job producer', () => {
  has(transform(standard, pty, SEARCH, JOBS), '    - id: jobs-wsl', `      name: '${JOBS}'`, '- id: persistent-bash', '- id: tool-jobs')
  const fallback = transform(standard, undefined, SEARCH, JOBS)
  absent(fallback, 'jobs-wsl')
  has(fallback, oneShot)
  has(transform(standard, pty, undefined, JOBS), 'jobs-wsl')
})
test('a producer is never mounted without the job tools that read it', () => {
  const out = transform(minimal, pty, undefined, JOBS)
  absent(out, 'tool-jobs', 'jobs-wsl')
  has(out, '- id: persistent-bash')
  has(transform(minimal + '\n' + row('tool-jobs') + '\n', pty, undefined, JOBS), 'jobs-wsl')
})
test('a source persistent-shell row is replaced instead of duplicated', () => {
  const source = [standard, row('persistent-bash', '', 'tool-bash-persistent'), row('terminal-pwsh', '', 'terminal-bash')].join('\n')
  const out = transform(source + '\n', pty)
  count(out, /id: persistent-bash/g)
  count(out, /id: persistent-shell/g)
  absent(out, 'terminal-pwsh')
})
test('without relay paths the world keeps its previous shape', () => {
  const out = transform(standard)
  absent(out, 'terminal-wsl', 'persistent-bash', 'sandbox: true')
  has(out, oneShot)
  count(out, bashRow)
})
test('third-party transform drops the extra host execution-world rows', () => {
  const out = transform(prefab)
  absent(out, 'custom-bash', 'bootstrap-filesystem')
  assert.ok(!/name: '\.\/custom-bash\.mjs'/.test(out), 'custom-bash row file not referenced')
  has(out, world, 'str-replace-editor')
  count(out, /name: '@deepseek-ai\/dsh-tool-bash'/g)
})
test('a top-level editor is replaced instead of registered twice', () => {
  count(transform(compose(row('str-replace-editor', '', 'tool-str-replace-editor'))), editorRow)
})
test('a tool-str-replace-editor row is replaced too', () => {
  const out = transform(compose(plain, row('tool-str-replace-editor', 'maxOutputChars: 16000')))
  assert.ok(!/^- id: tool-str-replace-editor$/m.test(out), 'source editor row dropped')
  count(out, editorRow)
})
test('a copied variant is re-worlded instead of carrying two world groups', () => {
  const out = transform(copied)
  count(out, /^- id: wsl-world$/gm)
  absent(out, 'D:/old-install')
  has(out, provider(SHELL), provider(FS), '- id: their-own-tool')
  count(out, editorRow)
})
test('a renamed copy of the world group is recognized by its providers', () => {
  const out = transform(copied.replace(world, '- id: my-wsl-world'))
  absent(out, 'my-wsl-world', 'D:/old-install')
  count(out, /^- id: wsl-world$/gm)
})
test('a repeated top-level row id is reduced to one', () => {
  const out = transform(compose(plain, row('tool-bash'), row('tool-bash'),
    row('agent-instructions'), row('agent-instructions', 'maxBytes: 4096')))
  const ids = [...out.matchAll(/^- id: ([A-Za-z0-9_.-]+)$/gm)].map(m => m[1])
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], 'no duplicate top-level id survives')
  assert.equal(ids.filter(id => id === 'agent-instructions').length, 1, 'the first row of a repeated id wins')
})

const inline = 'suffix: ' + suffix
test('v0.1.3+ persona shape: the note joins the inline suffix sentence', () => {
  const prefix = folded('prefix', 'You are a coding agent powered by the {{model}} model.')
  const out = transform(compose(persona(inline + '\n' + prefix), row('tool-bash')))
  assert.match(out, /suffix: >-\n {6}Your working directory is \{\{cwd\}\}\.\n {6}Your working directory is inside a WSL/,
    'inline suffix folded into a block scalar carrying the note')
  has(out, 'prefix: >-\n      You are a coding agent')
  assert.ok(out.indexOf('inside a WSL') < out.indexOf('prefix: >-'), 'note must land in the suffix')
})
test('v0.1.3+ persona shape: a folded suffix block takes the note as a sibling line', () => {
  const out = transform(compose(persona(folded('suffix', suffix) + '\n' + folded('prefix'))))
  assert.match(out, /suffix: >-\n {6}Your working directory is \{\{cwd\}\}\.\n {7}Your working directory is inside a WSL/,
    'note appended inside the folded suffix')
  count(out, /suffix:/g)
})
test('a persona opted out of runtime context is never amended', () => {
  const out = transform(compose(persona(inline + '\ncomplete: true')))
  absent(out, 'inside a WSL')
  has(out, 'suffix: Your working directory is {{cwd}}.')
})
test('a prefix-only persona is still amended', () => {
  const out = transform(compose(persona(folded('prefix'))))
  assert.match(out, /prefix: >-\n {6}You are a coding agent\.\n {7}Your working directory is inside a WSL/,
    'note appended to the folded prefix')
})

// A watcher that cannot observe 9P can cause the host to withhold the entire catalog.
test('a WSL variant turns the local skill watcher off', () => {
  const out = transform(compose(persona(inline + '\n' + folded('prefix')), row('skill-filesystem'), row('tool-jobs')))
  has(out, "- id: skill-filesystem\n  name: '@deepseek-ai/dsh-skill-filesystem'\n  config:\n    watch: false\n", '- id: tool-jobs')
})
test('the disabled watcher merges into an existing config block', () => {
  const out = transform(compose(row('skill-filesystem', 'customSkillDirs:\n  - !!js "x"')))
  const merged = 'config:\n    watch: false\n    customSkillDirs:\n'
  has(out, merged)
  const rows = out.split('- id: ').filter(row => row.startsWith('skill-filesystem'))
  assert.equal(rows.length, 1, 'exactly one skill-filesystem row')
  assert.ok(rows[0]?.includes(merged), 'single merged config key')
})
test('an explicit watch setting wins', () => {
  const out = transform(compose(row('skill-filesystem', 'watch: true')))
  has(out, 'watch: true')
  absent(out, 'watch: false')
})
test('the session tier mounts the pipe tool and the keyboard door, never the host tool', () => {
  const out = transform(standard, session, SEARCH, JOBS)
  has(out, `- id: bash-wsl\n      name: '${session.bashPath}'`,
    '    - id: terminal-door', '- id: terminal-wsl', provider(session.terminalService), provider(session.terminalTool),
    'idleSilenceMs: 1200', 'quietMs: 1200')
  absent(out, 'dsh-tool-bash-persistent', "'@deepseek-ai/dsh-tool-bash'", "name: '@deepseek-ai/dsh-terminal'")
  count(out, /id: bash-wsl/g)
  count(out, /- id: pty\n/g)
})
test('the image read rides the world group exactly once, and only when it is built', () => {
  const out = transform(standard, undefined, SEARCH, JOBS, IMAGE)
  has(out, `- id: read-image-wsl\n      name: '${IMAGE}'`)
  count(out, /- id: read-image-wsl\n/g)
  count(transform(copied, undefined, undefined, undefined, IMAGE), /- id: read-image-wsl\n/g)
  absent(transform(standard, undefined, SEARCH, JOBS), 'read-image-wsl')
})
test('the pty tier still reaches the host stack when asked for', () => {
  const out = transform(standard, pty, SEARCH, JOBS)
  has(out, 'dsh-tool-bash-persistent', `shellPath: '${pty.nodePath}'`)
  absent(out, 'id: bash-wsl')
})
test('the appended WSL note introduces no prompt variable', () => {
  for (const [label, config] of [
    ['inline suffix', 'suffix: ' + sentence],
    ['folded suffix and prefix', folded('suffix') + '\n' + folded('prefix', 'Keep going.')],
    ['folded prefix only', folded('prefix')], ['legacy text block', folded('text')],
  ] as const) {
    const out = transform(compose(persona(config)))
    assert.ok(out.includes('inside a WSL'), `${label}: the note was never appended`)
    assert.ok(!out.includes('{{'), `${label}: introduced a prompt variable the host must resolve`)
  }
})
test('the transform adds no reference occurrence the source did not carry', () => {
  const promptGroups = (text: string) => text.match(/\{\{[A-Za-z_][A-Za-z0-9_]*\}\}/g) ?? []
  assert.deepEqual(promptGroups(transform(standard)), promptGroups(standard), 'keep exactly the source references')
})

const delegation = standard + '\n' + row('subagent', '', 'tool-subagent') + '\n  modelSelectionSettings: true\n'
const personaName = "name: '@deepseek-ai/dsh-persona'"
const agentName = "name: '@deepseek-ai/dsh-tool-subagent'"
test('the copied delegation row is kept verbatim when the transform is not told to drop it', () => {
  has(transform(delegation), "name: '@deepseek-ai/dsh-tool-subagent'", 'modelSelectionSettings: true')
})
test('on a gate-less host the delegation row is dropped instead of duplicated', () => {
  const out = dropDelegation(delegation)
  absent(out, 'dsh-tool-subagent', 'modelSelectionSettings')
  has(out, personaName, world)
})
const groupHeader = '- id: some-group\n  name: cordis:group\n  group: true\n  config:'
for (const [title, nested, sibling] of [
  ['a group that nests the package name is dropped whole on a gate-less host', `\n      - id: nested\n        ${agentName}`, plain],
  ['nested delegation is dropped when name precedes id and config carries an anchor', ` &rows\n      - ${agentName}\n        id: nested`, row('persona')],
] as const) test(title, () => {
  const out = dropDelegation(compose(groupHeader + nested, sibling))
  absent(out, '- id: some-group')
  has(out, personaName)
})
test('ordinary plugin config arrays inside a loader group are not treated as mounts', () => {
  const source = `${groupHeader}
      - id: ordinary
        name: '@me/ordinary'
        config:
          - ${agentName}
            value: data
`
  has(dropDelegation(source), '- id: some-group')
})
test('ordinary config that mentions the package name is not treated as a mount', () => {
  const source = `- id: ordinary
  name: '@me/ordinary'
  config:
    ${agentName}
    text: |
      ${agentName}
`
  has(dropDelegation(source), '- id: ordinary')
})
test('withoutSubagentDelegation drops nested groups whole and preserves ordinary config', () => {
  const rows = [
    { id: 'ordinary', name: '@me/ordinary', config: { name: '@deepseek-ai/dsh-tool-subagent' } },
    { id: 'delegation', name: 'cordis:group', group: true, config: [
      { id: 'subagent', name: '@deepseek-ai/dsh-tool-subagent' },
      { id: 'control', name: '@deepseek-ai/dsh-tool-subagent-control' },
    ] },
    { id: 'top', name: '@deepseek-ai/dsh-tool-subagent' },
  ]
  assert.deepEqual(withoutSubagentDelegation(rows), [rows[0]])
})

test('hostLacksSubagentGate is keyed to the release that removed the defect, and fails closed', () => {
  assert.equal(hostLacksSubagentGate('0.2.0-rc.1'), true)
  assert.equal(hostLacksSubagentGate('0.2.1-rc.2'), true)
  assert.equal(hostLacksSubagentGate('0.2.1-rc.5'), true)
  assert.equal(hostLacksSubagentGate('0.2.2-alpha.1'), true, 'one prerelease before the fix')
  assert.equal(hostLacksSubagentGate('0.2.2-alpha.1+build.7'), true, 'build metadata does not move a prerelease past the fix')
  assert.equal(hostLacksSubagentGate('0.2.2-alpha.2'), false, 'the release that removed the defect')
  assert.equal(hostLacksSubagentGate('0.2.2-rc.1'), false)
  assert.equal(hostLacksSubagentGate('0.2.2-rc.5'), false)
  assert.equal(hostLacksSubagentGate('0.3.0'), false, 'a future family with the gate keeps its delegation row')
  assert.equal(hostLacksSubagentGate(undefined), true, 'an unreadable host version must strip, not brick sessions')
  assert.equal(hostLacksSubagentGate('garbage'), true, 'a malformed host version must fail closed')
  assert.equal(hostLacksSubagentGate(123 as unknown as string), true, 'a non-string runtime version must fail closed')
  assert.equal(hostLacksSubagentGate('0.2.2-rc.1'), false)
  assert.equal(hostLacksSubagentGate('0.2.2'), false)
})

test('compareReleases orders the family’s releases the way the gate boundary needs', () => {
  assert.ok(compareReleases('0.2.1-rc.5', '0.2.2-alpha.2') < 0)
  assert.ok(compareReleases('0.2.2-alpha.2', '0.2.2-alpha.3') < 0)
  assert.ok(compareReleases('0.2.2-rc.1', '0.2.2-rc.5') < 0)
  assert.ok(compareReleases('0.2.2-rc.5', '0.2.2') < 0, 'a prerelease sorts before its own release')
  assert.ok(compareReleases('0.2.10', '0.2.9') > 0, 'numeric comparison, not string comparison')
  assert.equal(compareReleases('0.2.2-rc.1', '0.2.2-rc.1'), 0, 'equal releases compare equal')
  assert.equal(compareReleases('v0.2.2-rc.1', '0.2.2-rc.1'), 0, 'a leading v is not a difference')
  assert.ok(compareReleases('0.2.2-alpha.1+build.7', '0.2.2-alpha.2') < 0, 'build metadata is ignored')
  assert.equal(compareReleases('0.2.2-rc.1+build.7', '0.2.2-rc.1'), 0, 'equal cores compare equal despite build metadata')
})
