// Exercise the registry independently of the runner. An unmeasured claim
// must never look like a passing assertion or a debt still owed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hostConst, objectBody, panelText, subjectExists } from './parity/derive.mjs'
import {
  classifyClaims, APPLICABLE_CLAIMS, APPLICABLE_WATCHED_CONSTANTS, CLAIMS, DECLARED_RED_CLAIMS,
  GREEN_CLAIMS, INAPPLICABLE_CLAIMS,
} from './parity/claims.mjs'
import { zh, en } from '../src/client/locales.ts'

const ABSENCE_CLAIMS = [
  'panel-does-not-present-pty-as-the-default-bash',
  'panel-denies-run-in-background',
  'panel-claims-a-ten-second-cache',
]

test('every claim has the shape the runners index it by', () => {
  const ids = new Set()
  for (const claim of APPLICABLE_CLAIMS) {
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
    const claim = CLAIMS.find(entry => entry.id === id)
    assert.ok(claim !== undefined, `${id} is registered as an absence claim but is not in CLAIMS`)
    assert.ok(claim.requires.length > 0,
      `${id} asserts an absence with no anchor, so deleting the paragraph it polices would make it `
      + 'report success about a document that says nothing')
  }
})

test('every anchor matches the panel as it stands', () => {
  const text = { zh: panelText(zh), en: panelText(en) }
  for (const { id: claimId, requires } of APPLICABLE_CLAIMS) {
    for (const anchor of requires) {
      assert.ok(anchor.pattern.test(text[anchor.lang]),
        `${claimId}: the ${anchor.lang} anchor ${String(anchor.pattern)} does not match the panel — `
        + `it was looking for ${anchor.why}`)
    }
  }
})

// The 📘 uses two UTF-16 positions. A code-point mask used to shift the
// following match and return blanks instead of the source string.
const COVERAGE_ID = 'every-watched-constant-is-claimed'
test('the completeness half is populated', () => {
  assert.equal(hostConst('tests/docs-debt.test.mjs', 'COVERAGE_ID'), 'every-watched-constant-is-claimed')
  assert.ok(APPLICABLE_WATCHED_CONSTANTS.length >= 4,
    `${APPLICABLE_WATCHED_CONSTANTS.length} watched constant(s); the coverage that makes a deleted claim `
    + 'visible is only as wide as this list')
  assert.ok(CLAIMS.some(claim => claim.id === COVERAGE_ID),
    'no claim covers the watched constants, so deleting one would go unnoticed')
  for (const [file, name] of APPLICABLE_WATCHED_CONSTANTS) {
    assert.ok(Number.isInteger(hostConst(file, name)), `${file}#${name} did not derive to a number`)
  }
})

test('the registry retains the required checks', () => {
  assert.ok(GREEN_CLAIMS.length >= 8,
    `${GREEN_CLAIMS.length} claim(s) must hold; an empty set reports the same green as one that all hold`)
  assert.equal(GREEN_CLAIMS.length + DECLARED_RED_CLAIMS.length, APPLICABLE_CLAIMS.length)
})

test('a constant that is not there throws instead of resolving to nothing', () => {
  assert.throws(() => hostConst('src/host/wsl-skills.ts', 'NO_SUCH_CONSTANT'), /NO_SUCH_CONSTANT/)
  assert.throws(() => hostConst('src/host/no-such-file.ts', 'ANYTHING'), /no-such-file/)
})

test('an object body that is not there throws, and a nested one is not mistaken for the whole', () => {
  assert.throws(() => objectBody('src/host/wsl-jobs.ts', /no_such_key:\s*\{/), /no_such_key/)

  // Balance and trailing keys detect a truncated nested object even on a smaller schema.
  const parameters = objectBody('src/host/wsl-jobs.ts', /parameters:\s*\{/)
  let depth = 0
  for (const character of parameters) {
    if (character === '{') depth++
    else if (character === '}') depth--
    assert.ok(depth >= 0, 'the body closed before it opened, so it is a fragment')
  }
  assert.equal(depth, 0, `brace matching returned ${parameters.length} characters that do not balance`)
  for (const key of ['command', 'workdir']) {
    assert.match(parameters, new RegExp(`${key}:`),
      `the body stops before \`${key}\`, which is the fragment this guards against`)
  }
})

test('a claim whose subject is absent here is neither passing nor failing', () => {
  // #51 added stdin and bash. Keep their subject annotations when present.
  assert.ok(INAPPLICABLE_CLAIMS.every(claim => claim.not_applicable_without !== undefined),
    'an incomparable claim must name the subject it is waiting for')
  assert.ok(INAPPLICABLE_CLAIMS.every(claim => !subjectExists(claim.not_applicable_without)),
    'a claim is listed as incomparable although its subject is right here — compare it instead')
  for (const claim of APPLICABLE_CLAIMS) {
    assert.ok(claim.not_applicable_without === undefined || subjectExists(claim.not_applicable_without),
      `${claim.id} is being compared, so its subject must exist`)
  }
})

test('owed, retired, unevaluable and newly failing claims remain distinct without real defects', () => {
  const rows = [
    { declared: true, evaluated: true, ok: false },
    { declared: true, evaluated: true, ok: true },
    { declared: true, evaluated: false, ok: false },
    { declared: false, evaluated: true, ok: false },
    { declared: false, evaluated: true, ok: true },
    { declared: false, evaluated: false, ok: false },
  ]
  const { owed, paid, unevaluable, regressions } = classifyClaims(rows)
  assert.deepEqual(owed, [rows[0]])
  assert.deepEqual(paid, [rows[1]])
  assert.deepEqual(unevaluable, [rows[2], rows[5]])
  assert.deepEqual(regressions, [rows[3]])
})

test('the help describes background mode and any remaining debt still fails its check', async () => {
  for (const lang of [zh, en]) assert.match(lang['help.usage.body'], /run_in_background: true/)
  for (const claim of DECLARED_RED_CLAIMS) {
    let verdict
    try {
      verdict = await claim.run()
    } catch (error) {
      assert.fail(`declared red ${claim.id} threw rather than being evaluated: ${error?.message ?? error}`)
    }
    assert.equal(verdict.ok, false,
      `declared red ${claim.id} evaluated as passing — the debt was paid, so remove its declaration `
      + 'from tests/parity/claims.mjs in the same commit')
  }
})
