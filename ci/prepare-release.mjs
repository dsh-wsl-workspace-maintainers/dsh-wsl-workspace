// Run in a disposable checkout with both dependency trees already provisioned.
// The preparation phase precedes measurement. A candidate additionally needs current replay inputs.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { en, zh } from '../src/client/locales.ts'
import { replayFingerprint } from '../scripts/replay-inputs.mjs'
import { runNpm } from '../scripts/run-npm.mjs'
import { sectionOf } from '../scripts/unwrap-prose.mjs'

const root = resolve(import.meta.dirname, '..')
const read = file => readFileSync(join(root, file))
const json = file => JSON.parse(read(file))
const manifest = json('package.json')
class PreparationError extends Error {}
function check(ok, message) {
  if (!ok) throw new PreparationError(message)
}

export function checkVersions(pkg, lock, titles, logs) {
  const { name, version } = pkg
  check(name === 'dsh-wsl-workspace' && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version), 'package identity')
  for (const entry of [lock, lock.packages?.['']]) {
    check(entry?.name === name && entry.version === version, 'package-lock identity')
  }
  const notes = {}
  const mismatches = []
  for (const lang of ['zh', 'en']) {
    const versions = titles[lang]?.match(/\d+\.\d+\.\d+(?:-[\w.-]+)?/g)
    if (versions?.length !== 1 || versions[0] !== version) mismatches.push(lang + ' help panel version')
    const text = sectionOf(logs[lang], version)
    if (!text.trim()) mismatches.push(lang + ' release notes missing')
    notes[lang] = createHash('sha256').update(text).digest('hex')
  }
  check(!mismatches.length, mismatches.join(', '))
  return notes
}

export function checkDependencies(load = json) {
  const { deps, conflict } = load('ci/pinned-deps.json')
  for (const [dir, pins] of [['', deps], ['ci/deps/', deps], ['ci/deps-conflict/', conflict]]) {
    const pkg = load(dir + 'package.json')
    const lock = load(dir + 'package-lock.json').packages
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
      check(isDeepStrictEqual(pkg[field], lock[''][field]), `${dir}${field} lock mismatch`)
    }
    if (dir) check(isDeepStrictEqual(pkg.dependencies, pins), `${dir}manifest differs from pins`)
    const required = dir ? pins : { ...pkg.dependencies, ...pkg.devDependencies, ...pins }
    for (const [name, pin] of Object.entries(required)) {
      const module = `node_modules/${name}`
      const version = lock[module]?.version
      if (dir || pkg.dependencies?.[name] || pkg.devDependencies?.[name]) check(version, `${dir}${name} missing lock entry`)
      const installed = load(dir + module + '/package.json')
      check(installed.name === name && installed.version === (pins[name] ?? version) &&
        (!dir || version === pin) && (!version || installed.version === version), `${dir}${name} version mismatch`)
    }
  }
}

