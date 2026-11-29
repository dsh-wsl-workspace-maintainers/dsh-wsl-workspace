/**
 * Self-check for the claims registry.
 *
 * The registry is the one part of this mechanism a person maintains, so it is the part that can
 * rot. Three things are asserted here, each against a way the gate could go quiet rather than red:
 *
 *  1. **The shape is right.** A claim with no `id`, no `run`, or a `debt` missing its `owed`/`repair`
 *     is a claim that cannot be reported on.
 *  2. **A derivation that misses throws.** `hostConst` and `objectBody` are checked against names
 *     that do not exist: the failure mode being guarded is a derivation that quietly finds nothing
 *     and lets the claim above it report a green nobody earned. This is the shape that actually bit
 *     once — an indentation-anchored regex matched a nested object and a declared red was reported
 *     as already paid.
 *  3. **Both directions of the red arithmetic exist.** A registry whose declared reds are all really
 *     green today cannot be distinguished from one whose debt was paid and left declared, so the
 *     count is asserted to be non-zero *and* the runner's two failure conditions are exercised by
 *     construction: `owed` is a claim that fails, `retired` is one that passes.
 *
 * Run with `node --test --experimental-strip-types tests/docs-debt.test.mjs`.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import yaml from 'js-yaml'
import { TEST_PLAN, testPlanCatalogRows } from '../ci/test-plan.mjs'
import { matrixDocProblems, matrixMarkdown } from '../ci/issue-matrix.mjs'
import { CONTRACTS, LEGACY, PROBES, SEAMS, allClasses } from '../ci/risk-model.mjs'
import {
  boundaryConstants, checkAddresses, checkBoundaries, checkCoverage, checkDuplicates, checkModel,
  checkOrphans, checkProbes, classRows, gapRows, probeRows, scanAnnotations, seamRows,
} from '../ci/risk-map.mjs'
import { UNITS } from '../tests/replay/defects.mjs'
import { subjectExists } from './parity/derive.mjs'
import {
  APPLICABLE_CLAIMS, APPLICABLE_WATCHED_CONSTANTS, CLAIMS, DECLARED_RED_CLAIMS, GREEN_CLAIMS,
  INAPPLICABLE_CLAIMS, WATCHED_CONSTANTS,
} from './parity/claims.mjs'

// Every check below walks the claims **this baseline can compare**. A claim whose subject is absent
// here is neither passing nor failing — checking it anyway asks a question nothing can answer, and
// reports the absence as if it were a defect in the code under test. The inapplicable ones get their
// own check instead, which is the only honest description of them.
const CHECKED = APPLICABLE_CLAIMS
import { hostConst, objectBody, panelText } from './parity/derive.mjs'
import { zh, en } from '../src/client/locales.ts'

/**
 * Claims whose verdict is about the *absence* of a sentence.
 *
 * Each of these answers "is any sentence making this false claim" — and an absence is satisfied by
 * a document that has lost the paragraph entirely, so deleting the help text would silence exactly
 * the claims that police it. They are listed here rather than inferred because the property is
 * about what the claim *means*, and a test that guessed it from the source text of `run` would be
 * guessing.
 */
const ABSENCE_CLAIMS = [
  'panel-does-not-present-pty-as-the-default-bash',
  'panel-denies-run-in-background',
  'panel-claims-a-ten-second-cache',
]

test('every claim has the shape the runners index it by', () => {
  const ids = new Set()
  for (const claim of CHECKED) {
    assert.ok(typeof claim.id === 'string' && claim.id !== '', `a claim has no id: ${JSON.stringify(claim.id)}`)
    assert.ok(!ids.has(claim.id), `duplicate claim id ${claim.id}`)
    ids.add(claim.id)
    assert.ok(typeof claim.issue === 'string' && claim.issue !== '', `${claim.id} has no issue`)
    assert.equal(typeof claim.run, 'function', `${claim.id} has no run()`)
    assert.ok(Array.isArray(claim.requires), `${claim.id} has no requires array`)
    for (const anchor of claim.requires) {
      assert.ok(anchor.lang === 'zh' || anchor.lang === 'en', `${claim.id} anchor names lang ${anchor.lang}`)
      assert.ok(anchor.pattern instanceof RegExp, `${claim.id} anchor is not a RegExp`)
      assert.ok(typeof anchor.why === 'string' && anchor.why.length > 10,
        `${claim.id} anchor does not say what sentence it is looking for`)
    }
    if (claim.debt !== null) {
      assert.ok(typeof claim.debt.owed === 'string' && claim.debt.owed.length > 40,
        `${claim.id} is declared red without saying what is owed`)
      assert.ok(typeof claim.debt.repair === 'string' && claim.debt.repair.length > 40,
        `${claim.id} is declared red without a repair — a debt nobody owes is a shrug`)
    } else {
      assert.equal(claim.debt, null, `${claim.id} has a debt that is neither null nor an object`)
    }
  }
})

