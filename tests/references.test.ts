// #49: a POSIX absolute path can be root-relative on Windows. Pin the
// translation independently from the session address handed to the Sidebar.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { hostPathForLinuxReference as hostPath, toPosixSpelling } from '../src/shared/paths.ts'
import {
  distroOfWorkspace, fileAddressFor, isWslWorkspace, mountReferenceNavigation, parseSessionFileAddress,
  referenceCoordinate, referenceSourceWorld, rewriteReferenceAddress, sessionFileAddress, type ReferenceSession,
} from '../src/client/references.ts'

const UBUNTU = 'Ubuntu'
const DRIVE_CWD = 'D:\\AORUS\\Documents\\deepseek-harness\\default-workspace'
const UNC_CWD = '\\\\wsl.localhost\\Ubuntu\\root\\workspace\\memcache'
const id = 'session-1'
const drive: ReferenceSession = { cwd: DRIVE_CWD, distro: UBUNTU }
const unknownDrive: ReferenceSession = { cwd: DRIVE_CWD, distro: undefined }
const address = (path: string) => sessionFileAddress(id, path)
const onDrive = (path: string) => fileAddressFor(id, DRIVE_CWD, path)

test('hostPathForLinuxReference maps a drvfs mount back to its drive', () => {
  for (const [path, distro, expected] of [
    ['/mnt/d/AORUS/Documents/pkg/package.json', undefined, 'D:\\AORUS\\Documents\\pkg\\package.json'],
    ['/mnt/c/Users/mille/a.txt', UBUNTU, 'C:\\Users\\mille\\a.txt'],
    ['/mnt/D/x', undefined, 'D:\\x'], ['/mnt/d', undefined, 'D:\\'],
  ] as const) assert.equal(hostPath(path, distro), expected, path)
})

test('hostPathForLinuxReference routes anything else through the distribution share', () => {
  for (const [path, expected] of [
    ['/root/workspace/memcache/VERSION', UNC_CWD + '\\VERSION'],
    ['/etc/hosts', '\\\\wsl.localhost\\Ubuntu\\etc\\hosts'],
    ['/home/mille/a b.txt', '\\\\wsl.localhost\\Ubuntu\\home\\mille\\a b.txt'],
  ] as const) assert.equal(hostPath(path, UBUNTU), expected, path)
})

test('hostPathForLinuxReference leaves what it cannot translate alone', () => {
  for (const distro of [undefined, '']) assert.equal(hostPath('/root/x', distro), null)
  for (const path of ['relative/x', 'D:\\x', '', '//wsl.localhost/Ubuntu/root/x']) {
    assert.equal(hostPath(path, UBUNTU), null, path)
  }
  // Only a single drive letter denotes drvfs.
  assert.equal(hostPath('/mnt/wsl/x', UBUNTU), '\\\\wsl.localhost\\Ubuntu\\mnt\\wsl\\x')
})

const grammarId = 'session-8f4b3e9e-b48c-4920-b9ac-c4b8b85f1501'
const paths = [
  'relative/file.txt', 'nested/dir/a b.txt', '/mnt/d/AORUS/pkg/package.json', '/root/workspace/memcache/VERSION',
  'D:/AORUS/pkg/package.json', '//wsl.localhost/Ubuntu/root/workspace/memcache/VERSION',
]
test('the address grammar round-trips every path shape a reference carries', () => {
  const id = grammarId
  for (const path of [...paths, '']) {
    const address = sessionFileAddress(id, path)
    const parsed = parseSessionFileAddress(address)
    assert.notEqual(parsed, null, `${path} must parse`)
    assert.equal(parsed?.sessionId, id)
    assert.equal(parsed?.path, toPosixSpelling(path).replace(/^(?:\.\/)+/, ''))
    // The rebuild-check the rewrite relies on: our own encoder reproduces it.
    assert.equal(sessionFileAddress(id, parsed?.path ?? ''), address)
  }
})

test('parseSessionFileAddress refuses what this hook must not touch', () => {
  const root = 'dsh-resource://file/session/'
  for (const other of [
    '', 'dsh-resource://note/session/1/x', 'sidebar://guide', 'dsh-resource://file/absolute/D:/x',
    root + '/x', root + id + '/%E0%A4%A',
  ]) assert.equal(parseSessionFileAddress(other), null, other)
  // An empty path is a workspace root, not a missing session.
  assert.deepEqual(parseSessionFileAddress(root + id + '/'), { sessionId: id, path: '' })
  assert.deepEqual(parseSessionFileAddress(address('a/b')), { sessionId: id, path: 'a/b' })
})

