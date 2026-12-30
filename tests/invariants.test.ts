/**
 * Cross-shape invariants that do not belong to one report: a defect in a neighbouring spelling,
 * nesting depth or wiring call must redden these too, without a test naming the ticket it came from.
 *
 * All cases here run in the pure-node bucket (`test:unit`) and touch no host package and no real home.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { workspaceStore } from './support/workspace-store.ts'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canonicalWslUnc,
  getWindowsWorkspace,
  getWorkspaceUsername,
  listWorkspaceRecords,
  worktreeUsername,
  listWorkspaceKeys,
  registerWindowsWorkspace,
  setWorkspaceUsername,
  unregisterWorkspace,
} from '../src/shared/wsl-credentials.ts'
import { canonicalWindowsPath } from '../src/shared/paths.ts'
import { transformPresetForWsl, withoutSubagentDelegation } from '../src/host/variants.ts'

function withIsolatedStore(run: () => void): void {
  const home = mkdtempSync(join(tmpdir(), 'dsh-store-inv-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    run()
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
}

test('[invariant] every registered key shape round-trips through removal by any equivalent spelling', () => {
  withIsolatedStore(() => {
    // Drive workspaces accept several spellings of the same directory; removal may be called with a
    // spelling that differs from the one registration normalised into the store key.
    const driveAliases = ['D:\\Projects\\Demo', 'd:/projects/demo', 'D://Projects/Demo', 'D:/\\/Projects/Demo', 'D:\\PROJECTS\\DEMO\\'] as const
    for (const writeSpelling of driveAliases) {
      for (const removeSpelling of driveAliases) {
        registerWindowsWorkspace(writeSpelling, 'Ubuntu', undefined)
        assert.deepEqual(listWorkspaceKeys(), [canonicalWindowsPath(writeSpelling)])
        const expected = canonicalWindowsPath(writeSpelling)
        assert.equal(unregisterWorkspace(removeSpelling), expected)
        assert.deepEqual(listWorkspaceKeys(), [], 'removal left a key behind')
        assert.equal(unregisterWorkspace(removeSpelling), null, 'removing an absent key is not idempotent')
      }
    }

    const unc = '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'
    setWorkspaceUsername(unc, 'me')
    assert.deepEqual(listWorkspaceKeys(), [canonicalWslUnc(unc)])
    assert.equal(unregisterWorkspace(canonicalWslUnc(unc)!), canonicalWslUnc(unc))
    assert.deepEqual(listWorkspaceKeys(), [])
  })
})

test('legacy drive keys remain usable without discarding conflicting registrations', () => {
  withIsolatedStore(() => {
    const file = join(process.env.DSH_HOME!, 'wsl-workspaces.json')
    const old = 'd:\\\\projects\\demo'
    const key = 'd:\\projects\\demo'
    const entry = { distro: 'Ubuntu', username: 'dev' }
    writeFileSync(file, JSON.stringify({ [old]: entry }))
    assert.deepEqual(listWorkspaceKeys(), [key])
    assert.deepEqual(getWindowsWorkspace('D://Projects/Demo'), entry)
    assert.equal(unregisterWorkspace(old), key)
    assert.deepEqual(listWorkspaceKeys(), [])
    writeFileSync(file, JSON.stringify({ [old]: entry, [key]: { distro: 'Debian' } }))
    assert.throws(() => registerWindowsWorkspace(key, 'Ubuntu', undefined), /duplicate drive alias/)
    assert.throws(() => unregisterWorkspace(key), /duplicate drive alias/)
    assert.equal(listWorkspaceKeys().length, 2)
    assert.equal(unregisterWorkspace(old), old)
    assert.deepEqual(getWindowsWorkspace(key), { distro: 'Debian' })
    assert.deepEqual(listWorkspaceKeys(), [key])
    const other = 'd:\\\\\\projects\\demo'
    writeFileSync(file, JSON.stringify({ [old]: entry, [other]: { distro: 'Debian' } }))
    assert.equal(getWindowsWorkspace(key), undefined)
    assert.throws(() => registerWindowsWorkspace(key, 'Ubuntu', undefined), /duplicate drive alias/)
    assert.throws(() => unregisterWorkspace(key), /duplicate drive alias/)
    assert.deepEqual(listWorkspaceKeys(), [old, other])
    assert.equal(unregisterWorkspace(other), other)
    assert.deepEqual(getWindowsWorkspace(key), entry)
    assert.deepEqual(listWorkspaceKeys(), [key])
  })
})

test('[invariant] removing one workspace never removes another or throws on an unknown path', () => {
  withIsolatedStore(() => {
    registerWindowsWorkspace('C:\\one', 'Ubuntu', undefined)
    setWorkspaceUsername('\\\\wsl.localhost\\Debian\\srv\\two', 'dev')
    assert.equal(unregisterWorkspace('C:\\never-registered'), null)
    assert.equal(unregisterWorkspace('relative\\not-a-key'), null)
    assert.equal(listWorkspaceKeys().length, 2)
    assert.notEqual(unregisterWorkspace('C:\\one'), null)
    assert.deepEqual(listWorkspaceKeys(), ['\\\\wsl.localhost\\Debian\\srv\\two'])
  })
})

const SUBAGENT_PACKAGE = '@deepseek-ai/dsh-tool-subagent'

/** Every active entry in the output that mounts the delegation package. */
function mountedSubagents(rows: unknown): number {
  if (rows === null || typeof rows !== 'object') return 0
  if (Array.isArray(rows)) return rows.reduce<number>((sum, row) => sum + mountedSubagents(row), 0)
  const entry = rows as { name?: unknown; config?: unknown }
  return (entry.name === SUBAGENT_PACKAGE ? 1 : 0) + mountedSubagents(entry.config)
}

