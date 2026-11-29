/**
 * Risk-lock tests for WSL preset variants not covered by the capability matrix in
 * `tests/capabilities/preset*.test.mjs`. Run with
 * `node --experimental-strip-types --test tests/variants.test.ts`.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareReleases, hostLacksSubagentGate, isWslVariantId, transformPresetForWsl, variantIdFor } from '../src/host/variants.ts'

const SHELL = 'D:/plugin/lib/shell.js'
const FS = 'D:/plugin/lib/fs.js'

/** The execution and job rows shared by the standard-like presets. */
const STANDARD_LIKE = `- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    text: >-
      You are a coding agent powered by the {{model}} model. Your working
      directory is {{cwd}}.

- id: tool-bash
  name: '@deepseek-ai/dsh-tool-bash'
  disabled: !!js process.platform === 'win32'

- id: tool-pwsh
  name: '@deepseek-ai/dsh-tool-pwsh'
  disabled: !!js process.platform !== 'win32'

- id: tool-fs-search
  name: '@deepseek-ai/dsh-tool-fs-search'

- id: tool-jobs
  name: '@deepseek-ai/dsh-tool-jobs'

- id: agent-instructions
  name: '@deepseek-ai/dsh-agent-instructions'
`

test('variantIdFor lowercases source ids', () => {
  assert.equal(variantIdFor('standard'), 'wsl-standard')
  assert.equal(variantIdFor('Code'), 'wsl-code')
})

test('isWslVariantId recognizes plugin-owned preset ids only', () => {
  assert.equal(isWslVariantId('wsl'), true)
  assert.equal(isWslVariantId('wsl-standard'), true)
  assert.equal(isWslVariantId('standard'), false)
  assert.equal(isWslVariantId('wsl-standard-extra'), true)
})

const SEARCH = 'D:/plugin/lib/wsl-search.js'

test('a mode that mounts the search suite gets the in-distribution twin instead', () => {
  const out = transformPresetForWsl(STANDARD_LIKE, SHELL, FS, undefined, SEARCH)
  assert.ok(out.includes('    - id: search-wsl'), 'the world mounts its own grep/glob')
  assert.ok(out.includes(`      name: '${SEARCH}'`), 'the search row points at this installation')
  assert.ok(!out.includes('@deepseek-ai/dsh-tool-fs-search'), 'no row mounts the Windows ripgrep suite')
  assert.ok(out.includes("name: '@deepseek-ai/dsh-agent-instructions'"), 'unrelated mounted host rows survive the transform')
  assert.ok(out.indexOf('- id: search-wsl') > out.indexOf('- id: tool-fs'), 'the search row sits with the other tools')
  // A search path with nothing to replace must not add a tool the mode never had.
  assert.ok(!transformPresetForWsl(MINIMAL_LIKE, SHELL, FS, undefined, SEARCH).includes('search-wsl'),
    'a mode without the search suite gains no search tools')
})

/** A minimal source with neither job controls nor a background-job producer. */
const MINIMAL_LIKE = `- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    text: You are a helpful software engineer assistant.
`

const RELAY = 'D:/plugin/lib/wsl-relay.js'
const NODE = 'C:/Program Files/nodejs/node.exe'
const SANDBOX = 'D:/plugin/lib/wsl-sandbox.js'
const BASH = 'D:/plugin/lib/wsl-bash-tool.js'
const TERMINAL = 'D:/plugin/lib/wsl-terminal-tool.js'