test('parseSessionFileAddress ignores a query or fragment suffix', () => {
  assert.deepEqual(parseSessionFileAddress(address('/root/x') + '?line=12#L12'), { sessionId: id, path: '/root/x' })
})

test('fileAddressFor keeps the absolute location even inside the current workspace', () => {
  for (const [cwd, path, expected] of [
    [DRIVE_CWD, DRIVE_CWD + '\\src\\a.ts', DRIVE_CWD + '/src/a.ts'],
    [UNC_CWD, UNC_CWD + '\\VERSION', UNC_CWD + '/VERSION'],
    [DRIVE_CWD, DRIVE_CWD, DRIVE_CWD], [DRIVE_CWD, 'D:\\other\\a.ts', 'D:/other/a.ts'],
    [DRIVE_CWD, 'src/a.ts', DRIVE_CWD + '/src/a.ts'], [DRIVE_CWD, './src/a.ts', DRIVE_CWD + '/src/a.ts'],
    [undefined, './src/a.ts', 'src/a.ts'], [undefined, '/root/x', '/root/x'],
  ] as const) assert.equal(fileAddressFor(id, cwd, path), address(expected), path)
})

test('rewriteReferenceAddress fixes the issue’s primary case: a drive workspace', () => {
  const input = onDrive('/mnt/d/AORUS/Documents/deepseek-harness/default-workspace/pkg/package.json')
  const rewritten = rewriteReferenceAddress(input, () => drive)
  assert.equal(rewritten, address(DRIVE_CWD + '/pkg/package.json'))
  assert.equal(parseSessionFileAddress(rewritten)?.path, 'D:/AORUS/Documents/deepseek-harness/default-workspace/pkg/package.json')
})

test('rewriteReferenceAddress fixes the issue’s UNC case and keeps working ones intact', () => {
  const session = { cwd: UNC_CWD, distro: UBUNTU }
  const rewrite = (path: string) => rewriteReferenceAddress(fileAddressFor(id, UNC_CWD, path), () => session)
  assert.equal(rewrite('/root/workspace/memcache/VERSION'), address(UNC_CWD + '/VERSION'))
  // 9P refuses drvfs rebased under the distribution share.
  assert.equal(rewrite('/mnt/d/ProgramData/ws/.test-runs/probe.txt'), address('D:/ProgramData/ws/.test-runs/probe.txt'))
})

test('rewriteReferenceAddress leaves a reference alone when it cannot be sure', () => {
  const unchanged = (input: string, session: ReferenceSession | undefined) =>
    assert.equal(rewriteReferenceAddress(input, () => session), input, input)
  unchanged(onDrive('/mnt/d/x.txt'), undefined)
  unchanged(address('src/a.ts'), drive)
  unchanged(onDrive('D:\\AORUS\\a.ts'), drive)
  unchanged(onDrive('/etc/hosts'), unknownDrive)
  for (const other of ['sidebar://guide', 'dsh-resource://file/absolute/D:/x', 'not-an-address']) unchanged(other, drive)
})

test('a drvfs path is translated even when the distribution is unknown', () => {
  assert.equal(rewriteReferenceAddress(onDrive('/mnt/d/x.txt'), () => unknownDrive), address('D:/x.txt'))
})

test('workspace classification and distribution lookup use the canonical drive key', () => {
  const driveKeys = new Set(['d:\\aorus\\documents\\deepseek-harness\\default-workspace'])
  const distros = new Map([['d:\\aorus\\documents\\deepseek-harness\\default-workspace', UBUNTU]])
  assert.equal(isWslWorkspace('D:\\AORUS\\Documents\\deepseek-harness\\DEFAULT-WORKSPACE', driveKeys), true)
  assert.equal(isWslWorkspace(UNC_CWD, new Set()), true)
  assert.equal(isWslWorkspace('C:\\Users\\mille\\plain', driveKeys), false)
  for (const cwd of [DRIVE_CWD, DRIVE_CWD.replace('D:', 'D:/')]) {
    assert.equal(distroOfWorkspace(cwd, distros), UBUNTU)
    assert.equal(isWslWorkspace(cwd, driveKeys), true)
  }
  assert.equal(distroOfWorkspace(UNC_CWD, new Map()), UBUNTU)
  assert.equal(distroOfWorkspace('C:\\Users\\mille\\plain', distros), undefined)
  assert.equal(distroOfWorkspace(DRIVE_CWD, new Map()), undefined)
})