test('[invariant] delegation filtering removes nested mounts without orphaning group bystanders or eating data', () => {
  // Bystanders declare a dependency on the service the delegation rows provide; keeping them while
  // dropping only the delegation rows is the half-drop that tears down the whole composition.
  const bystander = (id: string) => ({ id, name: `@deepseek-ai/${id}`, config: { service: 'subagents' } })
  const shapes: Array<{ label: string; row: Record<string, unknown> }> = [
    { label: 'top-level', row: { id: `top-subagent`, name: SUBAGENT_PACKAGE } },
    { label: 'one group (flag)', row: { id: 'g1', name: 'cordis:group', group: true, config: [
      bystander('dsh-workflow-ptc'), { id: 's1', name: SUBAGENT_PACKAGE }, bystander('dsh-tool-subagent-control'),
    ] } },
    { label: 'one group (name only)', row: { id: 'g2', name: 'cordis:group', config: [
      { id: 's2', name: SUBAGENT_PACKAGE }, bystander('dsh-tool-workflow'),
    ] } },
    { label: 'two levels deep', row: { id: 'outer', name: 'cordis:group', group: true, config: [
      bystander('outer-sibling'), { id: 'inner', name: 'cordis:group', config: [
        { id: 's3', name: SUBAGENT_PACKAGE }, bystander('inner-sibling'),
      ] },
    ] } },
  ]

  for (const { label, row } of shapes) {
    const ordinary = { id: `ordinary-${label}`, name: '@me/ordinary', config: { note: `mentions ${SUBAGENT_PACKAGE} as text` } }
    const out = withoutSubagentDelegation([ordinary, row])
    assert.equal(mountedSubagents(out), 0, `${label}: a live delegation mount survived filtering`)
    assert.ok(out.some(entry => (entry as { id?: string }).id === ordinary.id), `${label}: ordinary entry was removed`)

    // Any surviving bystander must sit inside the complete original group, never alone.
    const originalById = new Map<string, number>()
    const collect = (node: unknown, inGroup = false): void => {
      if (node === null || typeof node !== 'object') return
      if (Array.isArray(node)) { node.forEach(item => collect(item, inGroup)); return }
      const e = node as { id?: string; name?: unknown; group?: unknown; config?: unknown }
      const isGroup = e.group === true || e.name === 'cordis:group'
      if (inGroup && typeof e.id === 'string' && !isGroup && e.name !== SUBAGENT_PACKAGE) {
        originalById.set(e.id, (originalById.get(e.id) ?? 0) + 1)
      }
      collect(e.config, isGroup || inGroup)
    }
    collect(row)
    const surviving = new Map<string, number>()
    const countSurviving = (node: unknown): void => {
      if (node === null || typeof node !== 'object') return
      if (Array.isArray(node)) { node.forEach(countSurviving); return }
      const e = node as { id?: string; name?: unknown; config?: unknown }
      if (typeof e.id === 'string' && e.name !== SUBAGENT_PACKAGE && originalById.has(e.id)) {
        surviving.set(e.id, (surviving.get(e.id) ?? 0) + 1)
      }
      countSurviving(e.config)
    }
    countSurviving(out)
    const totalSurviving = [...surviving.values()].reduce((a, b) => a + b, 0)
    assert.ok(totalSurviving === 0 || totalSurviving === originalById.size,
      `${label}: partial group survived (kept ${totalSurviving} of ${originalById.size} bystanders)`)
  }
})