test('a claim that asserts an absence carries the sentence it is about', () => {
  for (const id of ABSENCE_CLAIMS) {
    const claim = CHECKED.find(entry => entry.id === id) ?? CLAIMS.find(entry => entry.id === id)
    assert.ok(claim !== undefined, `${id} is registered as an absence claim but is not in CLAIMS`)
    assert.ok(claim.requires.length > 0,
      `${id} asserts an absence with no anchor, so deleting the paragraph it polices would make it `
      + 'report success about a document that says nothing')
  }
})

test('every anchor matches the panel as it stands', () => {
  // An anchor that does not match today holds its claim red forever. That is the intended verdict,
  // but it is worth failing here too, where the message names the anchor rather than the claim.
  const text = { zh: panelText(zh), en: panelText(en) }
  for (const claim of CHECKED) {
    for (const anchor of claim.requires) {
      assert.ok(anchor.pattern.test(text[anchor.lang]),
        `${claim.id}: the ${anchor.lang} anchor ${String(anchor.pattern)} does not match the panel — `
        + `it was looking for ${anchor.why}`)
    }
  }
})

test('the completeness half is populated', () => {
  assert.ok(APPLICABLE_WATCHED_CONSTANTS.length >= 4,
    `${APPLICABLE_WATCHED_CONSTANTS.length} watched constant(s); the coverage that makes a deleted claim `
    + 'visible is only as wide as this list')
  assert.ok(CLAIMS.some(claim => claim.id === 'every-watched-constant-is-claimed'),
    'no claim covers the watched constants, so deleting one would go unnoticed')
  // Every entry must name a constant that exists, or the coverage claim is asking about a ghost.
  for (const [file, name] of APPLICABLE_WATCHED_CONSTANTS) {
    assert.ok(Number.isInteger(hostConst(file, name)), `${file}#${name} did not derive to a number`)
  }
})

test('both halves of the registry are populated', () => {
  assert.ok(GREEN_CLAIMS.length >= 8,
    `${GREEN_CLAIMS.length} claim(s) must hold; an empty set reports the same green as one that all hold`)
  assert.ok(DECLARED_RED_CLAIMS.length >= 1,
    'no declared red is registered, so the runner\'s owed/retired arithmetic is never exercised')
})

test('a constant that is not there throws instead of resolving to nothing', () => {
  assert.throws(() => hostConst('src/host/wsl-skills.ts', 'NO_SUCH_CONSTANT'), /NO_SUCH_CONSTANT/)
  assert.throws(() => hostConst('src/host/no-such-file.ts', 'ANYTHING'), /no-such-file/)
})

