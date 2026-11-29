import { test } from 'node:test'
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
const unc = { cwd: '\\\\wsl.localhost\\Ubuntu\\home\\alice\\project', distro: 'Ubuntu' }
const drive = { cwd: 'D:\\Work\\project', distro: 'Ubuntu' }

test('session addresses preserve encoded names, queries and fragments', () => {
  const address = sessionFileAddress('session / one', '/home/alice/项目 #1.txt')
  assert.equal(address, 'dsh-resource://file/session/session%20%2F%20one//home/alice/%E9%A1%B9%E7%9B%AE%20%231.txt')
  assert.deepEqual(parseSessionFileAddress(`${address}?line=4#preview`), {
    sessionId: 'session / one', path: '/home/alice/项目 #1.txt',
  })
})

// @risk S-CLIENT/reference-translation rep=shape:reference role=assert
test('UNC and drive sessions translate in-distribution references without escaping the workspace', () => {
  assert.equal(fileAddressFor(SESSION, unc.cwd, './src/index.ts'), 'dsh-resource://file/session/session-1/src/index.ts')
  assert.equal(rewriteReferenceAddress(sessionFileAddress(SESSION, '/home/alice/project/src/index.ts'), () => unc),
    'dsh-resource://file/session/session-1/src/index.ts')
  assert.equal(rewriteReferenceAddress(sessionFileAddress(SESSION, '/mnt/d/Work/project/package.json'), () => drive),
    'dsh-resource://file/session/session-1/package.json')
  assert.equal(rewriteReferenceAddress(sessionFileAddress(SESSION, '/etc/hosts'), () => drive),
    'dsh-resource://file/session/session-1///wsl.localhost/Ubuntu/etc/hosts')
})

test('unknown sessions, malformed addresses and non-reproducible encodings pass through', () => {
  const lookup = session => session === SESSION ? unc : undefined
  for (const address of [
    sessionFileAddress('other', '/mnt/d/x.txt'),
    'dsh-resource://file/workspace/session-1/etc/hosts',
    'dsh-resource://file/session/session-1/%E0%A4%A',
    'dsh-resource://file/session/session-1/%2fetc%2fhosts',
    'not an address',
  ]) assert.equal(rewriteReferenceAddress(address, lookup), address)
})

test('workspace classification resolves UNC and canonical drive registrations', () => {
  const distros = new Map([['d:\\work\\project', 'Ubuntu']])
  const paths = new Set(distros.keys())
  assert.equal(distroOfWorkspace('\\\\wsl.localhost\\Debian\\home\\alice', distros), 'Debian')
  assert.equal(distroOfWorkspace('D:\\Work\\PROJECT\\', distros), 'Ubuntu')
  assert.equal(isWslWorkspace('\\\\wsl$\\Debian\\home\\alice', paths), true)
  assert.equal(isWslWorkspace('D:\\Work\\PROJECT', paths), true)
  assert.equal(isWslWorkspace('/home/alice', paths), false)
})
