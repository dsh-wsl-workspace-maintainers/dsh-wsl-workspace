// Fast offline suites only. Host-boot probes run under test:host-seams.
// All ten old debts were paid. A named red or a dead harness fails the run.
// Frame 38350052793 went green when a suite died before naming a failure.
// Keep HARNESS-EXIT distinct from named failures for replay attribution.
import { spawnSync } from 'node:child_process'
import { fail, root } from './gate-files.mjs'

const SUITES = [
  ['route-envelope (§6 exists:false fold)', ['tests/route-envelope.mjs'], /^ROUTE ENVELOPE PASSED\b/],
  ['search-run-fakes (§6 transport seams)', ['tests/search-run-fakes.mjs'], /^SEARCH RUN FAKES PASSED\b/],
  ['tech-debt-exposure (call sites, registry decode, NUL sniff)',
    ['--test', '--experimental-strip-types', 'tests/tech-debt-exposure.test.ts'], /^(?:# |ℹ )pass [1-9]\d*$/],
]

const allowed = new Set(process.platform === 'win32'
  ? ['the native non-win32 listDistros run']
  : ['a non-ENOENT stat failure is not reported as absent', 'the same-name replacement cells'])
let failed = 0, redCount = 0, skipCount = 0
for (const [label, argv, pass] of SUITES) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, argv, {
    cwd: root, encoding: 'utf8', timeout: 900_000,
  })
  const lines = ((stdout ?? '') + (stderr ?? '')).split('\n').map(line => line.trim()).filter(Boolean)
  const reds = lines.filter(line => /^(?:not ok:|✖ )/.test(line))
  const skips = lines.filter(line => line.startsWith('SKIP:'))
  const verdict = lines.filter(line => /PASSED|FAILED \(\d+ failing\)|^# (?:pass|fail) \d+|^ℹ (?:tests|pass|fail) \d+/.test(line))
    .map(line => line.replace(/^ℹ /, '')).join(' / ')
  console.log(`\n=== ${label}: rc ${status} — ${verdict || '(no verdict line)'} ===`)
  for (const line of reds) console.error('  ' + line)
  redCount += reds.length
  skipCount += skips.length

  const problems = []
  for (const line of skips) {
    const name = line.slice(6).split(' — ')[0]
    if (!label.startsWith('route-envelope') || !allowed.delete(name)) problems.push('Unexpected skip: ' + name)
    console.warn(line)
  }
  if (lines.some(line => /^(?:# |ℹ )skipped [1-9]/.test(line))) problems.push('Unexpected skipped test in ' + label)
  if (status !== 0 && !reds.length) problems.push(`  HARNESS-EXIT: ${label} (rc ${status}, no red line emitted)`)
  if (!verdict) {
    problems.push(`  HARNESS: ${label} produced no verdict line; last lines of its output:\n    ${lines.slice(-6).join('\n    ')}`)
  } else if (status === 0 && !reds.length && /FAILED \(\d+ failing\)|\bfail [1-9]/.test(verdict)) {
    problems.push(`  HARNESS: ${label} reported failure with a zero exit status`)
  }
  if (verdict && status === 0 && !reds.length && !problems.length && !lines.some(line => pass.test(line))) {
    problems.push(`  HARNESS: ${label} emitted no passing result for this suite`)
  }
  if (error) problems.push(`  harness error running ${label}: ${error.message}`)
  for (const problem of problems) console.error(problem)
  if (problems.length || reds.length) failed++
}

console.log(`\nrun-seams: ${failed} of ${SUITES.length} suite(s) failed, ${redCount} named red(s), ${skipCount} skip(s)`)
if (failed || redCount) fail('seams gate failed — a seam assertion is red or its harness died')
console.log('seams: all suites green with no named reds')