test('an object body that is not there throws, and a nested one is not mistaken for the whole', () => {
  assert.throws(() => objectBody('src/host/wsl-jobs.ts', /no_such_key:\s*\{/), /no_such_key/)

  // The regression this guards, stated as a property: the bash tool's `parameters` object must
  // contain the key that lives thousands of characters into it. An indentation-anchored regex
  // returned the first nested object instead and the assertion below would have failed.
  const parameters = objectBody('src/host/wsl-jobs.ts', /parameters:\s*\{/)
  // **Balance**, not size. The regression this guards is a non-greedy regex returning the first
  // nested object instead of the schema, and "long" was standing in for "whole" — a proxy that stops
  // holding on a smaller schema while brace matching is perfectly fine. Counting depth tests the
  // mechanism; the character count was asserting the size of whichever schema the branch carried.
  let depth = 0
  for (const character of parameters) {
    if (character === '{') depth++
    else if (character === '}') depth--
    assert.ok(depth >= 0, 'the body closed before it opened, so it is a fragment')
  }
  assert.equal(depth, 0, `brace matching returned ${parameters.length} characters that do not balance`)
  // The keys that sit after the first nested object: a fragment would stop before them.
  for (const key of ['command', 'workdir']) {
    assert.match(parameters, new RegExp(`${key}:`),
      `the body stops before \`${key}\`, which is the fragment this guards against`)
  }
})

test('a claim whose subject is absent here is neither passing nor failing', () => {
  // The third state, checked. Without it the two shapes are indistinguishable in the report, and one
  // of them is a false accusation: red says the code has a defect it does not have, green says nothing
  // was compared when something was.
  //
  // No requirement that an incomparable claim carries a debt: it is not a defect anyone has agreed
  // to own yet, it is a question this branch cannot ask. What must hold is the other direction — a
  // claim being compared must have a subject that **exists**, or the third state swallows it.
  //
  // The check is `subjectExists(claim.not_applicable_without)`, not "the field is undefined". A claim
  // declares its subject and **keeps** the declaration once the subject arrives — that is the whole
  // mechanism, since a claim keyed by subject resumes without an edit here. #51 brought
  // `src/shared/wsl-stdin.ts` and `src/host/wsl-bash-tool.ts` into existence and both claims came
  // back on their own, which is what this line is here to confirm rather than to re-derive.
  assert.ok(INAPPLICABLE_CLAIMS.every(claim => claim.not_applicable_without !== undefined),
    'an incomparable claim must name the subject it is waiting for')
  assert.ok(INAPPLICABLE_CLAIMS.every(claim => !subjectExists(claim.not_applicable_without)),
    'a claim is listed as incomparable although its subject is right here — compare it instead')
  for (const claim of CHECKED) {
    assert.ok(claim.not_applicable_without === undefined || subjectExists(claim.not_applicable_without),
      `${claim.id} is being compared, so its subject must exist`)
  }
})

test('the check catalogue projects every planned bucket and metadata layer', () => {
  const catalog = readFileSync(new URL('../docs/CHECK-CATALOG.md', import.meta.url), 'utf8')
  const section = catalog.match(/<!-- TEST-PLAN:START -->([\s\S]*?)<!-- TEST-PLAN:END -->/)?.[1]
  assert.ok(section !== undefined, 'CHECK-CATALOG.md has no machine-checked test-plan projection')
  const rows = section.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('| `'))
  assert.deepEqual(rows, testPlanCatalogRows(),
    'the catalogue bucket table must be regenerated from ci/test-plan.mjs after a plan change')
})

// The checks below are the same gates `npm run test:risk-map` runs; keeping them here as well means
// the map's own integrity is locked even when the CLI step is skipped by a narrow local run.
const SCANNED = scanAnnotations()
const CLASSES = new Map(allClasses().map(entry => [entry.key, entry]))

test('the seam model is internally true', () => {
  assert.deepEqual(checkModel().errors, [])
  assert.ok(Object.keys(SEAMS).length >= 12, 'the seam map lost its seams')
  assert.ok(CLASSES.size >= 40, 'the class map lost its branches')
  for (const [id] of Object.entries(CONTRACTS)) {
    assert.ok(Object.values(SEAMS).some(model => model.contracts.includes(id)), `${id} is attached to no seam`)
  }
})

test('every @risk pragma resolves to a declared class and a live test', () => {
  assert.deepEqual(SCANNED.errors, [])
  assert.ok(SCANNED.checks.length >= 50, `only ${SCANNED.checks.length} @risk pragma(s) were found`)
  assert.deepEqual(checkAddresses(SCANNED.checks, CLASSES), [])
  assert.deepEqual(checkDuplicates(SCANNED.checks), [],
    'one branch, two asserts: merge the check or mark the second role=control')
})

test('every class has the evidence its coverage declares', () => {
  assert.deepEqual(checkCoverage(SCANNED.checks, UNITS, CLASSES), [])
})

test('the unannotated ratchet is not exceeded', () => {
  assert.deepEqual(checkOrphans(SCANNED.tests, SCANNED.checks), [])
  assert.ok(Object.keys(LEGACY).length >= 4, 'the ratchet has no files in it')
})

test('every numeric boundary in the enforced surface names a class or a waiver', () => {
  assert.deepEqual(checkBoundaries(boundaryConstants(), undefined, CLASSES), [])
})

test('the check catalogue projects every planned bucket and metadata layer', () => {
  const catalog = readFileSync(new URL('../docs/CHECK-CATALOG.md', import.meta.url), 'utf8')
  const section = catalog.match(/<!-- TEST-PLAN:START -->([\s\S]*?)<!-- TEST-PLAN:END -->/)?.[1]
  assert.ok(section !== undefined, 'CHECK-CATALOG.md has no machine-checked test-plan projection')
  const rows = section.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('| `'))
  assert.deepEqual(rows, testPlanCatalogRows(),
    'the catalogue bucket table must be regenerated from ci/test-plan.mjs after a plan change')
})

test('the probe registry is wired to real files and plan buckets', () => {
  assert.deepEqual(checkProbes(), [])
  assert.ok(Object.keys(PROBES).length >= 12, 'the apparatus probe registry is empty or lost')
  for (const probe of Object.values(PROBES)) {
    assert.ok(SEAMS[probe.seam] !== undefined, `${probe.file} names an unknown seam ${probe.seam}`)
    assert.ok(typeof probe.observes === 'string' && probe.observes.length > 20, `${probe.file} has no observation`)
  }
})

