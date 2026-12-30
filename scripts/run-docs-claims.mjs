// node scripts/run-docs-claims.mjs [--json report.json]
// The unit bucket checks positive claims. Here a known debt must still
// fail for a measurable reason. A throw used to count as outstanding debt
// and let an unreadable source pass, so classify it first.
import { classifyClaims, APPLICABLE_CLAIMS, DECLARED_RED_CLAIMS, GREEN_CLAIMS } from '../tests/parity/claims.mjs'
import { writeFileSync } from 'node:fs'

const observations = []
async function evaluate(claim) {
  try {
    return await claim.run()
  } catch (error) {
    return { evaluated: false, detail: `could not be evaluated: ${String(error?.message ?? error)}` }
  }
}

for (const claim of APPLICABLE_CLAIMS) {
  const { ok, detail, evaluated } = await evaluate(claim)
  observations.push({ id: claim.id, detail, ok, evaluated: evaluated !== false, declared: claim.debt !== null })
}

const { undeclared, regressions, unevaluable, owed, paid } = classifyClaims(observations)
const details = rows => rows.map(({ id, detail }) => ({ id, detail }))
const report = {
  claims: observations.length,
  mustHold: GREEN_CLAIMS.length,
  declaredRed: DECLARED_RED_CLAIMS.length,
  held: undeclared.filter(o => o.evaluated && o.ok).length,
  regressions: details(regressions),
  notEvaluated: details(unevaluable),
  owed: details(owed),
  retired: details(paid),
}
const debts = new Map(DECLARED_RED_CLAIMS.map(c => [c.id, c.debt]))
console.log(`docs-claims: ${report.claims} claim(s) — ${report.mustHold} must hold, ${report.declaredRed} declared red`)
console.log(`  held: ${report.held}/${report.mustHold}`)
if (regressions.length > 0) {
  console.error(`\nFAILED (${regressions.length}) — a claim that must hold does not:`)
  for (const o of regressions) console.error(`  ✗ ${o.id}\n      ${o.detail}`)
} else {
  console.log('  FAILED: none')
}

if (unevaluable.length > 0) {
  console.error(`\nNOT EVALUATED (${unevaluable.length}) — the gate could not read what it claims to `
    + 'check. This is neither a regression nor a debt; it is an unmeasured claim, and it is red '
    + 'because a gate that did not run must not read as agreement:')
  for (const o of unevaluable) console.error(`  ∅ ${o.id}${debts.has(o.id) ? ' (declared red)' : ''}\n      ${o.detail}`)
}

if (owed.length > 0) {
  console.log(`\nOWED (${owed.length}) — declared red, evaluated, and still true:`)
  for (const o of owed) {
    const debt = debts.get(o.id)
    console.log(`  ○ ${o.id}`)
    console.log(`      ${o.detail}`)
    console.log(`      owed:   ${debt.owed}`)
    console.log(`      repair: ${debt.repair}`)
  }
}

if (paid.length > 0) {
  console.error(`\nRETIRED (${paid.length}) — declared red that now passes; the product was changed, `
    + 'so remove the declaration from tests/parity/claims.mjs in the same commit:')
  for (const o of paid) console.error(`  ! ${o.id} — ${o.detail}`)
}
const flag = process.argv.indexOf('--json')
if (flag > 0 && process.argv[flag + 1]) {
  writeFileSync(process.argv[flag + 1], `${JSON.stringify(report, null, 2)}\n`, 'utf8')
}

const red = regressions.length > 0 || paid.length > 0 || unevaluable.length > 0
if (red) {
  console.error(`\ndocs-claims: RED — expected 0 regressions, 0 retired declarations and 0 unevaluated `
    + `claims; saw ${regressions.length}, ${paid.length} and ${unevaluable.length}`)
} else {
  console.log(`\ndocs-claims: GREEN — ${owed.length} red(s) are exactly the declared ones, and every `
    + 'claim was evaluated')
}
process.exit(red ? 1 : 0)
