/**
 * Desktop/M trigger gate: machine-decided, not a maintainer reading a diff.
 *
 * Issues #35/#36/#40/#51/#143/#144 were Desktop/Electron-only failures. `run-m.ps1`
 * exists and has passed locally, but M is not on hosted CI (no desktop session),
 * so whether to run it before publishing was left to human judgement. This gate
 * derives the trigger from the files changed since the last release tag: when any
 * relay / interpreter-resolution / PTY-lifecycle path moved, publish requires
 * either a fresh green `acceptance/results/m-desktop-*.json` or a recorded waiver
 * in `ci/desktop-waiver.json`.
 *
 *   node scripts/check-desktop-trigger.mjs
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const git = args => {
  try { return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim() }
  catch { return '' }
}
const head = git(['rev-parse', 'HEAD'])

/** Exact paths whose change can alter the Desktop PTY/relay path. */
const TRIGGER_PATHS = new Set([
  'src/host/wsl-relay.ts',
  'src/shared/relay-node.ts',
  'src/shared/wsl-env.ts',
  'src/host/pty-readiness.ts',
  'src/host/variants.ts',
  'lib/wsl-relay.js',
  'acceptance/run-m.ps1',
  'acceptance/probes/m-desktop-e2e.mjs',
  'ci/pinned-deps.json',
])

const lastTag = git(['tag', '--merged', 'HEAD', '--sort=-v:refname']).split('\n')[0] ?? ''
const hasParent = git(['rev-parse', '--verify', 'HEAD^']) !== ''
const range = lastTag !== '' ? `${lastTag}..HEAD` : (hasParent ? 'HEAD^..HEAD' : 'HEAD')
const changed = git(['diff', '--name-only', range]).split('\n').filter(Boolean)
const hits = changed.filter(path => TRIGGER_PATHS.has(path))

if (hits.length === 0) {
  console.log(`desktop-trigger: no relay/PTY path changed since ${lastTag || 'tree root'} — M not required`)
  process.exit(0)
}

const resultsDir = join(repoRoot, 'acceptance', 'results')
const files = existsSync(resultsDir)
  ? readdirSync(resultsDir).filter(name => /^m-.*\.json$/.test(name)).sort()
  : []
const fresh = []
for (const file of files.reverse()) {
  try {
    const row = JSON.parse(readFileSync(join(resultsDir, file), 'utf8'))
    const ok = (row.results ?? []).some(entry => entry.id === 'M-DESKTOP' && entry.ok === true)
    const ageDays = Math.floor((Date.now() - Date.parse(row.at)) / 86_400_000)
    if (ok && ageDays <= 30) fresh.push({ file, ageDays })
  } catch { /* unreadable evidence is not evidence */ }
}

const waiverPath = join(repoRoot, 'ci', 'desktop-waiver.json')
const waiver = existsSync(waiverPath) ? JSON.parse(readFileSync(waiverPath, 'utf8')) : { waivers: [] }
const excused = (waiver.waivers ?? []).find(w => w.commit === head
  && typeof w.reason === 'string' && w.reason.trim().length >= 10
  && typeof w.approvedBy === 'string' && w.approvedBy.trim().length > 0)

if (fresh.length > 0 || excused !== undefined) {
  const evidence = fresh.length > 0
    ? `fresh M evidence ${fresh[0].file} (${fresh[0].ageDays} day(s) old)`
    : `waiver by ${excused.approvedBy}: ${excused.reason}`
  console.log(`desktop-trigger: TRIGGERED by ${hits.join(', ')} — ${evidence}`)
  console.log('MANUAL_EVIDENCE=docs/release-behaviour-matrix.zh.md')
  process.exit(0)
}

console.error(`desktop-trigger: TRIGGERED by ${hits.join(', ')} since ${lastTag || 'tree root'}`)
console.error('  Desktop/Electron PTY and relay paths changed; no fresh green m-desktop-*.json (<=30 days) and no waiver for HEAD.')
console.error('  Either run `pwsh -File acceptance/run-m.ps1` and commit its acceptance/results/m-*.json,')
console.error('  or add an entry for this commit to ci/desktop-waiver.json with reason and approvedBy.')
process.exit(1)
