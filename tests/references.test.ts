import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hostPathForLinuxReference, toPosixSpelling } from '../src/shared/paths.ts'
import {
  distroOfWorkspace,
  fileAddressFor,
  isWslWorkspace,
  parseSessionFileAddress,
  rewriteReferenceAddress,
  sessionFileAddress,
  type ReferenceSession,
} from '../src/client/references.ts'

const UBUNTU = 'Ubuntu'
const DRIVE_CWD = 'D:\\AORUS\\Documents\\deepseek-harness\\default-workspace'
const UNC_CWD = '\\\\wsl.localhost\\Ubuntu\\root\\workspace\\memcache'
const ID = 'session-8f4b3e9e-b48c-4920-b9ac-c4b8b85f1501'

test('Linux references map drvfs to drives and other absolute paths through the distribution', () => {
  const translated: Array<[string, string | undefined, string | null]> = [
    ['/mnt/d/AORUS/Documents/pkg/package.json', undefined, 'D:\\AORUS\\Documents\\pkg\\package.json'],
    ['/mnt/c/Users/mille/a.txt', UBUNTU, 'C:\\Users\\mille\\a.txt'],
    ['/mnt/D/x', undefined, 'D:\\x'],
    ['/mnt/d', undefined, 'D:\\'],
    ['/root/workspace/memcache/VERSION', UBUNTU, '\\\\wsl.localhost\\Ubuntu\\root\\workspace\\memcache\\VERSION'],
    ['/etc/hosts', UBUNTU, '\\\\wsl.localhost\\Ubuntu\\etc\\hosts'],
    ['/home/mille/a b.txt', UBUNTU, '\\\\wsl.localhost\\Ubuntu\\home\\mille\\a b.txt'],
    ['/mnt/wsl/x', UBUNTU, '\\\\wsl.localhost\\Ubuntu\\mnt\\wsl\\x'],
    ['/root/x', undefined, null],
    ['/root/x', '', null],
    ['relative/x', UBUNTU, null],
    ['D:\\x', UBUNTU, null],
    ['', UBUNTU, null],
    ['//wsl.localhost/Ubuntu/root/x', UBUNTU, null],
  ]
  for (const [path, distro, expected] of translated) {
    assert.equal(hostPathForLinuxReference(path, distro), expected, path)
  }
})

test('session file addresses round-trip path shapes and refuse foreign or malformed scopes', () => {
  for (const path of [
    'relative/file.txt',
    'nested/dir/a b.txt',
    '/mnt/d/AORUS/pkg/package.json',
    '/root/workspace/memcache/VERSION',
    'D:/AORUS/pkg/package.json',
    '//wsl.localhost/Ubuntu/root/workspace/memcache/VERSION',
    '',
  ]) {
    const address = sessionFileAddress(ID, path)
    const parsed = parseSessionFileAddress(address)
    assert.notEqual(parsed, null, path)
    assert.equal(parsed?.sessionId, ID)
    assert.equal(parsed?.path, toPosixSpelling(path).replace(/^(?:\.\/)+/, ''))
    assert.equal(sessionFileAddress(ID, parsed?.path ?? ''), address)
  }
  for (const address of [
    '',
    'dsh-resource://note/session/1/x',
    'sidebar://guide',
    'dsh-resource://file/absolute/D:/x',
    'dsh-resource://file/session//x',
    `dsh-resource://file/session/${ID}/%E0%A4%A`,
  ]) assert.equal(parseSessionFileAddress(address), null, address)
  assert.deepEqual(parseSessionFileAddress(`dsh-resource://file/session/${ID}/`), { sessionId: ID, path: '' })
  assert.deepEqual(parseSessionFileAddress(sessionFileAddress(ID, 'a/b')), { sessionId: ID, path: 'a/b' })
  assert.deepEqual(parseSessionFileAddress(`${sessionFileAddress(ID, '/root/x')}?line=12#L12`), {
    sessionId: ID,
    path: '/root/x',
  })
})

test('file addresses stay workspace-relative and leave outside or unknown paths addressable', () => {
  const cases: Array<[string | undefined, string, string]> = [
    [DRIVE_CWD, 'D:\\AORUS\\Documents\\deepseek-harness\\default-workspace\\src\\a.ts', 'src/a.ts'],
    [UNC_CWD, '\\\\wsl.localhost\\Ubuntu\\root\\workspace\\memcache\\VERSION', 'VERSION'],
    [DRIVE_CWD, DRIVE_CWD, ''],
    [DRIVE_CWD, 'D:\\other\\a.ts', 'D:/other/a.ts'],
    [DRIVE_CWD, 'src/a.ts', 'src/a.ts'],
    [undefined, '/root/x', '/root/x'],
  ]
  for (const [cwd, path, expected] of cases) {
    assert.equal(fileAddressFor(ID, cwd, path), sessionFileAddress(ID, expected), path)
  }
})

