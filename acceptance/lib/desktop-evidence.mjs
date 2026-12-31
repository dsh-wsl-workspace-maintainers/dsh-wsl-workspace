import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export const TRIGGER_PATHS = [
  'src/host/wsl-relay.ts',
  'src/shared/relay-node.ts',
  'src/shared/wsl-env.ts',
  'src/host/pty-readiness.ts',
  'src/host/variants.ts',
  'lib/wsl-relay.js',
  'acceptance/run-m.ps1',
  'acceptance/lib/desktop-evidence.mjs',
  'acceptance/probes/m-desktop-e2e.mjs',
  'ci/pinned-deps.json',
]

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

// Capture before packaging and again after the session. Refuse to attribute
// uncommitted product bytes or a moving checkout to a commit.
export function desktopSnapshot(root) {
  const head = git(root, 'rev-parse', 'HEAD')
  if (git(root, 'status', '--porcelain', '--', 'package.json', 'src', 'lib', ...TRIGGER_PATHS)) {
    throw new Error('Desktop inputs must be clean')
  }
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  const relayHashes = Object.fromEntries(TRIGGER_PATHS.map(path =>
    [path, createHash('sha256').update(readFileSync(join(root, path))).digest('hex')]))
  return { head, version, relayHashes }
}

export function desktopReport(before, after, results) {
  if (!isDeepStrictEqual(before, after)) throw new Error('Desktop inputs changed during collection')
  return { at: new Date().toISOString(), layer: 'M', ...before, results }
}

export function acceptsDesktop(row, snapshot, root, now = Date.now()) {
  const age = now - Date.parse(row.at)
  if (!Array.isArray(row.results)) return false
  const [result] = row.results
  if (!(age >= 0 && age <= 30 * 86_400_000) || row.layer !== 'M' || row.version !== snapshot.version
      || !/^[0-9a-f]{40}$/.test(row.head) || !isDeepStrictEqual(row.relayHashes, snapshot.relayHashes)
      || row.results.length !== 1 || result?.id !== 'M-DESKTOP' || result.ok !== true
      || result.skipped || result.reading?.electronWindow !== true || result.reading.protocol !== 'dsh-app:'
      || result.reading.healthyErrors !== 0 || result.reading.m2TimeoutClean !== true
      || result.reading.m3CancelClean !== true || result.reading.reloadPreservedPlugin !== true) return false
  // The evidence commit itself is necessarily later than the tested commit.
  try {
    git(root, 'merge-base', '--is-ancestor', row.head, snapshot.head)
    return git(root, 'diff', '--name-only', row.head, snapshot.head, '--', ...TRIGGER_PATHS) === ''
      && JSON.parse(git(root, 'show', row.head + ':package.json')).version === row.version
  } catch { return false }
}

if (import.meta.main) {
  const [command, path] = process.argv.slice(2)
  if (command === 'snapshot') console.log(JSON.stringify(desktopSnapshot('.')))
  else if (command === 'report' && path) {
    const { before, results } = JSON.parse(readFileSync(0, 'utf8'))
    const report = desktopReport(before, desktopSnapshot('.'), results)
    writeFileSync(path, JSON.stringify(report, null, 2) + '\n')
  } else throw new Error('Expected snapshot or report <path>')
}