// The client mirrors the host grammar because six older releases lack the
// exports. Use an indirect import so the optional owner stays optional in tsc.
test('the mirrored address grammar agrees with the package that owns it', async (t) => {
  let owner: {
    fileAddressFor?(sessionId: string, cwd: string, path: string): string
    sessionFileAddress?(sessionId: string, path: string): string
    parseFileAddress?(address: string): { scope: string; sessionId?: string; path: string } | undefined
  }
  const specifier = '@deepseek-ai/dsh-util-workspace-path'
  try {
    owner = await import(specifier) as unknown as typeof owner
  } catch {
    t.skip('@deepseek-ai/dsh-util-workspace-path is not resolvable from this copy: the client bundle inlines the mirror, and only a checkout with the harness packages installed can cross-check it')
    return
  }
  if (typeof owner.sessionFileAddress !== 'function' || typeof owner.parseFileAddress !== 'function') {
    t.skip('this release\'s copy exports no address grammar: it arrived with the document preview in 0.1.5-rc.1, and the releases that have no preview have no file addresses to translate')
    return
  }
  if (owner.fileAddressFor) {
    for (const cwd of [UNC_CWD, DRIVE_CWD]) {
      const file = cwd + '/nested/a #1.md'
      assert.equal(fileAddressFor('s', cwd, file), owner.fileAddressFor('s', cwd, file))
      assert.equal(fileAddressFor('s', cwd, './nested/a #1.md'), owner.fileAddressFor('s', cwd, './nested/a #1.md'))
    }
  }
  const build = owner.sessionFileAddress
  const parse = owner.parseFileAddress
  const id = grammarId
  for (const path of [...paths, 'a:b/c:d', 'unicode/文件.txt']) {
    assert.equal(sessionFileAddress(id, path), build(id, path), `encode ${path}`)
    assert.deepEqual(
      parseSessionFileAddress(sessionFileAddress(id, path)),
      { sessionId: id, path: parse(build(id, path))?.path ?? '' },
      `decode ${path}`,
    )
  }
})

test('rewriting retains navigation suffixes and encoded special filename characters', () => {
  const name = '目录/a b#%?.md'
  const suffix = '?line=12&column=3#L12'
  const address = sessionFileAddress('source #1', `/mnt/d/projects/demo/${name}`) + suffix
  assert.equal(rewriteReferenceAddress(address, () => ({ cwd: 'D:/projects/demo', distro: undefined })),
    sessionFileAddress('source #1', 'D:/projects/demo/' + name) + suffix)
})

test('nonstandard mounts are never mistaken for drives and native spellings are untouched', () => {
  const known = () => ({ cwd: 'D:/projects/demo', distro: 'Debian' })
  const unknown = () => ({ cwd: 'D:/projects/demo', distro: undefined })
  for (const path of ['/media/d/report.md', '/mnt/data/report.md', '/mnt/dd/report.md', '/home/user/report.md', '/root/report.md']) {
    const address = sessionFileAddress('source', path)
    assert.equal(rewriteReferenceAddress(address, unknown), address)
    assert.equal(rewriteReferenceAddress(address, known), sessionFileAddress('source', `//wsl.localhost/Debian${path}`))
  }
  for (const path of ['relative/a b#%?.md', 'D:/projects/demo/report.md', '//server/share/report.md', '//wsl$/Ubuntu/home/a.md']) {
    const address = sessionFileAddress('source', path)
    assert.equal(rewriteReferenceAddress(address, known), address)
  }
})

test('repeated mounting retires previous hooks, including later chains, without duplicate lookup', () => {
  const calls: unknown[][] = []
  let lookups = 0
  const sessionOf = () => { lookups++; return { cwd: 'D:/projects/demo', distro: undefined } }
  const originalOpen = (address: string, options?: unknown) => { calls.push([address, options]) }
  const originalIn = (id: string, address: string, options?: unknown) => { calls.push([id, address, options]) }
  const controller = { openResource: originalOpen, openResourceIn: originalIn }
  const first = mountReferenceNavigation(controller, sessionOf)
  const previousIn = controller.openResourceIn
  const laterIn = (id: string, address: string, options?: unknown) => previousIn(id, address, options)
  controller.openResourceIn = laterIn
  const second = mountReferenceNavigation(controller, sessionOf)
  first() // a stale disposer must not remove the newer installation
  const address = sessionFileAddress('source', '/mnt/d/projects/demo/report.md')
  const options = { params: { line: 2 }, revealIfOpened: true }
  controller.openResource(address, options)
  controller.openResourceIn('target', address, options)
  assert.equal(lookups, 2)
  assert.deepEqual(calls, [[sessionFileAddress('source', 'D:/projects/demo/report.md'), options], ['target', sessionFileAddress('source', 'D:/projects/demo/report.md'), options]])
  second()
  second() // disposal is idempotent
  assert.equal(controller.openResource, originalOpen)
  assert.equal(controller.openResourceIn, laterIn)
  controller.openResourceIn('target', address)
  assert.equal(lookups, 2, 'a wrapper retained by another component is inert')
  assert.equal(calls.at(-1)?.[1], address)
})

