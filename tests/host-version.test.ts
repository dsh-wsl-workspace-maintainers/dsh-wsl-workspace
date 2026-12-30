// #143 Desktop keeps its host in app.asar, outside the resolver's reach.
// Use real container bytes so an offset bug changes the delegation decision.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveCandidates, hostFamilyVersion, readArchiveMember } from '../src/host/host-version.ts'

const family = '@deepseek-ai/dsh-tools'
const member = `dsh/node_modules/${family}/package.json`
const manifest = (version: string | number, name = family) => JSON.stringify({ name, version })
const latest = '0.2.2-rc.5', stale = '0.2.1-rc.2'
const desktop = { platform: 'win32', electron: true }
const missing = () => { throw Object.assign(new Error('Cannot find package'), { code: 'ERR_MODULE_NOT_FOUND' }) }

function archive(path: string, members: Record<string, string>) {
  type Entry = Dir | { size: number, offset: string }
  type Dir = { files: Record<string, Entry> }
  const root: Dir = { files: {} }
  const payloads: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(members)) {
    const parts = name.split('/')
    const leaf = parts.pop()!
    let dir = root
    for (const part of parts) {
      const entry: Entry = dir.files[part] ??= { files: {} }
      if (!('files' in entry)) throw new Error(`expected directory at ${part}`)
      dir = entry
    }
    const bytes = Buffer.from(text)
    dir.files[leaf] = { size: bytes.length, offset: String(offset) }
    payloads.push(bytes)
    offset += bytes.length
  }
  // Four little-endian pickle fields, then JSON. Offsets start at the aligned data base.
  const json = Buffer.from(JSON.stringify(root))
  const header = Buffer.alloc(16 + Math.ceil(json.length / 4) * 4)
  header.writeUInt32LE(4)
  for (const field of [4, 8, 12]) header.writeUInt32LE(json.length, field)
  json.copy(header, 16)
  writeFileSync(path, Buffer.concat([header, ...payloads]))
  return path
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-wsl-host-version-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = (...parts: string[]) => join(dir, ...parts)
  function resources(text?: string | null, location = 'resources') {
    const folder = path(location)
    mkdirSync(folder, { recursive: true })
    const file = join(folder, 'app.asar')
    if (text === null) writeFileSync(file, 'not an archive')
    else if (text !== undefined) archive(file, { [member]: text })
    return folder
  }
  function profile(version: string) {
    const packageDir = path('node_modules', family)
    mkdirSync(packageDir, { recursive: true })
    writeFileSync(join(packageDir, 'package.json'), manifest(version))
    return () => join(packageDir, 'lib', 'index.js')
  }
  return { path, resources, profile, execPath: path('DeepSeek Harness.exe') }
}

test('readArchiveMember reads a member out of a real archive container', t => {
  const { path } = fixture(t)
  const file = archive(path('app.asar'), {
    [member]: manifest(latest),
    'dsh/node_modules/@deepseek-ai/dsh-tool-subagent/package.json': manifest(latest, '@deepseek-ai/dsh-tool-subagent'),
    'dsh/README.md': '# a file that is not a manifest\n',
  })
  assert.equal(JSON.parse(readArchiveMember(file, member)!).version, latest)
  assert.equal(readArchiveMember(file, 'dsh/README.md'), '# a file that is not a manifest\n')
  for (const absent of ['dsh/node_modules/nope/package.json', 'dsh/node_modules']) {
    assert.equal(readArchiveMember(file, absent), undefined, `no member bytes at ${absent}`)
  }
})

test('readArchiveMember survives a path that is not an archive at all', t => {
  const { path } = fixture(t)
  writeFileSync(path('not-an-archive.asar'), 'this is plainly not an asar container')
  for (const file of ['not-an-archive.asar', 'missing.asar']) assert.equal(readArchiveMember(path(file), member), undefined, file)
})

