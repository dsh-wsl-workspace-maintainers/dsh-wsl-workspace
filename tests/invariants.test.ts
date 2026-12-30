/**
 * Cross-shape invariants that do not belong to one report: a defect in a neighbouring spelling,
 * nesting depth or wiring call must redden these too, without a test naming the ticket it came from.
 *
 * All cases here run in the pure-node bucket (`test:unit`) and touch no host package and no real home.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import {
  canonicalWslUnc, getWindowsWorkspace, getWorkspaceUsername, listWorkspaceKeys, listWorkspaceRecords,
  registerWindowsWorkspace, setWorkspaceUsername, unregisterWorkspace, worktreeUsername,
} from '../src/shared/wsl-credentials.ts'
import { canonicalWindowsPath } from '../src/shared/paths.ts'
import { group, row } from './support/preset-source.ts'
import { workspaceStore } from './support/workspace-store.ts'
import { transformPresetForWsl, withoutSubagentDelegation } from '../src/host/variants.ts'

test('[invariant] every registered key shape round-trips through removal by any equivalent spelling', t => {
  workspaceStore(t)
  // Drive workspaces accept several spellings of the same directory; removal may be called with a
  // spelling that differs from the one registration normalised into the store key.
  const driveAliases = ['D:\\Projects\\Demo', 'd:/projects/demo', 'D://Projects/Demo', 'D:/\\/Projects/Demo', 'D:\\PROJECTS\\DEMO\\'] as const
  for (const writeSpelling of driveAliases) {
    for (const removeSpelling of driveAliases) {
      registerWindowsWorkspace(writeSpelling, 'Ubuntu', undefined)
      const expected = canonicalWindowsPath(writeSpelling)
      assert.deepEqual(listWorkspaceKeys(), [expected])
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

test('legacy drive keys remain usable without discarding conflicting registrations', t => {
  const file = workspaceStore(t)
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

test('[invariant] removing one workspace never removes another or throws on an unknown path', t => {
  workspaceStore(t)
  registerWindowsWorkspace('C:\\one', 'Ubuntu', undefined)
  setWorkspaceUsername('\\\\wsl.localhost\\Debian\\srv\\two', 'dev')
  assert.equal(unregisterWorkspace('C:\\never-registered'), null)
  assert.equal(unregisterWorkspace('relative\\not-a-key'), null)
  assert.equal(listWorkspaceKeys().length, 2)
  assert.notEqual(unregisterWorkspace('C:\\one'), null)
  assert.deepEqual(listWorkspaceKeys(), ['\\\\wsl.localhost\\Debian\\srv\\two'])
})

const SUBAGENT_PACKAGE = '@deepseek-ai/dsh-tool-subagent'

// Walk config arrays and objects just as the two checks require. A group
// can be marked by its flag or by name alone. Keep duplicate ids visible.
type Entry = { id?: unknown; name?: unknown; group?: unknown; config?: unknown }
function* entries(node: unknown, nested = false): Generator<Entry & { bystander: boolean }> {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) yield* entries(child, nested)
    return
  }
  const entry = node as Entry
  const isGroup = entry.group === true || entry.name === 'cordis:group'
  yield { id: entry.id, name: entry.name, bystander: nested && !isGroup && entry.name !== SUBAGENT_PACKAGE }
  yield* entries(entry.config, nested || isGroup)
}

test('[invariant] delegation filtering removes nested mounts without orphaning group bystanders or eating data', () => {
  // Bystanders declare a dependency on the service the delegation rows provide; keeping them while
  // dropping only the delegation rows is the half-drop that tears down the whole composition.
  const bystander = (id: string) => ({ id, name: `@deepseek-ai/${id}`, config: { service: 'subagents' } })
  const mount = (id: string) => ({ id, name: SUBAGENT_PACKAGE })
  const named = (id: string, ...config: object[]) => ({ id, name: 'cordis:group', config })
  const flagged = (id: string, ...rows: object[]) => ({ ...named(id, ...rows), group: true })
  const shapes = {
    'top-level': mount('top-subagent'),
    'one group (flag)': flagged('g1', bystander('dsh-workflow-ptc'), mount('s1'), bystander('dsh-tool-subagent-control')),
    'one group (name only)': named('g2', mount('s2'), bystander('dsh-tool-workflow')),
    'two levels deep': flagged('outer', bystander('outer-sibling'), named('inner', mount('s3'), bystander('inner-sibling'))),
  }
  for (const [label, row] of Object.entries(shapes)) {
    const ordinary = { id: `ordinary-${label}`, name: '@me/ordinary', config: { note: `mentions ${SUBAGENT_PACKAGE} as text` } }
    const original = new Set([...entries(row)].filter(e => e.bystander && typeof e.id === 'string').map(e => e.id))
    const out = withoutSubagentDelegation([ordinary, row])
    const result = [...entries(out)]
    assert.equal(result.filter(e => e.name === SUBAGENT_PACKAGE).length, 0, `${label}: a live delegation mount survived filtering`)
    assert.ok(out.some(entry => (entry as { id?: string }).id === ordinary.id), `${label}: ordinary entry was removed`)

    // Any surviving bystander must sit inside the complete original group, never alone.
    const kept = result.filter(e => e.name !== SUBAGENT_PACKAGE && original.has(e.id))
    const ids = new Set(kept.map(e => e.id))
    assert.ok(!kept.length || (kept.length === original.size && ids.size === original.size && kept.every(e => e.bystander)),
      label + ': partial group survived (kept ' + kept.length + ' of ' + original.size + ' bystanders): ' + [...ids].join(', '))
  }
})

test('[invariant] the text composition channel and parsed filter agree on nested groups and quoted names', () => {
  const shell = 'D:/plugin/lib/shell.js'
  const fsPath = 'D:/plugin/lib/fs.js'
  const nested = row('"tool-subagent"', '', 'tool-subagent') + '\n' + row('tool-workflow')
  const source = group('delegation', '', nested) + "\n- id: keep-me\n  name: '@me/ordinary'\n"
  const out = transformPresetForWsl(source, shell, fsPath, undefined, undefined, undefined, undefined, {
    dropSubagentDelegation: true,
  })
  assert.ok(out.includes('- id: keep-me'), 'adjacent ordinary row was lost')
  assert.ok(!out.includes('- id: delegation') && !out.includes(`name: '${SUBAGENT_PACKAGE}'`),
    'nested delegation group survived the text channel')
})

test('[invariant] path canonicalisers are idempotent and fold drive case to one key', () => {
  const drives = ['D:\\Proj\\Sub\\', 'd:/proj/sub', 'D:\\PROJ\\SUB']
  const shares = ['\\\\wsl.localhost\\Ubuntu\\home\\u\\proj', '//wsl.localhost/Ubuntu/home/u/proj/', '\\\\wsl$\\Ubuntu\\home\\u\\proj']
  for (const [canonical, aliases, kind] of [
    [canonicalWindowsPath, drives, 'drive path'], [canonicalWslUnc, shares, 'UNC key'],
  ] as const) {
    for (const alias of aliases) {
      const once = canonical(alias)
      assert.notEqual(once, null, alias + ' should be a canonical ' + kind)
      assert.equal(canonical(once!), once, canonical.name + ' is not idempotent')
    }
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