function run(exe, args, cwd = root) {
  return execFileSync(exe, args, { cwd, stdio: 'pipe', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
}

// Read the archive in place. npm and its build scripts share stdout.
export function inspectPack(dir, pkg = manifest) {
  const archives = readdirSync(dir).filter(name => name.endsWith('.tgz'))
  const file = `${pkg.name}-${pkg.version}.tgz`
  check(archives.length === 1 && archives[0] === file, 'expected one versioned npm tarball')
  // npm also includes the README next to the two shipped driving guides.
  const expected = run('git', ['ls-files', '-z', '--', 'package.json', 'docs/README.md', ...pkg.files]).toString().split('\0').filter(Boolean)
  for (const path of ['lib/index.js', 'lib/client.js', 'native/wsl-observe.cs', 'vendor/landlock/linux-arm64', 'vendor/landlock/linux-x64']) {
    check(expected.includes(path), 'required package file missing')
  }
  const names = run('tar', ['-tzf', file], dir).toString().trimEnd().split(/\r?\n/)
  check(isDeepStrictEqual(names.sort(), expected.map(path => 'package/' + path).sort()), 'unexpected npm inventory')
  // Inspect one bulk extraction instead of launching tar once per file.
  // Reject links and special entries before writing into the empty directory.
  const listing = run('tar', ['-tvzf', file], dir).toString().trimEnd().split(/\r?\n/)
  check(listing.length === names.length && listing.every(line => line.startsWith('-')), 'non-regular package entry')
  const unpacked = mkdtempSync(join(dir, 'verify-'))
  try {
    run('tar', ['-xzf', file, '-C', unpacked], dir)
    for (const path of expected) {
      const member = join(unpacked, 'package', path)
      check(lstatSync(member).isFile(), 'non-regular extracted file')
      const bytes = readFileSync(member)
      check(bytes.equals(read(path)), 'tarball bytes differ for ' + path)
      if (path === 'package.json') {
        const packed = JSON.parse(bytes)
        check(packed.name === pkg.name && packed.version === pkg.version, 'packed manifest identity')
      }
    }
  } finally {
    rmSync(unpacked, { recursive: true, force: true })
  }
  const bytes = readFileSync(join(dir, file))
  return { files: names.length, bytes: bytes.length, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') }
}

export function replayStatus(record, digest) {
  if (!record?.replay?.inputsSha256) return 'missing'
  return record.replay.inputsSha256 === digest ? 'current' : 'historical'
}

// Group independent cheap checks so one correction can address several issues.
// Both the local dry run and the release branch consume this same pack preview.
function assess(stage, fn, failures) {
  try { return fn() } catch (error) {
    failures.push(stage)
    const detail = error instanceof PreparationError ? ': ' + error.message : ''
    console.error(`Release preparation failed at ${stage}${detail}`)
    return null
  }
}

// One version edit covers npm, both lock identities, both translated
// titles and the built client. Leave changelog prose and git operations to
// the maintainer. Only touch an otherwise clean set of release inputs.
export function versionEdits(version, pkgText, lockText, source, logs) {
  const pkg = JSON.parse(pkgText), lock = JSON.parse(lockText)
  const previous = pkg.version
  check(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version) && previous !== version, 'new package version')
  check(lock.version === previous && lock.packages?.['']?.version === previous, 'starting lock identities')
  const update = (text, indent) => {
    const line = ' '.repeat(indent) + '"version": "' + previous + '",'
    const lines = text.split('\n')
    check(lines.filter(l => l === line).length === 1, 'ambiguous package version edit')
    return lines.map(l => l === line ? l.replace(previous, version) : l).join('\n')
  }
  const nextPkg = update(pkgText, 2), nextLock = update(update(lockText, 2), 6)
  const titles = []
  const nextSource = source.replace(/^([ \t]*'help\.news\.title': ")([^"\n]+)(",)$/gm, (_, prefix, title, suffix) => {
    const found = title.match(/\d+\.\d+\.\d+(?:-[\w.-]+)?/g)
    check(found?.length === 1 && found[0] === previous, 'starting help panel version')
    const next = title.replace(previous, version)
    titles.push(next)
    return prefix + next + suffix
  })
  check(titles.length === 2, 'expected both help panels')
  checkVersions(JSON.parse(nextPkg), JSON.parse(nextLock), { zh: titles[0], en: titles[1] }, logs)
  return { 'package.json': nextPkg, 'package-lock.json': nextLock, 'src/client/locales.ts': nextSource }
}

function setVersion(version) {
  const edits = versionEdits(version, read('package.json').toString(), read('package-lock.json').toString(),
    read('src/client/locales.ts').toString(), { zh: read('CHANGELOG.zh.md').toString(), en: read('CHANGELOG.md').toString() })
  check(!run('git', ['status', '--porcelain', '--', ...Object.keys(edits), 'src', 'lib']).length, 'uncommitted version or build inputs')
  run(process.execPath, ['scripts/verify-lib-sync.mjs', '--check-only'])
  checkDependencies()
  const files = run('git', ['ls-files', '-z', '--', ...Object.keys(edits), 'lib']).toString().split('\0').filter(Boolean)
  const original = new Map(files.map(name => [name, read(name)]))
  check(Object.keys(edits).every(name => original.has(name)), 'untracked version inputs')
  try {
    for (const [name, value] of Object.entries(edits)) writeFileSync(join(root, name), value)
    check(runNpm(['--offline', 'run', 'build'], root, 'pipe').status === 0, 'rebuild')
    run(process.execPath, ['--test', 'tests/parity-claims.test.mjs'])
    console.log(JSON.stringify({ version, status: 'Review and commit the version, both changelogs and the rebuilt lib before measurement.' }))
  } catch (error) {
    for (const [name, value] of original) writeFileSync(join(root, name), value)
    throw error
  }
}

if (import.meta.main) {
  const [mode, ...extra] = process.argv.slice(2)
  if (mode === '--version' && extra.length === 1) {
    const failures = []
    assess('version and rebuild', () => setVersion(extra[0]), failures)
    process.exit(failures.length ? 1 : 0)
  }
  if (extra.length || !['--prepare', '--candidate'].includes(mode)) {
    console.error('Expected --prepare, --candidate or --version <new-version>')
    process.exit(2)
  }
  const failures = []
  const notes = assess('manifest, lock, help panel and changelogs', () =>
    checkVersions(manifest, json('package-lock.json'),
      { zh: zh['help.news.title'], en: en['help.news.title'] },
      { zh: read('CHANGELOG.zh.md').toString(), en: read('CHANGELOG.md').toString() }), failures)
  assess('installed dependencies and pinned trees', () => checkDependencies(), failures)
  const replay = assess('measured replay inputs', () =>
    replayStatus(json('ci/release-readings.json').versions[manifest.version], replayFingerprint(root)), failures)
  const gate = (...args) => spawnSync(process.execPath, args, { cwd: root, stdio: 'pipe', windowsHide: true }).status === 0
  // Without the previous tag the Desktop checker may have only a one-commit diff.
  const history = run('git', ['rev-parse', '--is-shallow-repository']).toString().trim() === 'false' &&
    run('git', ['rev-list', '--parents', '-n', '1', 'HEAD']).toString().trim().includes(' ') &&
    run('git', ['tag', '--merged', 'HEAD^', '--list', 'v[0-9]*']).length > 0
  const desktop = history && gate('scripts/check-desktop-trigger.mjs') ? 'accepted' : 'unverified'
  if (mode === '--candidate') {
    assess('Desktop trigger and evidence', () => check(desktop === 'accepted', 'check full history and matching evidence'), failures)
    assess('release readings', () => {
      check(replay === 'current', 'current Windows measurement required')
      check(gate('scripts/release-readings.mjs', '--check'), 'validate record and host contract')
    }, failures)
  }
  let pack = null
  if (!failures.length) pack = assess('rebuild and pack', () => {
    const clean = () => run(process.execPath, ['scripts/verify-lib-sync.mjs', '--check-only'])
    clean()
    const dir = mkdtempSync(join(tmpdir(), 'release-check-'))
    try {
      const result = runNpm(['pack', '--offline', '--ignore-scripts=false', '--pack-destination', dir], root, 'pipe')
      check(result.status === 0, 'npm pack failed')
      clean()
      return inspectPack(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, failures)
  // The only stdout is the machine-readable result. Never pipe npm's lifecycle output to a JSON parser.
  console.log(JSON.stringify({ mode, version: manifest.version, replay, desktop, notes, pack, failures }))
  if (failures.length) process.exitCode = 1
}
