// Count the compiler's error TS<n> lines. Issue #51 shipped a banned TS2515
// inside a met budget (212/212). Apply that refusal even during --record.
// Re-record only in CI's resolution environment. A standalone checkout uses
// ci/deps, while a harness checkout can resolve the same types from vendor.
import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fail, flag, json, root } from './gate-files.mjs'

const baselinePath = join(root, 'ci', 'typecheck-baseline.json')
const compiler = join(root, 'node_modules', 'typescript')
const tsc = join(compiler, 'bin', 'tsc')
const bannedHits = (lines, banned) => lines.filter(line => banned.some(code => line.includes(`error ${code}:`)))
const red = reason => fail('typecheck-gate: RED — ' + reason)

if (flag('--self-test')) {
  const banned = ['TS2515']
  const offending = ['src/shell.ts(157,14): error TS2515: Non-abstract class does not implement inherited abstract member execute']
  const permitted = ['src/fs.ts(1,1): error TS2307: Cannot find module']
  const hits = bannedHits(offending, banned).length
  const falseHits = bannedHits(permitted, banned).length
  const budgetHits = bannedHits([...offending, ...permitted], []).length
  if (hits !== 1 || falseHits !== 0 || budgetHits !== 0) {
    fail(`typecheck-gate: SELF-TEST RED — a banned code reddened ${hits} of 1, `
      + `an unbanned one reddened ${falseHits} of 0, an empty ban list reddened ${budgetHits} of 0`)
  }
  console.log('typecheck-gate: SELF-TEST OK — a banned code reddens under budget, an unbanned one and an empty list do not')
  process.exit(0)
}

// The compiler can exit 2 with actual findings, 1 without starting, or 0
// with just a usage banner. --diagnostics gives a clean run a stats table
// even when there are no errors. Never count failed launches as zero errors.
function measure() {
  const run = spawnSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.json'), '--noEmit', '--diagnostics'],
    { encoding: 'utf8' })
  if (run.error != null) red(`tsc could not be run (${run.error}); install build dependencies (\`npm ci\`) before running this gate`)
  if (run.status == null) red(`tsc produced no exit status (signal ${run.signal}); this is not a measurement`)
  if (!existsSync(tsc) || !existsSync(join(compiler, 'lib', 'tsc.js'))) {
    red('the TypeScript compiler is not installed, so nothing was typechecked (`npm ci` first)')
  }
  const output = (run.stdout ?? '') + (run.stderr ?? '')
  const lines = output.split('\n')
  const errors = lines.filter(line => /error TS\d+/.test(line))
  if (!errors.length && /Synopses|Usage:|Options:/i.test(output)) {
    red('tsc printed a usage banner instead of typechecking:\n' + lines.filter(line => line.trim()).slice(0, 6).join('\n'))
  }
  if (!output.trim()) red('tsc produced no output at all; every real run prints its own stats table '
    + 'under `--diagnostics`, clean tree included, so an empty capture is not a measurement')
  if (!errors.length && !/^Files:[ \t]+[1-9]\d*\s*$/m.test(output)) {
    red('tsc reported no checked files under `--diagnostics`. Cannot verify a clean build.')
  }
  return { errors, status: run.status }
}

const { errors, status } = measure()
if (!existsSync(baselinePath)) {
  fail('typecheck-gate: ci/typecheck-baseline.json missing — run `node scripts/typecheck-gate.mjs --record` in the target environment')
}
const baseline = json(baselinePath)
const banned = Array.isArray(baseline.banned) ? baseline.banned : []
const violations = bannedHits(errors, banned)
if (violations.length) {
  console.error(`typecheck-gate: RED — ${violations.length} error(s) carrying the banned code(s) ${banned.join(', ')}, at any count:`)
  for (const line of violations) console.error(`  ${line.trim()}`)
  fail('Fix the code. Re-baselining is not an answer here: removing a code from `banned` is '
    + 'a visible edit to ci/typecheck-baseline.json, and this gate refuses --record while a violation stands.')
}

const count = errors.length
if (flag('--record')) {
  const data = { errors: count, banned, recorded: new Date().toISOString().slice(0, 10) }
  writeFileSync(baselinePath, JSON.stringify(data, null, 2) + '\n')
  console.log(`typecheck-gate: recorded baseline ${count} errors${banned.length ? ` (banned: ${banned.join(', ')})` : ''}`)
} else if (flag('--strict') && (status !== 0 || count)) {
  fail('typecheck-gate: strict check failed, compiler exit ' + status)
} else if (count > baseline.errors) {
  console.error(`typecheck-gate: RED — ${count} errors vs baseline ${baseline.errors} (+${count - baseline.errors})`)
  const byFile = Map.groupBy(errors, line => line.split('(')[0])
  for (const [file, rows] of [...byFile].sort((a, b) => b[1].length - a[1].length)) console.error(`  ${rows.length}  ${file}`)
  process.exitCode = 1
} else {
  const verdict = count < baseline.errors
    ? `, below baseline ${baseline.errors}; consider --record to tighten` : ' equals baseline'
  console.log(`typecheck-gate: OK — ${count} errors${verdict}`)
}
