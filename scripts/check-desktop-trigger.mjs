/**
 * Desktop/M trigger gate: machine-decided, not a maintainer reading a diff.
 *
 * Issues #35/#36/#40/#51/#143/#144 were Desktop/Electron-only failures. `run-m.ps1`
 * exists and has passed locally, but M is not on hosted CI (no desktop session),
 * so whether to run it before publishing was left to human judgement. This gate
 * derives the trigger from the files changed since the last release tag: when any
 * relay / interpreter-resolution / PTY-lifecycle path moved, publish requires
 * either committed evidence whose relay-file hashes match this tree, or a recorded
 * waiver for the release version.
 *
 * Design constraints learned from the release job:
 *   · `release.yml` must check out full history + tags (`fetch-depth: 0`), otherwise
 *     there is no previous tag and no parent commit to diff against; an unverifiable
 *     range is RED ("unverified"), never a silent pass.
 *   · `acceptance/results/` is gitignored, so evidence lives in committed
 *     `ci/desktop-evidence/*.json` and is bound to the current relay hashes.
 *   · A waiver cannot name HEAD's commit from inside that same commit; it is
 *     keyed by the version being published instead.
 *
 *   node scripts/check-desktop-trigger.mjs
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const git = args => {
  try { return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim() }
  catch { return '' }
}
const version = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version

/** Exact paths whose change can alter the Desktop PTY/relay path. */
const TRIGGER_PATHS = [
  'src/host/wsl-relay.ts',
  'src/shared/relay-node.ts',
  'src/shared/wsl-env.ts',
  'src/host/pty-readiness.ts',
  'src/host/variants.ts',
  'lib/wsl-relay.js',
  'acceptance/run-m.ps1',
  'acceptance/probes/m-desktop-e2e.mjs',
  'ci/pinned-deps.json',
]

/** Hash of the relay-relevant files in this tree, as committed evidence must match. */
function relayHashes() {
  const hashes = {}
  for (const rel of TRIGGER_PATHS) {
    const path = join(repoRoot, rel)
    if (!existsSync(path)) continue
    hashes[rel] = createHash('sha256').update(readFileSync(path)).digest('hex')
  }
  return hashes
}

/**
 * Decide the comparison range. On a release tag checkout, the tag being published
 * points at HEAD; picking it would diff HEAD against itself and silently skip M.
 * Skip every tag resolving to HEAD (annotated tags use ^{commit}).
 */
function decideRange(runGit) {
  const head = runGit(['rev-parse', 'HEAD'])
  const tags = runGit(['tag', '--merged', 'HEAD', '--sort=-v:refname']).split('\n').filter(Boolean)
  const previousTag = tags.find(tag => runGit(['rev-parse', `${tag}^{commit}`]) !== head) ?? ''
  const hasParent = runGit(['rev-parse', '--verify', 'HEAD^']) !== ''
  if (previousTag === '' && !hasParent) return { unverified: true, previousTag: '', range: '', changed: [] }
  const range = previousTag !== '' ? `${previousTag}..HEAD` : 'HEAD^..HEAD'
  const changed = runGit(['diff', '--name-only', range]).split('\n').filter(Boolean)
  return { unverified: false, previousTag, range, changed }
}

/** Self-test on a synthetic repo where the newest tag points at HEAD. */
function selfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-trigger-selftest-'))
  const tgit = args => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    tgit(['init', '-q'])
    tgit(['config', 'user.email', 'selftest@example.invalid'])
    tgit(['config', 'user.name', 'selftest'])
    mkdirSync(join(dir, 'lib'), { recursive: true })
    writeFileSync(join(dir, 'lib', 'wsl-relay.js'), 'old\n')
    tgit(['add', '-A']); tgit(['commit', '-qm', 'base']); tgit(['tag', 'v0.7.14'])
    writeFileSync(join(dir, 'lib', 'wsl-relay.js'), 'new\n')
    tgit(['add', '-A']); tgit(['commit', '-qm', 'change']); tgit(['tag', 'v0.7.15'])
    const decided = decideRange(tgit)
    if (decided.unverified || decided.previousTag !== 'v0.7.14'
      || !decided.changed.includes('lib/wsl-relay.js')) {
      throw new Error(`self-test failed: ${JSON.stringify(decided)}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  console.log('desktop-trigger: self-test passed (tag on HEAD skipped)')
}

selfTest()
const decided = decideRange(git)
if (decided.unverified) {
  console.error('desktop-trigger: UNVERIFIED — no previous tag and no parent commit in this checkout')
  console.error('  Check out full history with `fetch-depth: 0` and `fetch-tags: true`; a shallow tree cannot decide whether Desktop/M is required.')
  process.exit(2)
}
const { previousTag, range, changed } = decided
const hits = changed.filter(path => TRIGGER_PATHS.includes(path))
const currentHashes = relayHashes()

if (hits.length === 0) {
  console.log(`desktop-trigger: no relay/PTY path changed since ${previousTag || 'parent'} — M not required`)
  console.log('MANUAL_EVIDENCE=docs/release-behaviour-matrix.zh.md')
  process.exit(0)
}

const evidenceDir = join(repoRoot, 'ci', 'desktop-evidence')
const files = existsSync(evidenceDir)
  ? readdirSync(evidenceDir).filter(name => /^m-.*\.json$/.test(name)).sort()
  : []
const valid = []
for (const file of files) {
  try {
    const row = JSON.parse(readFileSync(join(evidenceDir, file), 'utf8'))
    const ok = (row.results ?? []).some(entry => entry.id === 'M-DESKTOP' && entry.ok === true)
    const ageDays = Math.floor((Date.now() - Date.parse(row.at)) / 86_400_000)
    const same = row.relayHashes !== undefined
      && JSON.stringify(row.relayHashes) === JSON.stringify(currentHashes)
    if (ok && same && ageDays <= 30) valid.push({ file, ageDays })
  } catch { /* unreadable evidence is not evidence */ }
}

const waiverPath = join(repoRoot, 'ci', 'desktop-waiver.json')
const waiver = existsSync(waiverPath) ? JSON.parse(readFileSync(waiverPath, 'utf8')) : { waivers: [] }
const excused = (waiver.waivers ?? []).find(w => w.version === version
  && typeof w.reason === 'string' && w.reason.trim().length >= 10
  && typeof w.approvedBy === 'string' && w.approvedBy.trim().length > 0)

if (valid.length > 0 || excused !== undefined) {
  const evidence = valid.length > 0
    ? `committed M evidence ${valid[0].file} (${valid[0].ageDays} day(s) old, relay hashes match)`
    : `waiver for ${version} by ${excused.approvedBy}: ${excused.reason}`
  console.log(`desktop-trigger: TRIGGERED by ${hits.join(', ')} — ${evidence}`)
  console.log('MANUAL_EVIDENCE=docs/release-behaviour-matrix.zh.md')
  process.exit(0)
}

console.error(`desktop-trigger: TRIGGERED by ${hits.join(', ')} since ${previousTag || 'parent'}`)
console.error('  Desktop/Electron PTY and relay paths changed; no committed m-desktop-*.json with matching relayHashes (<=30 days) and no waiver for version ' + version + '.')
console.error('  Either run `pwsh -File acceptance/run-m.ps1`, commit its evidence under ci/desktop-evidence/ with relayHashes,')
console.error('  or add an entry for version ' + version + ' to ci/desktop-waiver.json with reason and approvedBy.')
process.exit(1)
