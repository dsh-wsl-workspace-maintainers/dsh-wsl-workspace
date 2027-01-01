import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { gzipSync, gunzipSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runNpm } from '../scripts/run-npm.mjs'
import { checkDependencies, checkVersions, inspectPack, replayStatus, versionEdits } from './prepare-release.mjs'

const pkg = JSON.parse(readFileSync('package.json'))
const lock = JSON.parse(readFileSync('package-lock.json'))
const version = pkg.version
const titles = { zh: `本次更新（${version}）`, en: `What's new in ${version}` }
const notes = `## ${version} — 2026-12-31\n\nRelease notes\n`
const logs = { zh: notes, en: notes }

test('both panels, changelog sections and both lock versions must match exactly', () => {
  checkVersions(pkg, lock, titles, logs)
  assert.throws(() => checkVersions(pkg, lock, { zh: '0.0.1', en: '0.0.1' }, logs),
    /zh help panel version, en help panel version/)
  for (const lang of ['zh', 'en']) {
    assert.throws(() => checkVersions(pkg, lock, { ...titles, [lang]: version + '1' }, logs), /help panel/)
    assert.throws(() => checkVersions(pkg, lock, titles, { ...logs, [lang]: '' }), /release notes/)
  }
  for (const wrong of [{ ...lock, version: '1' }, { ...lock, packages: {} }]) {
    assert.throws(() => checkVersions(pkg, wrong, titles, logs), /lock identity/)
  }
})

test('root resolution is checked independently of the installed pinned tree and its conflict plane', () => {
  const a = { host: '1' }, b = { other: '2' }
  const fixtures = { 'ci/pinned-deps.json': { deps: a, conflict: b } }
  for (const [dir, dependencies] of [['', {}], ['ci/deps/', a], ['ci/deps-conflict/', b]]) {
    fixtures[dir + 'package.json'] = { dependencies }
    const packages = { '': { dependencies } }
    fixtures[dir + 'package-lock.json'] = { packages }
    for (const [name, version] of Object.entries(dir ? dependencies : a)) {
      const mod = dir + 'node_modules/' + name
      if (dir) packages['node_modules/' + name] = { version }
      fixtures[mod + '/package.json'] = { name, version }
    }
  }
  checkDependencies(key => fixtures[key])
  for (const file of Object.keys(fixtures).filter(key => key.includes('node_modules'))) {
    assert.throws(() => checkDependencies(key => key === file ? {} : fixtures[key]), /version mismatch/)
  }
})

test('historical and missing replay records cannot be called current', () => {
  const digest = '1'.repeat(64)
  assert.equal(replayStatus(undefined, digest), 'missing')
  const record = { replay: { inputsSha256: digest } }
  assert.equal(replayStatus(record, '2'.repeat(64)), 'historical')
  assert.equal(replayStatus(record, digest), 'current')
})

test('read the packed bytes, including native files, without relying on lifecycle stdout', t => {
  const dir = mkdtempSync(join(tmpdir(), 'release-pack-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const result = runNpm(['pack', '--offline', '--ignore-scripts', '--pack-destination', dir], process.cwd(), 'pipe')
  assert.equal(result.status, 0)
  const pack = inspectPack(dir)
  assert.match(pack.integrity, /^sha512-/)
  assert.ok(pack.files > 0 && pack.bytes > 0)
  const omit = path => ({ ...pkg, files: pkg.files.filter(file => file !== path) })
  assert.throws(() => inspectPack(dir, omit('vendor/landlock')), /required/)
  assert.throws(() => inspectPack(dir, omit('TESTING.md')), /inventory/)
  const file = join(dir, pkg.name + '-' + pkg.version + '.tgz')
  const original = readFileSync(file)
  const content = gunzipSync(original)
  const member = readFileSync('native/wsl-observe.cs')
  const index = content.indexOf(member)
  assert.ok(index > 0)
  content[index] ^= 1
  writeFileSync(file, gzipSync(content))
  assert.throws(() => inspectPack(dir), /tarball bytes differ for native/)
  writeFileSync(file, original)
  assert.deepEqual(inspectPack(dir), pack)
  writeFileSync(join(dir, 'extra.tgz'), '')
  assert.throws(() => inspectPack(dir), /one versioned/)
})

test('one version edit updates just the package identities and the two panel titles before building', () => {
  const next = '9.9.9-test.1'
  const notes = { en: logs.en.replace(version, next), zh: logs.zh.replace(version, next) }
  const source = readFileSync('src/client/locales.ts', 'utf8')
  const edit = (input, sections) => versionEdits(next, readFileSync('package.json', 'utf8'),
    readFileSync('package-lock.json', 'utf8'), input, sections)
  const edits = edit(source, notes)
  assert.deepEqual(JSON.parse(edits['package.json']), { ...pkg, version: next })
  const expected = structuredClone(lock)
  expected.version = expected.packages[''].version = next
  assert.deepEqual(JSON.parse(edits['package-lock.json']), expected)
  const updated = edits['src/client/locales.ts']
  assert.equal(updated.split(next).length, 3)
  assert.equal(updated.replaceAll(next, version), source)
  assert.throws(() => edit(source, { ...notes, en: '' }), /release notes/)
  assert.throws(() => edit(source.replace('help.news.title', 'other'), notes), /both help panels/)
})