test('archiveCandidates derives the packaged host locations without duplicates', () => {
  const platform = 'win32'
  assert.deepEqual(archiveCandidates({ resourcesPath: '/app/resources', execPath: '/app/DeepSeek Harness.exe', platform }),
    [join('/app/resources', 'app.asar')], 'Electron and executable agree, so list the archive once')
  assert.deepEqual(archiveCandidates({ execPath: '/opt/app/DeepSeek Harness.exe', platform }),
    [join('/opt/app', 'resources', 'app.asar')])
  const contents = '/Applications/DeepSeek Harness.app/Contents'
  const mac = archiveCandidates({ execPath: contents + '/MacOS/DeepSeek Harness', platform: 'darwin' })
  assert.equal(mac[0], join(contents, 'MacOS', 'resources', 'app.asar'))
  assert.ok(mac.includes(join(contents, 'Resources', 'app.asar')), `missing macOS Resources in ${JSON.stringify(mac)}`)
  assert.deepEqual(archiveCandidates({}), [])
})

test('hostFamilyVersion reads a packaged host through its archive when nothing resolves', t => {
  const { resources, execPath } = fixture(t)
  assert.equal(hostFamilyVersion({ ...desktop, execPath, resourcesPath: resources(manifest(latest)), resolve: missing }), latest)
})

test('hostFamilyVersion prefers a resolved copy over the archive', t => {
  const { path, resources, profile } = fixture(t)
  const resolve = profile(stale)
  const version = hostFamilyVersion({ resolve, resourcesPath: resources(manifest(latest)), execPath: path('exe'), platform: 'win32' })
  assert.equal(version, stale, 'a resolvable on-disk closure wins outside Electron')
})

test('hostFamilyVersion prefers the Electron archive over a profile-local copy', t => {
  const { resources, profile, execPath } = fixture(t)
  const resolve = profile(stale)
  assert.equal(hostFamilyVersion({ ...desktop, execPath, resolve, resourcesPath: resources(manifest(latest)) }),
    latest, 'the running archive wins over a stale profile copy')
})

test('hostFamilyVersion fails closed when an Electron archive exists but is unreadable', t => {
  const { resources, profile, execPath } = fixture(t)
  const resolve = profile(latest)
  assert.equal(hostFamilyVersion({ ...desktop, execPath, resolve, resourcesPath: resources(null) }),
    undefined, 'the profile must never override an unreadable running archive')
})

test('hostFamilyVersion does not fall through a malformed authoritative Electron archive', t => {
  const { path, resources } = fixture(t)
  const resourcesPath = resources(null, 'bad-resources')
  resources(manifest(latest), join('app', 'resources'))
  assert.equal(hostFamilyVersion({ ...desktop, resourcesPath, execPath: path('app', 'DeepSeek Harness.exe') }),
    undefined, 'the first existing archive is authoritative even when malformed')
})

test('hostFamilyVersion falls back to resolve on Electron when no archive exists', t => {
  const { resources, profile, execPath } = fixture(t)
  assert.equal(hostFamilyVersion({ ...desktop, execPath, resolve: profile(latest), resourcesPath: resources() }), latest)
})

test('hostFamilyVersion returns undefined when neither strategy names the family', t => {
  const { path } = fixture(t)
  assert.equal(hostFamilyVersion({ resolve: missing, execPath: path('exe'), platform: 'win32' }),
    undefined, 'the probe must never guess a missing host')
})

test('hostFamilyVersion ignores a non-string archive version', t => {
  const { resources } = fixture(t)
  assert.equal(hostFamilyVersion({ resourcesPath: resources(manifest(123)), electron: true }), undefined)
})

test('hostFamilyVersion ignores an archive whose manifest names another package', t => {
  const { path, resources } = fixture(t)
  const resourcesPath = resources(manifest('9.9.9', '@deepseek-ai/dsh-something-else'))
  const resolve = () => { throw new Error('nope') }
  assert.equal(hostFamilyVersion({ resolve, resourcesPath, execPath: path('exe'), platform: 'win32' }),
    undefined, 'a different package cannot supply the family version')
})