test('async internal translation keeps encoded identity, navigation, and metadata/content coordinate', async () => {
  const calls: string[] = []
  const source = { cwd: 'D:/projects/demo', distro: undefined }
  const controller = {
    openResource(address: string) { calls.push(address) },
    openResourceIn(_id: string, address: string) { calls.push(address) },
  }
  const id = 'source #1'
  const path = '/root/目录/a b#%?.md'
  const suffix = '?line=12&column=2#L12'
  const address = sessionFileAddress(id, path) + suffix
  const dispose = mountReferenceNavigation(controller, () => source, async sessionId => {
    assert.equal(sessionId, id)
    return { ...source, distro: 'Ubuntu-20.04' }
  })
  controller.openResource(address)
  controller.openResourceIn('visible-other-session', address)
  await new Promise(resolve => setImmediate(resolve))
  const expected = sessionFileAddress(id, `//wsl.localhost/Ubuntu-20.04${path}`) + suffix
  assert.deepEqual(calls, [expected, expected])
  // The metadata provider and document reader both decode this exact pair.
  assert.deepEqual(calls.map(parseSessionFileAddress), [
    { sessionId: id, path: `//wsl.localhost/Ubuntu-20.04${path}` },
    { sessionId: id, path: `//wsl.localhost/Ubuntu-20.04${path}` },
  ])
  dispose()
})

// #142: only an unready roster falls back to the prefix. With no preset,
// registration decides. An unhealthy variant must stay native.
function world(preset: string | undefined, rosterReady: boolean, registered = true) {
  const variants = new Set(rosterReady ? ['wsl-standard', 'wsl-code', 'wsl-minimal'] : [])
  return referenceSourceWorld({ preset, rosterReady, variants, legacyPresetId: 'wsl', registered })
}

test('an unready roster does not demote a wsl-* session to native', () => {
  assert.equal(world('wsl-standard', false), 'wsl')
  assert.equal(world('standard', false), 'native')
})

test('a ready roster decides by health, and the legacy id still counts', () => {
  assert.equal(world('wsl-standard', true), 'wsl')
  assert.equal(world('wsl-broken', true), 'native')
  assert.equal(world('wsl', true), 'wsl')
  assert.equal(world(undefined, true), 'wsl')
  assert.equal(world(undefined, true, false), 'native')
})

test('reading another distribution does not rebind the session (source-level lock)', () => {
  // Observing a user-supplied UNC would permanently mark an Ubuntu session
  // ambiguous after a Debian read. Observe the provider's own selector only.
  const source = readFileSync(new URL('../src/fs.ts', import.meta.url), 'utf8')
  const body = /private translate\(path: string, cwd\?: string\): Translated \{([\s\S]*?)\n  \}/.exec(source)?.[1]
  assert.ok(body !== undefined, 'WslFileSystem.translate must exist for the lock to mean anything')
  // The observation must come from the provider's own selector, not from the path argument.
  assert.ok(/observeReferenceDistro\(this\.distroFor\(/.test(body),
    'translate() must record THIS provider\'s selected distribution (this.distroFor(...))')
  assert.ok(!/parseWslUnc\(|windowsToMntPath\(/.test(body),
    'translate() must not read a distribution out of the caller-supplied path again')
})

test('an unknown binding uses the workspace distro, and a plain Windows workspace refuses', () => {
  for (const [binding, workspaceDistro, expected] of [
    [{ status: 'unknown' }, UBUNTU, { kind: 'use', distro: UBUNTU, stage: 'binding-unknown-workspace-distro' }],
    [{ status: 'unknown' }, undefined, { kind: 'refuse', stage: 'binding-unknown' }],
    [{ status: 'ambiguous' }, UBUNTU, { kind: 'refuse', stage: 'binding-ambiguous' }],
    [{ status: 'bound', distro: 'Debian' }, UBUNTU, { kind: 'use', distro: 'Debian', stage: 'binding-ready' }],
    [undefined, UBUNTU, { kind: 'use', distro: UBUNTU, stage: 'legacy-host-workspace-distro' }],
    [undefined, undefined, { kind: 'refuse', stage: 'binding-unavailable' }],
  ] as const) {
    assert.deepEqual(referenceCoordinate({ binding, workspaceDistro }), expected, expected.stage)
  }
})