test('the world mounts a persistent WSL shell when the relay paths are supplied', () => {
  const source = `${STANDARD_LIKE}\n- id: persistent-bash\n  name: '@deepseek-ai/dsh-tool-bash-persistent'\n- id: terminal-pwsh\n  name: '@deepseek-ai/dsh-terminal-bash'\n`
  const out = transformPresetForWsl(source, SHELL, FS, { relayPath: RELAY, nodePath: NODE, sandboxPath: SANDBOX, bashPath: BASH, terminalTool: TERMINAL, mode: 'pty' })
  assert.ok(out.includes('    - id: persistent-shell'), 'persistent-shell group injected')
  assert.ok(out.includes('      config:'), 'the group owns a config list')
  assert.ok(out.includes('      isolate:\n        terminals: true'), 'the registry keeps its own terminals realm')
  assert.ok(out.includes('        - id: pty'), 'the terminals service is provided')
  assert.ok(out.includes("          name: '@deepseek-ai/dsh-terminal'"), 'host terminal registry mounted')
  assert.ok(out.includes('        - id: terminal-wsl'), 'PTY backend row injected')
  assert.ok(out.includes("          name: '@deepseek-ai/dsh-terminal-bash'"), 'host PTY backend mounted')
  assert.ok(out.includes("          name: '@deepseek-ai/dsh-tool-bash-persistent'"), 'persistent tool mounted')
  assert.ok(out.includes('        - id: persistent-bash'), 'persistent tool row injected')
  assert.ok(out.includes(`            shellPath: '${NODE}'`), 'the relay runs on this installation\'s node')
  assert.ok(out.includes(`              - '${RELAY}'`), 'the relay is this installation\'s script')
  assert.ok(out.includes('            shellDialect: bash'), 'the shell is bash, not pwsh')
  // The PTY backend confines through ctx.sandbox, which cannot describe a Linux
  // path, so the world isolates the capability and provides its own.
  assert.ok(out.includes('    sandbox: true'), 'the sandbox capability is world-local')
  assert.ok(out.includes('    - id: sandbox-wsl'), 'the world sandbox row is injected')
  assert.ok(out.includes(`      name: '${SANDBOX}'`), 'it points at this installation')
  assert.equal((out.match(/backendType: wsl/g) ?? []).length, 2, 'backend and tool agree on the backend type')
  // The persistent tool registers the `bash` name, so it replaces the one-shot
  // row: mounting both fails the whole preset ("tool bash is already registered").
  assert.ok(!out.includes("      name: '@deepseek-ai/dsh-tool-bash'"), 'the one-shot bash tool is replaced')
  assert.equal((out.match(/name: '@deepseek-ai\/dsh-tool-bash('|-persistent')/g) ?? []).length, 1, 'exactly one bash tool row')
  assert.ok(!out.includes('id: bash-wsl'), 'the pty tier does not mount the session pipe tool')
  assert.ok(!out.includes('terminal-pwsh'), 'the source terminal row is dropped')
  const ids = [...out.matchAll(/^\s*- id: ([a-z0-9-]+)$/gm)].map(match => match[1] ?? '')
  assert.equal(new Set(ids).size, ids.length, `duplicate loader entry id in ${ids.join(',')}`)
})

test('the persistent shell tells the model how state and backgrounding behave', () => {
  // The host tool's default description mentions neither fact, and DSH's own
  // Minimal preset suggests the exact form that trips the host wrapper
  // (`sleep 10 &`): a trailing `&` backgrounds the whole wrapped command, so the
  // call reports exit code 0 and no output while the work is still to come.
  const out = transformPresetForWsl(STANDARD_LIKE, SHELL, FS, { relayPath: RELAY, nodePath: NODE, sandboxPath: SANDBOX, bashPath: BASH, terminalTool: TERMINAL, mode: 'pty' })
  const block = /            description: \|-\n((?:              .*\n)+)/.exec(out)
  assert.ok(block !== null, 'the persistent tool carries an explicit description')
  const description = (block[1] ?? '').split('\n').map(line => line.trim()).join('\n')
  assert.ok(description.startsWith('Run commands in a persistent bash shell inside this WSL distribution'),
    'it replaces the host default rather than appending to it')
  assert.ok(description.includes('persists across calls'), 'it warns that cwd and exports carry over')
  assert.ok(description.includes('explicit `cd`'), 'it tells the model to cd explicitly')
  assert.ok(description.includes('( long-job > log 2>&1 ) &'), 'it gives the safe backgrounding form')
  assert.ok(description.includes('Never end a `&&` chain with `&`'), 'it names the footgun explicitly')
  assert.ok(description.includes('run_in_background'), 'it points at the background-job tool')
  assert.ok(description.includes('resets the shell and discards its state'), 'it warns that a timeout loses state')
  // Every line of the block scalar is indented past its key, so the loader reads
  // it as one folded string instead of a sibling key.
  for (const line of (block[1] ?? '').split('\n').filter(Boolean)) {
    assert.ok(line.startsWith('              '), `block scalar line is indented: ${line.slice(0, 40)}`)
  }
  assert.match(out, /- id: persistent-bash\n          name: '@deepseek-ai\/dsh-tool-bash-persistent'\n          config:\n            backendType: wsl\n            description: \|-/,
    'backendType stays the first config key of the tool row')
  assert.equal((out.match(/description: \|-/g) ?? []).length, 1, 'only the tool row gains a description')
})

test('a persistent world also mounts the background-job producer', () => {
  // The persistent bash tool's schema declares only `command`: without a
  // producer the host's `job_*` tools always answer "no background jobs", and a
  // `run_in_background` argument is silently ignored (a real session found
  // that). The one-shot fallback needs no producer — its tool carries the
  // parameter itself.
  const JOBS = 'D:/plugin/lib/wsl-jobs.js'
  const persistent = transformPresetForWsl(STANDARD_LIKE, SHELL, FS, { relayPath: RELAY, nodePath: NODE, sandboxPath: SANDBOX, bashPath: BASH, terminalTool: TERMINAL, mode: 'pty' }, SEARCH, JOBS)
  assert.ok(persistent.includes('    - id: jobs-wsl'), 'the persistent world mounts the producer')
  assert.ok(persistent.includes(`      name: '${JOBS}'`), 'it points at this installation')
  assert.ok(persistent.includes('- id: persistent-bash'), 'and the persistent shell it belongs to')
  assert.ok(persistent.includes('- id: tool-jobs'), 'the mode that gets it also keeps the job control tools')
  const oneShot = transformPresetForWsl(STANDARD_LIKE, SHELL, FS, undefined, SEARCH, JOBS)
  assert.ok(!oneShot.includes('jobs-wsl'), 'the one-shot fallback mounts no producer: its tool has run_in_background')
  assert.ok(oneShot.includes("      name: '@deepseek-ai/dsh-tool-bash'"), 'the one-shot tool is what provides it there')
  assert.ok(!oneShot.includes('terminal-wsl'), 'the fallback mounts no PTY backend')
  assert.ok(!oneShot.includes('persistent-bash'), 'the fallback mounts no persistent tool')
  assert.ok(!oneShot.includes('sandbox: true'), 'the fallback needs no sandbox realm')
  assert.equal((oneShot.match(/name: '@deepseek-ai\/dsh-tool-bash('|-persistent')/g) ?? []).length, 1,
    'exactly one bash-capable row, never both')
  const noSearch = transformPresetForWsl(STANDARD_LIKE, SHELL, FS, { relayPath: RELAY, nodePath: NODE, sandboxPath: SANDBOX, bashPath: BASH, terminalTool: TERMINAL, mode: 'pty' }, undefined, JOBS)
  assert.ok(noSearch.includes('jobs-wsl'), 'the producer does not depend on the search suite being mounted')
})

// @risk S-JOBS/producer-roster rep=shape:roster role=assert
test('a producer is never mounted without the job tools that read it', () => {
  // Minimal mode mounts neither: a job id nothing can read is worse than no
  // producer, and the mode's own one-tool shell contract is not ours to widen.
  const JOBS = 'D:/plugin/lib/wsl-jobs.js'
  const minimal = transformPresetForWsl(MINIMAL_LIKE, SHELL, FS, { relayPath: RELAY, nodePath: NODE, sandboxPath: SANDBOX, bashPath: BASH, terminalTool: TERMINAL, mode: 'pty' }, undefined, JOBS)
  assert.ok(!minimal.includes('tool-jobs'), 'the source mounts no job control tools')
  assert.ok(!minimal.includes('jobs-wsl'), 'so the world mounts no producer either')
  assert.ok(minimal.includes('- id: persistent-bash'), 'while the persistent shell itself stays')
  // A source that keeps the job tools but loses them another way still gets the
  // producer only when the row survives the transform.
  const withJobs = transformPresetForWsl(`${MINIMAL_LIKE}\n- id: tool-jobs\n  name: '@deepseek-ai/dsh-tool-jobs'\n`, SHELL, FS, { relayPath: RELAY, nodePath: NODE, sandboxPath: SANDBOX, bashPath: BASH, terminalTool: TERMINAL, mode: 'pty' }, undefined, JOBS)
  assert.ok(withJobs.includes('jobs-wsl'), 'a mode that mounts the job tools gets the producer')
})

// @risk S-JOBS/producer-roster rep=shape:roster role=negative
test('the producer check can fail: a producer without its job tools is detected', () => {
  // The negative fixture is the world the positive test forbids. If this detector cannot see it,
  // the positive assertion would be a sentence that can never be false.
  const detector = (world: string) => world.includes('jobs-wsl') && !world.includes('tool-jobs')
  assert.equal(detector('- id: jobs-wsl\n  name: \'D:/plugin/lib/wsl-jobs.js\'\n'), true,
    'the negative fixture must be detected')
  assert.equal(detector('- id: jobs-wsl\n- id: tool-jobs\n'), false,
    'the producer with the tools it needs is not the defect')
})

/** A prefab-family composition: win32-only custom bash + local fs group. */
const PREFAB_LIKE = `- id: custom-bash
  name: ./custom-bash.mjs
  disabled: !!js process.platform !== 'win32'
  config:
    bashPath: 'C:\\Program Files\\Git\\bin\\bash.exe'

- id: bootstrap-filesystem
  name: cordis:group
  group: true
  isolate:
    fs: true
  config:
    - id: fs-local
      name: '@deepseek-ai/dsh-fs-local'
    - id: str-replace-editor
      name: '@deepseek-ai/dsh-tool-str-replace-editor'
      config:
        maxOutputChars: 16000
`

test('third-party transform drops the extra host execution-world rows', () => {
  const out = transformPresetForWsl(PREFAB_LIKE, SHELL, FS)
  assert.ok(!out.includes('custom-bash'), 'custom-bash dropped (would double-register bash)')
  assert.ok(!out.includes('bootstrap-filesystem'), 'bootstrap-filesystem dropped (host-local fs)')
  assert.ok(!/name: '\.\/custom-bash\.mjs'/.test(out), 'custom-bash row file not referenced')
  assert.ok(out.includes('- id: wsl-world'), 'wsl realm injected')
  assert.ok(out.includes('str-replace-editor'), 'editor re-injected over the WSL fs')
  const bashRegistrants = out.match(/name: '@deepseek-ai\/dsh-tool-bash'/g)?.length ?? 0
  assert.equal(bashRegistrants, 1, 'exactly one bash tool registration')
})

test('editor rows are replaced instead of registered twice', () => {
  for (const id of ['str-replace-editor', 'tool-str-replace-editor']) {
    const out = transformPresetForWsl(`- id: ${id}
  name: '@deepseek-ai/dsh-tool-str-replace-editor'
`, SHELL, FS)
    assert.ok(!new RegExp(`^- id: ${id}$`, 'm').test(out), `source ${id} row dropped`)
    const editorRegistrants = out.match(/name: '@deepseek-ai\/dsh-tool-str-replace-editor'/g)?.length ?? 0
    assert.equal(editorRegistrants, 1, `exactly one editor registration for ${id}`)
  }
})

/** A preset a user copied out of a generated variant and edited. */
const COPIED_VARIANT_LIKE = `- id: wsl-world
  name: cordis:group
  group: true
  config:
    - id: shell-wsl
      name: 'D:/old-install/lib/shell.js'

    - id: fs-wsl
      name: 'D:/old-install/lib/fs.js'

    - id: str-replace-editor
      name: '@deepseek-ai/dsh-tool-str-replace-editor'

- id: their-own-tool
  name: '@me/dsh-their-own-tool'
`

test('copied variants are re-worlded instead of carrying two world groups', () => {
  const renamed = COPIED_VARIANT_LIKE.replace('- id: wsl-world', '- id: my-wsl-world')
  for (const source of [COPIED_VARIANT_LIKE, renamed]) {
    const out = transformPresetForWsl(source, SHELL, FS)
    assert.equal(out.match(/^- id: wsl-world$/gm)?.length ?? 0, 1, 'exactly one world group')
    assert.ok(!out.includes('D:/old-install'), 'the stale world is replaced, not kept')
    assert.ok(out.includes(`name: '${SHELL}'`), 'the fresh shell provider is the one mounted')
    assert.ok(out.includes(`name: '${FS}'`), 'the fresh fs provider is the one mounted')
    assert.ok(out.includes('- id: their-own-tool'), 'the user row survives')
    assert.equal(out.match(/name: '@deepseek-ai\/dsh-tool-str-replace-editor'/g)?.length ?? 0, 1, 'the editor is mounted once')
  }
  assert.ok(!transformPresetForWsl(renamed, SHELL, FS).includes('my-wsl-world'), 'the copied group is dropped whatever its id')
})

test('legacy text personas keep the exact appended line they always had', () => {
  const out = transformPresetForWsl(STANDARD_LIKE, SHELL, FS)
  // Byte-for-byte what the pre-0.1.3 path produced: the block's own indentation
  // plus the fragment's leading space.
  assert.match(out, /\n {7}Your working directory is inside a WSL/, 'legacy append unchanged')
})

/** A composition carrying the upstream local-skill provider row. */
const SKILL_FILESYSTEM_LIKE = `- id: skill-filesystem
  name: '@deepseek-ai/dsh-skill-filesystem'

- id: tool-jobs
  name: '@deepseek-ai/dsh-tool-jobs'
`

test('a WSL variant turns the local skill watcher off', () => {
  // chokidar cannot watch \\wsl.localhost\...; the provider then reports an
  // incomplete observation and dsh-tool-skill withholds the whole catalog, so
  // the model never learns which skills exist (issue #22 follow-up).
  const out = transformPresetForWsl(SKILL_FILESYSTEM_LIKE, SHELL, FS)
  assert.ok(
    out.includes("- id: skill-filesystem\n  name: '@deepseek-ai/dsh-skill-filesystem'\n  config:\n    watch: false\n"),
    'watcher disabled on the provider row',
  )
  assert.ok(out.includes('- id: tool-jobs'), 'other rows kept')
})

test('the disabled watcher merges into an existing config block', () => {
  const out = transformPresetForWsl(`- id: skill-filesystem
  name: '@deepseek-ai/dsh-skill-filesystem'
  config:
    customSkillDirs:
      - !!js "x"
`, SHELL, FS)
  assert.ok(out.includes('config:\n    watch: false\n    customSkillDirs:\n'), 'watch merged first, author config kept')
  const rows = out.split('- id: ').filter(row => row.startsWith('skill-filesystem'))
  assert.equal(rows.length, 1, 'exactly one skill-filesystem row')
  assert.ok(rows[0]?.includes('config:\n    watch: false\n    customSkillDirs:\n'), 'single merged config key')
})

test('an explicit watch setting wins', () => {
  const out = transformPresetForWsl(`- id: skill-filesystem
  name: '@deepseek-ai/dsh-skill-filesystem'
  config:
    watch: true
`, SHELL, FS)
  assert.ok(out.includes('watch: true'), 'author value kept')
  assert.ok(!out.includes('watch: false'), 'not overridden')
})

test('the session tier mounts the pipe tool and the keyboard door, never the host tool', () => {
  const out = transformPresetForWsl(STANDARD_LIKE, SHELL, FS,
    { relayPath: RELAY, nodePath: NODE, sandboxPath: SANDBOX, bashPath: BASH, terminalTool: TERMINAL, mode: 'session' }, SEARCH, 'D:/plugin/lib/wsl-jobs.js')
  assert.ok(out.includes(`- id: bash-wsl\n      name: '${BASH}'`), 'our bash tool row is mounted')
  assert.ok(!out.includes('dsh-tool-bash-persistent'), 'the host persistent tool is gone — it is the thing that hangs')
  assert.ok(!out.includes(`'@deepseek-ai/dsh-tool-bash'`), 'the one-shot bash is replaced, not added beside it')
  assert.equal(out.match(/id: bash-wsl/g)?.length, 1, 'exactly one bash producer')
  // The keyboard door rides the same host stack the pty tier used — registry, backend and relay —
  // but with this plugin's tool at the keyboard instead of the host tool whose completion check hangs.
  assert.ok(out.includes('    - id: terminal-door'), 'the door group is mounted beside the pipe shell')
  assert.ok(out.includes('- id: terminal-wsl'), 'the door uses the host PTY backend')
  assert.ok(out.includes("name: '@deepseek-ai/dsh-terminal'"), 'and the host terminal registry')
  assert.ok(out.includes(`name: '${TERMINAL}'`), 'the door row points at this installation\'s tool')
  assert.ok(out.includes('idleSilenceMs: 1200'), 'the quiet fallback is bounded (source note in variants.ts)')
  assert.ok(out.includes('quietMs: 1200'), 'and the tool names the same number to the model')
  assert.equal(out.match(/- id: pty\n/g)?.length, 1, 'exactly one terminals registry is provided')
})

test('nested delegation is dropped when name precedes id and config carries an anchor', () => {
  const source = `- id: some-group
  name: cordis:group
  group: true
  config: &rows
      - name: '@deepseek-ai/dsh-tool-subagent'
        id: nested

- id: persona
  name: '@deepseek-ai/dsh-persona'
`
  const out = transformPresetForWsl(source, SHELL, FS, undefined, undefined, undefined, undefined, { dropSubagentDelegation: true })
  assert.ok(!out.includes('- id: some-group'), 'key order or a config anchor hid the nested delegation mount')
  assert.ok(out.includes("name: '@deepseek-ai/dsh-persona'"), 'the drop took a neighbouring row with it')
})

test('ordinary plugin config arrays inside a loader group are not treated as mounts', () => {
  const source = `- id: some-group
  name: cordis:group
  group: true
  config:
      - id: ordinary
        name: '@me/ordinary'
        config:
          - name: '@deepseek-ai/dsh-tool-subagent'
            value: data
`
  const out = transformPresetForWsl(source, SHELL, FS, undefined, undefined, undefined, undefined, { dropSubagentDelegation: true })
  assert.ok(out.includes('- id: some-group'), 'an ordinary config array was mistaken for a loader child row')
})

// @risk S-PRESET/delegation-window rep=shape:release role=assert
test('hostLacksSubagentGate is keyed to the release that removed the defect, and fails closed', () => {
  // Releases that still carry the ungated `agent/created` install path (measured: 0.2.1-rc.5 has
  // all four removed identifiers; see SUBAGENT_GATE_RELEASE).
  assert.equal(hostLacksSubagentGate('0.2.0-rc.1'), true)
  assert.equal(hostLacksSubagentGate('0.2.1-rc.2'), true)
  assert.equal(hostLacksSubagentGate('0.2.1-rc.5'), true)
  assert.equal(hostLacksSubagentGate('0.2.2-alpha.1'), true, 'one prerelease before the fix')
  assert.equal(hostLacksSubagentGate('0.2.2-alpha.1+build.7'), true, 'build metadata does not move a prerelease past the fix')
  // The fix, and every release after it.
  assert.equal(hostLacksSubagentGate('0.2.2-alpha.2'), false, 'the release that removed the defect')
  assert.equal(hostLacksSubagentGate('0.2.2-rc.1'), false)
  assert.equal(hostLacksSubagentGate('0.2.2-rc.5'), false)
  assert.equal(hostLacksSubagentGate('0.3.0'), false, 'a future family with the gate keeps its delegation row')
  // Fail-closed: an unreadable host keeps the historical, session-safe behaviour.
  assert.equal(hostLacksSubagentGate(undefined), true, 'an unreadable host version must strip, not brick sessions')
  assert.equal(hostLacksSubagentGate('garbage'), true, 'a malformed host version must fail closed')
  assert.equal(hostLacksSubagentGate(123 as unknown as string), true, 'a non-string runtime version must fail closed')
  // A prerelease still sorts before its own release, so the boundary is not just a string prefix.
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