test('[invariant] the text composition channel and parsed filter agree on nested groups and quoted names', () => {
  const shell = 'D:/plugin/lib/shell.js'
  const fsPath = 'D:/plugin/lib/fs.js'
  const source = [
    '- id: delegation',
    '  name: cordis:group',
    '  group: true',
    '  config:',
    '    - id: "tool-subagent"',
    `      name: '${SUBAGENT_PACKAGE}'`,
    '    - id: tool-workflow',
    "      name: '@deepseek-ai/dsh-tool-workflow'",
    '- id: keep-me',
    "  name: '@me/ordinary'",
    '',
  ].join('\n')
  const out = transformPresetForWsl(source, shell, fsPath, undefined, undefined, undefined, undefined, {
    dropSubagentDelegation: true,
  })
  assert.ok(out.includes('- id: keep-me'), 'adjacent ordinary row was lost')
  assert.ok(!out.includes('- id: delegation') && !out.includes(`name: '${SUBAGENT_PACKAGE}'`),
    'nested delegation group survived the text channel')
})

test('[invariant] path canonicalisers are idempotent and fold drive case to one key', () => {
  for (const alias of ['D:\\Proj\\Sub\\', 'd:/proj/sub', 'D:\\PROJ\\SUB']) {
    const once = canonicalWindowsPath(alias)
    assert.notEqual(once, null, `${alias} should be a canonical drive path`)
    assert.equal(canonicalWindowsPath(once!), once, 'canonicalWindowsPath is not idempotent')
  }
  for (const alias of [
    '\\\\wsl.localhost\\Ubuntu\\home\\u\\proj',
    '//wsl.localhost/Ubuntu/home/u/proj/',
    '\\\\wsl$\\Ubuntu\\home\\u\\proj',
  ]) {
    const once = canonicalWslUnc(alias)
    assert.notEqual(once, null, `${alias} should be a canonical UNC key`)
    assert.equal(canonicalWslUnc(once!), once, 'canonicalWslUnc is not idempotent')
  }
})

test('UNC aliases reuse the stored spelling and preserve case in Linux directories', t => {
  const key = '\\\\wsl.localhost\\Debian\\home\\Repo'
  const alias = '//wsl$/debian/home//Repo/'
  const other = key.replace('Repo', 'repo')
  workspaceStore(t, { [key]: { username: 'first' }, [other]: { username: 'other' } })
  assert.equal(getWorkspaceUsername(alias), 'first')
  setWorkspaceUsername(alias, 'second')
  assert.equal(getWorkspaceUsername(key), 'second')
  assert.deepEqual(listWorkspaceRecords(), [{ path: key, username: 'second' }, { path: other, username: 'other' }])
  assert.equal(unregisterWorkspace(alias), key)
  assert.equal(unregisterWorkspace(key), null)
  setWorkspaceUsername(key, 'third')
  setWorkspaceUsername(alias, undefined)
  assert.deepEqual(listWorkspaceKeys(), [other])
})

test('colliding UNC registrations stay visible until an exact record is removed', t => {
  const key = '\\\\wsl.localhost\\Debian\\repo'
  const other = key.replace('Debian', 'DEBIAN')
  const alias = '//wsl$/debian/repo'
  workspaceStore(t, { [key]: { username: 'first' }, [other]: { username: 'second' } })
  for (const path of [alias, key, other]) {
    assert.throws(() => getWorkspaceUsername(path), /duplicate UNC alias/)
    assert.throws(() => worktreeUsername(path + '/trees/topic'), /duplicate UNC alias/)
  }
  assert.throws(() => setWorkspaceUsername(alias, 'third'), /duplicate UNC alias/)
  assert.throws(() => setWorkspaceUsername(key, undefined), /duplicate UNC alias/)
  assert.throws(() => unregisterWorkspace(alias), /duplicate UNC alias/)
  assert.deepEqual(listWorkspaceKeys(), [key, other])
  assert.equal(unregisterWorkspace(other), other)
  assert.equal(getWorkspaceUsername(alias), 'first')
})

test('the most specific registered workspace wins, including a distribution root', t => {
  const file = workspaceStore(t)
  for (const reverse of [true, false]) {
    const entries = [['//wsl$/Ubuntu/', { username: 'one' }], ['//wsl$/ubuntu/App', { username: 'two' }]]
    writeFileSync(file, JSON.stringify(Object.fromEntries(reverse ? entries.reverse() : entries)))
    assert.equal(worktreeUsername('//wsl.localhost/UBUNTU/App/trees/review'), 'two')
    assert.equal(worktreeUsername('//wsl.localhost/ubuntu/Application'), 'one')
    assert.equal(worktreeUsername('//wsl.localhost/ubuntu/app/trees/review'), 'one')
  }
})