test('reference rewriting translates drive and UNC workspaces to the file the model named', () => {
  const drive: ReferenceSession = { cwd: DRIVE_CWD, distro: UBUNTU }
  const unc: ReferenceSession = { cwd: UNC_CWD, distro: UBUNTU }
  const driveAddress = fileAddressFor(ID, DRIVE_CWD, '/mnt/d/AORUS/Documents/deepseek-harness/default-workspace/pkg/package.json')
  assert.equal(rewriteReferenceAddress(driveAddress, () => drive), sessionFileAddress(ID, 'pkg/package.json'))
  assert.equal(parseSessionFileAddress(rewriteReferenceAddress(driveAddress, () => drive))?.path, 'pkg/package.json')
  assert.equal(
    rewriteReferenceAddress(fileAddressFor(ID, UNC_CWD, '/root/workspace/memcache/VERSION'), () => unc),
    sessionFileAddress(ID, 'VERSION'),
  )
  assert.equal(
    rewriteReferenceAddress(fileAddressFor(ID, UNC_CWD, '/mnt/d/ProgramData/ws/.test-runs/probe.txt'), () => unc),
    sessionFileAddress(ID, 'D:/ProgramData/ws/.test-runs/probe.txt'),
  )
  assert.equal(
    rewriteReferenceAddress(fileAddressFor(ID, DRIVE_CWD, '/mnt/d/x.txt'), () => ({ cwd: DRIVE_CWD, distro: undefined })),
    sessionFileAddress(ID, 'D:/x.txt'),
  )
})

test('reference rewriting passes through unknown sessions and already host-readable addresses', () => {
  const session: ReferenceSession = { cwd: DRIVE_CWD, distro: UBUNTU }
  const unchanged: Array<[string, () => ReferenceSession | undefined]> = [
    [fileAddressFor(ID, DRIVE_CWD, '/mnt/d/x.txt'), () => undefined],
    [sessionFileAddress(ID, 'src/a.ts'), () => session],
    [fileAddressFor(ID, DRIVE_CWD, 'D:\\AORUS\\a.ts'), () => session],
    [fileAddressFor(ID, DRIVE_CWD, '/etc/hosts'), () => ({ cwd: DRIVE_CWD, distro: undefined })],
    ['sidebar://guide', () => session],
    ['dsh-resource://file/absolute/D:/x', () => session],
    ['not-an-address', () => session],
  ]
  for (const [address, lookup] of unchanged) assert.equal(rewriteReferenceAddress(address, lookup), address)
})

test('workspace classification and distribution lookup canonicalize drive keys and recognize UNC shares', () => {
  const driveKeys = new Set(['d:\\aorus\\documents\\deepseek-harness\\default-workspace'])
  const distros = new Map([['d:\\aorus\\documents\\deepseek-harness\\default-workspace', UBUNTU]])
  assert.equal(isWslWorkspace(DRIVE_CWD, driveKeys), true)
  assert.equal(isWslWorkspace('D:\\AORUS\\Documents\\deepseek-harness\\DEFAULT-WORKSPACE', driveKeys), true)
  assert.equal(isWslWorkspace(UNC_CWD, new Set()), true)
  assert.equal(isWslWorkspace('C:\\Users\\mille\\plain', driveKeys), false)
  assert.equal(distroOfWorkspace(DRIVE_CWD, distros), UBUNTU)
  assert.equal(distroOfWorkspace(UNC_CWD, new Map()), UBUNTU)
  assert.equal(distroOfWorkspace('C:\\Users\\mille\\plain', distros), undefined)
  assert.equal(distroOfWorkspace(DRIVE_CWD, new Map()), undefined)
})

test('the mirrored address grammar agrees with the package that owns it', async t => {
  let owner: {
    sessionFileAddress?(sessionId: string, path: string): string
    parseFileAddress?(address: string): { scope: string; sessionId?: string; path: string } | undefined
  }
  const specifier = '@deepseek-ai/dsh-util-workspace-path'
  try {
    owner = await import(specifier) as unknown as typeof owner
  } catch {
    t.skip('the optional owning package is not resolvable from this copy')
    return
  }
  if (typeof owner.sessionFileAddress !== 'function' || typeof owner.parseFileAddress !== 'function') {
    t.skip('this host release exports no address grammar')
    return
  }
  const build = owner.sessionFileAddress
  const parse = owner.parseFileAddress
  for (const path of [
    'relative/file.txt',
    'nested/dir/a b.txt',
    '/mnt/d/AORUS/pkg/package.json',
    '/root/workspace/memcache/VERSION',
    'D:/AORUS/pkg/package.json',
    '//wsl.localhost/Ubuntu/root/workspace/memcache/VERSION',
    'a:b/c:d',
    'unicode/文件.txt',
  ]) {
    assert.equal(sessionFileAddress(ID, path), build(ID, path), `encode ${path}`)
    assert.deepEqual(parseSessionFileAddress(sessionFileAddress(ID, path)), {
      sessionId: ID,
      path: parse(build(ID, path))?.path ?? '',
    }, `decode ${path}`)
  }
})
