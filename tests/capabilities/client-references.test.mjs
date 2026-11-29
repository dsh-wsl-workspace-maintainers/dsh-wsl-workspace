import test from 'node:test'
import assert from 'node:assert/strict'
import {
  distroOfWorkspace,
  fileAddressFor,
  isWslWorkspace,
  parseSessionFileAddress,
  rewriteReferenceAddress,
  sessionFileAddress,
} from '../../src/client/references.ts'

const SESSION = 'session-1'
const uncSession = {
  cwd: '\\\\wsl.localhost\\Ubuntu-24.04\\home\\alice\\project',
  distro: 'Ubuntu-24.04',
}
const driveSession = {
  cwd: 'D:\\Work\\project',
  distro: 'Ubuntu-24.04',
}
const lookup = session => session === SESSION ? uncSession : undefined

test('session file addresses preserve encoded names and parse queries and fragments', () => {
  const address = sessionFileAddress('session / one', '/home/alice/项目 #1.txt')
  assert.equal(
    address,
    'dsh-resource://file/session/session%20%2F%20one//home/alice/%E9%A1%B9%E7%9B%AE%20%231.txt',
  )
  assert.deepEqual(parseSessionFileAddress(`${address}?line=4#preview`), {
    sessionId: 'session / one',
    path: '/home/alice/项目 #1.txt',
  })
})

test('address construction keeps workspace-relative paths relative and root paths empty', () => {
  assert.equal(fileAddressFor(SESSION, uncSession.cwd, './src/index.ts'),
    'dsh-resource://file/session/session-1/src/index.ts')
  assert.equal(fileAddressFor(SESSION, uncSession.cwd, '\\\\wsl.localhost\\Ubuntu-24.04\\home\\alice\\project\\VERSION'),
    'dsh-resource://file/session/session-1/VERSION')
  assert.equal(fileAddressFor(SESSION, uncSession.cwd, uncSession.cwd),
    'dsh-resource://file/session/session-1/')
})

test('UNC workspaces translate Linux paths through either WSL UNC spelling', () => {
  const spellings = [
    { cwd: '\\\\wsl.localhost\\Ubuntu\\home\\alice', expected: 'dsh-resource://file/session/session-1/src/index.ts' },
    { cwd: '\\\\wsl$\\Ubuntu\\home\\alice', expected: 'dsh-resource://file/session/session-1///wsl.localhost/Ubuntu/home/alice/src/index.ts' },
    { cwd: '//wsl.localhost/Ubuntu/home/alice', expected: 'dsh-resource://file/session/session-1/src/index.ts' },
  ]
  for (const { cwd, expected } of spellings) {
    const session = { cwd, distro: 'Ubuntu' }
    const input = sessionFileAddress(SESSION, '/home/alice/src/index.ts')
    assert.equal(rewriteReferenceAddress(input, () => session), expected, cwd)
  }
})

test('drive workspaces translate drive mounts and in-distribution references', () => {
  const sessionOf = () => driveSession
  assert.equal(
    rewriteReferenceAddress(sessionFileAddress(SESSION, '/mnt/d/Work/project/package.json'), sessionOf),
    'dsh-resource://file/session/session-1/package.json',
  )
  assert.equal(
    rewriteReferenceAddress(sessionFileAddress(SESSION, '/mnt/e/archive.zip'), sessionOf),
    'dsh-resource://file/session/session-1/E:/archive.zip',
  )
  assert.equal(
    rewriteReferenceAddress(sessionFileAddress(SESSION, '/etc/hosts'), sessionOf),
    'dsh-resource://file/session/session-1///wsl.localhost/Ubuntu-24.04/etc/hosts',
  )
})

test('unknown distribution leaves in-distribution references untouched', () => {
  const address = sessionFileAddress(SESSION, '/etc/hosts')
  assert.equal(rewriteReferenceAddress(address, () => ({ cwd: 'D:\\Work', distro: undefined })), address)
})

test('relative, already absolute, and URL addresses pass through unchanged', () => {
  const addresses = [
    sessionFileAddress(SESSION, './README.md'),
    sessionFileAddress(SESSION, 'C:\\Temp\\report.txt'),
    sessionFileAddress(SESSION, 'https://example.com/a.txt'),
    'file:///C:/Temp/report.txt',
    'https://example.com/dsh-resource://file/session/session-1/etc/hosts',
  ]
  for (const address of addresses) {
    assert.equal(rewriteReferenceAddress(address, lookup), address)
  }
})

test('unknown sessions and non-session scopes are pass-throughs', () => {
  for (const address of [
    sessionFileAddress('other', '/mnt/d/x.txt'),
    'dsh-resource://file/workspace/session-1/etc/hosts',
    'dsh-resource://file/session-1',
  ]) {
    assert.equal(rewriteReferenceAddress(address, lookup), address)
  }
})

test('empty and malformed addresses are rejected or preserved without throwing', () => {
  const malformed = [
    '',
    'not an address',
    'dsh-resource://file/',
    'dsh-resource://file/session//x',
    'dsh-resource://file/session/session-1/%E0%A4%A',
  ]
  for (const address of malformed) {
    assert.equal(parseSessionFileAddress(address), null, address)
    assert.equal(rewriteReferenceAddress(address, lookup), address, address)
  }
})

test('an address encoding the module cannot reproduce is preserved', () => {
  const address = 'dsh-resource://file/session/session-1/%2fetc%2fhosts'
  assert.equal(rewriteReferenceAddress(address, lookup), address)
})

test('workspace classification resolves UNC and canonical drive registrations', () => {
  const distros = new Map([['d:\\work\\project', 'Ubuntu']])
  const paths = new Set(distros.keys())
  assert.equal(distroOfWorkspace('\\\\wsl.localhost\\Debian\\home\\alice', distros), 'Debian')
  assert.equal(distroOfWorkspace('D:\\Work\\PROJECT\\', distros), 'Ubuntu')
  assert.equal(distroOfWorkspace('D:\\Other', distros), undefined)
  assert.equal(isWslWorkspace('\\\\wsl$\\Debian\\home\\alice', paths), true)
  assert.equal(isWslWorkspace('D:\\Work\\PROJECT', paths), true)
  assert.equal(isWslWorkspace('D:\\Other', paths), false)
  assert.equal(isWslWorkspace('/home/alice', paths), false)
})