test('the check catalogue projects the seam map, class map and gaps', () => {
  const catalog = readFileSync(new URL('../docs/CHECK-CATALOG.md', import.meta.url), 'utf8')
  const section = marker => catalog.match(new RegExp(`<!-- ${marker}:START -->([\\s\\S]*?)<!-- ${marker}:END -->`))?.[1]
  const rows = marker => {
    const block = section(marker)
    assert.ok(block !== undefined, `CHECK-CATALOG.md has no ${marker} projection`)
    return block.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('| `'))
  }
  assert.deepEqual(rows('TEST-RISK-MAP'), seamRows(),
    'the seam table must be regenerated from ci/risk-model.mjs')
  assert.deepEqual(rows('TEST-PROBE-MAP'), probeRows(),
    'the apparatus probe table must be regenerated from the probe registry')
  assert.deepEqual(rows('TEST-CLASS-MAP'), classRows(SCANNED.checks, UNITS),
    'the class table must be regenerated from the @risk pragmas and the probe registry')
  assert.deepEqual(rows('TEST-RISK-GAPS'), gapRows(),
    'the gap table must name every residual class')
  assert.ok(gapRows().length >= 1, 'a map with no residual gap is claiming the apparatus is complete')
})

test('the matrix document is checked for freshness, not only for status', () => {
  // Kill power: the same document with its title changed must be reported stale. This is the shape
  // that passed green at 3b02270 — the file said 9 classes per-PR for S-SKILLS while the model said
  // 12, and `--check` only ever derived the statuses. The title is used instead of a cell count so
  // this fixture does not break when the model grows.
  const expected = matrixMarkdown()
  const root = mkdtempSync(join(tmpdir(), 'dsh-matrix-doc-'))
  try {
    assert.equal(matrixDocProblems(root, expected).length, 1, 'no committed document at all is not a pass')
    mkdirSync(join(root, 'docs'))
    const file = join(root, 'docs', 'issue-matrix-2099-01-01.md')
    writeFileSync(file, expected.replace('# 2-D inspection matrix', '# 2-D inspection matrix (stale)'), 'utf8')
    const stale = matrixDocProblems(root, expected)
    assert.equal(stale.length, 1)
    assert.match(stale[0], /does not describe this tree/)
    // An older stale snapshot is allowed to stay stale: the newest dated file is the projection.
    writeFileSync(file, expected, 'utf8')
    writeFileSync(join(root, 'docs', 'issue-matrix-2000-01-01.md'), 'stale\n', 'utf8')
    assert.deepEqual(matrixDocProblems(root, expected), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the CI WSL matrix and job budget match the plan', () => {
  const workflow = yaml.load(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'))
  const job = workflow.jobs['wsl-gate']
  const planned = TEST_PLAN.matrices.wsl
  assert.equal(job['runs-on'], planned.runner)
  assert.equal(job['timeout-minutes'], planned.timeoutMinutes)
  assert.equal(job.strategy['fail-fast'], planned.failFast)
  assert.deepEqual(job.strategy.matrix.wslVersion, planned.axes.wslVersion)
  assert.deepEqual(job.strategy.matrix.plane, planned.axes.plane)
  assert.deepEqual(job.strategy.matrix.exclude, planned.exclude)
  assert.equal(job.env.WSL_COMPAT_DISTRO, planned.distribution)
  assert.equal(job.env.WSL_COMPAT_USER, planned.user)
})

test('the four outcomes a claim can have are all reachable from this registry', async () => {
  // An earlier version of this file asserted `declared.every(c => c.debt !== null)` and
  // `GREEN_CLAIMS.every(c => c.debt === null)` and `declared.length + GREEN.length === CLAIMS.length`.
  // All three hold for *any* `CLAIMS` array, because those two exports are filters of it — a test
  // that cannot fail is worse than no test, since it reads as coverage. What actually makes the
  // outcomes reachable is that a real debt exists and is really failing, so that is what is checked:
  // evaluating every declared red here must either fail (the debt is still owed) or throw (the gate
  // cannot read its subject). Both are non-green; neither is silently green.
  assert.ok(DECLARED_RED_CLAIMS.length >= 1, 'no declared red exists, so `owed` and `retired` are unreachable')
  for (const claim of DECLARED_RED_CLAIMS) {
    let verdict
    try {
      verdict = await claim.run()
    } catch (error) {
      // Throwing is the fourth state and the runner reports it as its own red; here it only has to
      // be distinguished from "passes", which is the mistake that let a broken derivation report
      // GREEN while printing `could not be evaluated`.
      assert.fail(`declared red ${claim.id} threw rather than being evaluated: ${error?.message ?? error}`)
    }
    assert.equal(verdict.ok, false,
      `declared red ${claim.id} evaluated as passing — the debt was paid, so remove its declaration `
      + 'from tests/parity/claims.mjs in the same commit')
  }
})
