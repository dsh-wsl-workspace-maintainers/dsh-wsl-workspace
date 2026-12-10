/**
 * Run the mutation table: for each plant, delete the implementation, expect the probe to redden,
 * restore the file exactly.
 *
 * Usage:
 *   node probes/mutate.mjs                run every mutation
 *   node probes/mutate.mjs --only=skill   only ids/files containing the text
 *   node probes/mutate.mjs --json
 *
 * Exit codes: 0 every mutation caught and every file restored; 1 a mutation stayed green (a missed
 * lock) or a file could not be restored; 2 the tree/precondition was not clean enough to mutate.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MUTATIONS } from './mutations.mjs'

const HERE = import.meta.dirname
const ROOT = join(HERE, '..')
const NODE = process.execPath
const args = process.argv.slice(2)
const only = args.find(a => a.startsWith('--only='))?.slice('--only='.length)
const json = args.includes('--json')

const git = (...gitArgs) => spawnSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8', windowsHide: true })

const results = []
for (const mutation of MUTATIONS) {
  if (only !== undefined && !`${mutation.id} ${mutation.file} ${mutation.probe}`.includes(only)) continue
  const label = `${mutation.issue === undefined ? '' : `#${mutation.issue} `}${mutation.id}`
  const path = join(ROOT, mutation.file)
  const dirty = git('status', '--porcelain', '--', mutation.file).stdout.trim()
  if (dirty !== '') {
    const invalid = { label, ok: false, reason: `file is dirty before the plant: ${dirty.split('\n')[0]}` }
    results.push(invalid)
    if (!json) console.log(`INVALID  ${label} — ${invalid.reason}`)
    continue
  }
  const original = readFileSync(path, 'utf8')
  const occurrences = original.split(mutation.find).length - 1
  if (occurrences !== 1) {
    const invalid = { label, ok: false, reason: `find string occurs ${occurrences} times (must be 1)` }
    results.push(invalid)
    if (!json) console.log(`INVALID  ${label} — ${invalid.reason}`)
    continue
  }
  let outcome
  try {
    writeFileSync(path, original.replace(mutation.find, mutation.replace), 'utf8')
    const started = Date.now()
    const run = spawnSync(NODE, [join(HERE, 'run-all.mjs'), `--only=${mutation.probe}`, '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 240_000,
      windowsHide: true,
    })
    outcome = {
      code: run.status,
      ms: Date.now() - started,
      // The runner's own summary says whether the lock stayed green.
      summary: `${run.stdout ?? ''}`.slice(-4000),
      stderr: `${run.stderr ?? ''}`.slice(-600),
    }
  } finally {
    writeFileSync(path, original, 'utf8')
  }
  const restored = git('status', '--porcelain', '--', mutation.file).stdout.trim() === ''
  const caught = outcome.code === 1 || outcome.summary.includes('"ok": false') || outcome.summary.includes('FAIL')
  results.push({
    label,
    probe: mutation.probe,
    ok: restored && caught,
    caught,
    restored,
    exit: outcome.code,
    ms: outcome.ms,
    note: mutation.note,
    reason: caught ? 'lock reddened' : `lock stayed green (probe exit ${outcome.code})`,
  })
  if (!json) console.log(`${results.at(-1).ok ? 'CAUGHT' : 'MISSED'}  ${label} — ${results.at(-1).reason}`)
}

const failed = results.filter(result => !result.ok)
if (json) console.log(JSON.stringify({ ok: failed.length === 0, results }, null, 2))
else console.log(`\n${results.length - failed.length}/${results.length} mutations caught`)
process.exit(failed.length === 0 ? 0 : 1)