// Desktop-only regressions (#35/#36/#40/#51/#143/#144) require a real
// desktop session. release.yml fetches full history and tags so a changed
// relay, interpreter or PTY path requires matching M evidence or a waiver.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json, root } from './gate-files.mjs'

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

const gitAt = cwd => (...args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
}).trim()

// Skip every tag pointing at HEAD, including annotated aliases. An unreadable
// history or failed diff must never look like a successful empty diff.
function decideRange(git) {
  const [head, parent] = git('rev-list', '--parents', '-1', 'HEAD').split(' ')
  const tags = git('tag', '--merged', 'HEAD', '--sort=-v:refname').split('\n').filter(Boolean)
  const previousTag = tags.find(tag => git('rev-parse', `${tag}^{commit}`) !== head)
  if (!previousTag && !parent) return
  const range = (previousTag ?? 'HEAD^') + '..HEAD'
  return { previousTag, changed: git('diff', '--name-only', range).split('\n').filter(Boolean) }
}

function selfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-trigger-selftest-'))
  const git = gitAt(dir)
  try {
    git('init', '-q')
    git('config', 'user.email', 'selftest@example.invalid')
    git('config', 'user.name', 'selftest')
    mkdirSync(join(dir, 'lib'))
    for (const [tag, content] of [['v0.7.14', 'old'], ['v0.7.15', 'new']]) {
      writeFileSync(join(dir, 'lib', 'wsl-relay.js'), content + '\n')
      git('add', '-A')
      git('commit', '-qm', content)
      git('tag', tag)
    }
    const decided = decideRange(git)
    if (decided?.previousTag !== 'v0.7.14' || !decided.changed.includes('lib/wsl-relay.js')) {
      throw new Error(`self-test failed: ${JSON.stringify(decided)}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  console.log('desktop-trigger: self-test passed (tag on HEAD skipped)')
}

function evidenceFor(version) {
  // acceptance/results is ignored. Compare committed evidence with the
  // actual bytes of each trigger file in the same order as run-m.ps1.
  const hashes = {}
  for (const file of TRIGGER_PATHS) {
    const path = join(root, file)
    if (existsSync(path)) hashes[file] = createHash('sha256').update(readFileSync(path)).digest('hex')
  }
  const dir = join(root, 'ci', 'desktop-evidence')
  const files = existsSync(dir) ? readdirSync(dir).filter(name => /^m-.*\.json$/.test(name)).sort() : []
  let evidence
  for (const file of files) {
    try {
      const row = json(join(dir, file))
      const ok = (row.results ?? []).some(entry => entry.id === 'M-DESKTOP' && entry.ok === true)
      const ageDays = Math.floor((Date.now() - Date.parse(row.at)) / 86_400_000)
      if (ok && ageDays <= 30 && JSON.stringify(row.relayHashes) === JSON.stringify(hashes)) {
        evidence ??= `committed M evidence ${file} (${ageDays} day(s) old, relay hashes match)`
      }
    } catch { /* unreadable evidence is not evidence */ }
  }
  // A waiver cannot name the hash of the commit containing it. Bind it to
  // the published version and parse the waiver file even when evidence exists.
  const path = join(root, 'ci', 'desktop-waiver.json')
  const waivers = existsSync(path) ? json(path).waivers ?? [] : []
  const excused = waivers.find(w => w.version === version
    && typeof w.reason === 'string' && w.reason.trim().length >= 10
    && typeof w.approvedBy === 'string' && w.approvedBy.trim().length > 0)
  return evidence ?? (excused && `waiver for ${version} by ${excused.approvedBy}: ${excused.reason}`)
}

selfTest()
const { version } = json('package.json')
let decided, reason = 'no previous tag and no parent commit in this checkout'
try { decided = decideRange(gitAt(root)) }
catch { reason = 'cannot read the Git history or changed paths' }
if (!decided) {
  console.error('desktop-trigger: UNVERIFIED — ' + reason)
  console.error('  Check out full history with `fetch-depth: 0` and `fetch-tags: true`; a shallow tree cannot decide whether Desktop/M is required.')
  process.exit(2)
}
const since = decided.previousTag ?? 'parent'
const hits = decided.changed.filter(path => TRIGGER_PATHS.includes(path))
if (hits.length) {
  const trigger = `desktop-trigger: TRIGGERED by ${hits.join(', ')}`
  const evidence = evidenceFor(version)
  if (!evidence) {
    console.error(`${trigger} since ${since}`)
    console.error(`  Desktop/Electron PTY and relay paths changed; no committed m-desktop-*.json with matching relayHashes (<=30 days) and no waiver for version ${version}.`)
    console.error('  Either run `pwsh -File acceptance/run-m.ps1`, commit its evidence under ci/desktop-evidence/ with relayHashes,')
    console.error('  or add an entry for version ' + version + ' to ci/desktop-waiver.json with reason and approvedBy.')
    process.exit(1)
  }
  console.log(`${trigger} — ${evidence}`)
} else {
  console.log(`desktop-trigger: no relay/PTY path changed since ${since} — M not required`)
}
console.log('MANUAL_EVIDENCE=docs/release-behaviour-matrix.zh.md')
