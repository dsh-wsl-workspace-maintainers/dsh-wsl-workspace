// Local gate before a measurement or release push. The cloud repeats the
// request checks before spending time on Windows. No local result grants
// preflight reuse or permission to publish.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { prepare, verifyChange } from './measure-release.mjs'

const archive = 'ci/release-readings.json'
const tests = ['ci/l4-observations.test.mjs', 'ci/s7-probe.test.mjs', 'ci/terminal-host.mjs']
const permitted = new Set([...tests, 'acceptance/lib/l4-terminal.mjs', 'acceptance/lib/model-stub.mjs',
  'acceptance/probes/p16-s7-tools.mjs'])
const read = file => readFileSync(file, 'utf8')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe', windowsHide: true })
class GuardError extends Error {}
function requireCheck(ok, message) {
  if (!ok) throw new GuardError(message)
}

// A zero exit with only skipped tests or no matching tests is not evidence.
export function checkTools() {
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...tests],
    { encoding: 'utf8', windowsHide: true, timeout: 90_000 })
  return validateTools(run.status, run.stdout ?? '')
}

export function validateTools(status, output) {
  const lines = output.split(/\r?\n/)
  const count = Number(lines.find(line => /^# tests \d+$/.test(line))?.slice(8))
  const required = ['the first S7 tool survives the host pre-step reminder on the wire',
    'S7 script and scoped model: context', 'S7 script and scoped model: superseded',
    'a stale or quoted key cannot select a script through reminders']
  const passed = new Set(lines.filter(line => /^ok \d+ - /.test(line)).map(line => line.replace(/^ok \d+ - /, '')))
  requireCheck(status === 0 && count > 0 && passed.size === count && lines.includes('# pass ' + count) &&
    lines.includes('# skipped 0') && required.every(name => passed.has(name)),
    'S7 request checks failed or incomplete. Run node --test ' + tests.join(' '))
  return count
}

// Only the archive import and a narrow, reviewed set of S7 test changes
// may follow measurement. In particular, do not infer that unrelated changes
// to workflows, host dependencies or drills are safe from a replay hash alone.
export function checkScope(paths) {
  requireCheck(paths.includes(archive) && paths.every(path => path === archive || permitted.has(path)),
    'Measurement scope changed. Measure the new inputs before pushing.')
}

export function checkSource(source, head, runGit = git) {
  requireCheck(/^[a-f0-9]{40}$/.test(source) && source !== head, 'Invalid measurement source')
  requireCheck(runGit('merge-base', source, head).trim() === source, 'Measurement is not an ancestor')
  checkScope(runGit('diff', '--no-renames', '--name-only', '-z', source, head, '--').split('\0').filter(Boolean))
}

export function importedArtifact(artifact, readReceipt) {
  const row = JSON.parse(artifact)
  requireCheck(/^[a-f0-9]{40}$/.test(row.sha) &&
    createHash('sha256').update(artifact).digest('hex') === readReceipt(row.sha),
    'Expected the exact artifact verified by import in this checkout')
  return row
}

export function beforePush(mode, file) {
  requireCheck((mode === 'measure' && !file) || (mode === 'candidate' && file), 'Invalid guard mode or artifact')
  const head = git('rev-parse', 'HEAD').trim()
  const clean = () => requireCheck(!git('status', '--porcelain') && git('rev-parse', 'HEAD').trim() === head,
    'Expected a clean and unchanged checkout')
  clean()
  let measurement
  if (mode === 'candidate') {
    measurement = importedArtifact(read(file), sha => read(git('rev-parse', '--git-path', 'release-import-' + sha).trim()))
    checkSource(measurement.sha, head)
    requireCheck(read(archive) === measurement.data, 'Imported readings differ from the measurement artifact')
    verifyChange(measurement.sha, git('show', measurement.sha + ':' + archive), measurement.data)
  }
  const passed = checkTools()
  const summary = prepare(measurement ? '--candidate' : '--prepare')
  if (measurement) requireCheck(isDeepStrictEqual(summary, measurement.summary), 'Package or notes changed')
  clean()
  const branch = (measurement ? 'release/v' : 'measure/v') + summary.version
  return { head, branch, passed, summary, measuredAt: measurement?.sha }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  try {
    if (args.length === 1 && args[0] === 'tools') {
      console.log('Pinned S7 request and terminal checks passed: ' + checkTools())
    } else {
      const push = args.at(-1) === '--push'
      if (push) args.pop()
      requireCheck(args.length === (args[0] === 'measure' ? 1 : 2), 'Expected measure or candidate <measurement.json>')
      const result = beforePush(...args)
      if (push) git('push', '--no-follow-tags', 'origin', result.head + ':refs/heads/' + result.branch)
      console.log(JSON.stringify({ ...result, pushed: push }))
    }
  } catch (error) {
    // Never print subprocess output, request data or remote addresses.
    const safe = error instanceof GuardError
    console.error('Release guard blocked. ' + (safe ? error.message : 'Check the checkout, artifact and remote.'))
    process.exitCode = 1
  }
}
