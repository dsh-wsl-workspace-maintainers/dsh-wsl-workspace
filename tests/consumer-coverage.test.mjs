// #54 and #78 crossed isolated services from host tools. Require the ledger to
// match both directions, and check actual calls separately from mere mentions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { read, root } from '../scripts/gate-files.mjs'
import { registerConsumerCalls } from './support/consumer-calls.mjs'
import {
  closureRelease, derivedConsumers, harnessIndex, isolatedServices, mentionShapes, sourceMentions,
} from './support/consumer-ledger.mjs'

const LEDGER = join(root, 'docs/CONSUMER-COVERAGE.md')
const hostRelease = closureRelease() ?? '0.0.0'
const services = isolatedServices()
const derived = derivedConsumers(services)
const keyOf = row => `${row.service} x ${row.pkg}`
const actual = new Set(derived.map(keyOf))

// Stable has 30 uncovered pairs out of 43. Alpha adds four. In 0.3.0-rc.3
// the uncalled PTC consumer moves from executor to registry. Five of six
// new pairs are exercised, so the ceiling stays at 34 (see the ledger).
const NOT_COVERED_CEILINGS = [
  { since: '0.2.2-rc.5', value: 30 },
  { since: '0.2.3-alpha.2', value: 34 },
]

function compareVersions(left, right) {
  const parts = value => value.split(/-(.*)/)
  const [a, preA] = parts(left)
  const [b, preB] = parts(right)
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0)
    if (diff) return diff
  }
  if (preA === undefined || preB === undefined) return preA === preB ? 0 : preA === undefined ? 1 : -1
  const p = preA.split('.')
  const q = preB.split('.')
  for (let i = 0; i < Math.min(p.length, q.length); i++) {
    if (p[i] === q[i]) continue
    const numeric = value => /^\d+$/.test(value)
    if (numeric(p[i]) !== numeric(q[i])) return numeric(p[i]) ? -1 : 1
    if (numeric(p[i]) && +p[i] !== +q[i]) return +p[i] - +q[i]
    return p[i] < q[i] ? -1 : 1
  }
  return p.length - q.length
}

/** Parse the ledger's table body: rows whose first cell is a backticked service name. */
function ledgerRows () {
  if (!existsSync(LEDGER)) return []
  return read(LEDGER).split('\n')
    .map(line => /^\|\s*`([a-z][a-z0-9_-]*)`\s*\|\s*`(dsh-[a-z0-9-]+)`\s*\|\s*`([^`]+)`\s*\|\s*(.+?)\s*\|\s*$/.exec(line))
    .filter(match => match !== null)
    .map(match => ({ service: match[1], pkg: match[2], status: match[3], evidence: match[4] }))
}

const rows = ledgerRows()
// Evidence can carry an inclusive lower bound and/or exclusive upper bound.
// A consumer reappearing after retirement must fail the missing-row check.
function rowApplicable (row, release = hostRelease) {
  const [, since, until] = /^(?:since (\S+) )?(?:until (\S+) )?— /.exec(row.evidence) ?? []
  if (until && compareVersions(release, until) >= 0) return false
  if (!since || compareVersions(release, since) >= 0) return true
  return actual.has(keyOf(row))
}
const applicableRows = () => rows.filter(row => rowApplicable(row))
const notCoveredCeiling = () => NOT_COVERED_CEILINGS
  .filter(entry => compareVersions(hostRelease, entry.since) >= 0)
  .at(-1)?.value ?? NOT_COVERED_CEILINGS[0].value

test('version ordering compares numeric prerelease identifiers numerically', () => {
  assert.ok(compareVersions('0.2.3-alpha.10', '0.2.3-alpha.2') > 0)
  assert.ok(compareVersions('0.2.2-rc.10', '0.2.2-rc.5') > 0)
  assert.ok(compareVersions('0.2.3-alpha.2', '0.2.3-alpha.10') < 0)
})

test('a future since cannot hide a consumer present in the current closure', () => {
  const current = derived[0]
  const futureCurrent = { ...current, status: '未挂载', evidence: 'since 99.0.0 — `-`' }
  assert.equal(rowApplicable(futureCurrent), true)
  assert.equal(rowApplicable({ ...futureCurrent, pkg: 'dsh-not-in-closure' }), false)
})

test('retired rows only cover releases in their window', () => {
  const row = { pkg: 'absent', evidence: 'since 0.2.3-alpha.2 until 0.3.0-rc.3 — `-`' }
  assert.equal(rowApplicable(row, '0.2.2-rc.5'), false)
  assert.equal(rowApplicable(row, '0.2.3-alpha.2'), true)
  assert.equal(rowApplicable(row, '0.3.0-rc.3'), false)
  const retired = { ...derived[0], evidence: 'until 0.3.0-rc.3 — `-`' }
  assert.equal(rowApplicable(retired, '0.3.0-rc.2'), true)
  assert.equal(rowApplicable(retired, '0.3.0-rc.5'), false)
})

test('service examples in comments and catalog strings do not count as calls', () => {
  const examples = [
    '/** ctx.fs and get("fs") */',
    `const help = "inject: ['fs']";`,
    '// super(ctx, "fs")',
    'ctx.slots.inject("plugins.item", () => register({ id: "fs" }));',
    'const description = `ctx.fs`;',
  ].join('\n')
  assert.deepEqual(sourceMentions(examples, 'fs'), { property: 0, lookup: 0, inject: 0, provider: 0 })
  const code = [
    'class Example extends Base { static inject = ["fs"]; constructor(ctx) { super(ctx, "fs") } }',
    'const service = ctx.get("fs");',
    'ctx.inject(["fs"], () => {});',
    'Other.inject = { required: ["fs"] };',
    'const text = `file: ${this.ctx.fs.path}`;',
  ].join('\n')
  assert.deepEqual(sourceMentions(code, 'fs'), { property: 1, lookup: 1, inject: 3, provider: 1 })
})

if (compareVersions(hostRelease, '0.3.0-rc.3') >= 0) registerConsumerCalls()

test('the ledger exists and the derivation is not empty, so a green run means something', () => {
  assert.ok(existsSync(LEDGER), `no ledger at ${LEDGER} — a missing table must not read as "nothing to cover"`)
  assert.ok(services.length >= 3,
    `only ${services.length} isolated service names were read from the generated presets (${services.join(', ')}); `
    + 'a world that stops emitting `isolate:` blocks would make every row below vacuously green')
  assert.ok(derived.length >= 20,
    `only ${derived.length} consumer pairs were derived — the pinned host closure is what this reads, `
    + 'and an empty or partial ci/deps must not look like "no consumers"')
})

test('the recall controls hold: each pair we were bitten by is found by two independent shapes', () => {
  // #54: the package that registers `read_image`. #78: the PTC runtime that `run_code` runs on.
  assert.ok(actual.has('fs x dsh-tool-fs'),
    'the extractor lost the `fs` consumer behind issue #54 — the pair is no longer derived, so the gate is blind again')
  assert.ok(actual.has('sandbox x dsh-ptc-runtime-node'),
    'the extractor lost the `sandbox` consumer behind issue #78 — same failure mode, different service')
  // Host packages can rely on injected proxy properties without calling get().
  for (const [id, pkg] of [['fs', 'dsh-tool-fs'], ['sandbox', 'dsh-ptc-runtime-node']]) {
    const shapes = mentionShapes(pkg, id)
    assert.ok(shapes.property > 0, `${pkg} must still be findable through the ctx.${id} property form (read ${shapes.property})`)
    assert.ok(shapes.inject > 0, `${pkg} must still be findable through its inject declaration (read ${shapes.inject})`)
  }
})

test('every pair the code asks for has a ledger row, and no row is left behind', () => {
  const applicable = applicableRows()
  const documented = new Set(applicable.map(keyOf))
  assert.equal(documented.size, applicable.length, 'overlapping ledger rows')
  const missing = derived.filter(row => !documented.has(keyOf(row))).map(keyOf)
  const stale = applicable.filter(row => !actual.has(keyOf(row))).map(keyOf)
  assert.deepEqual(missing, [],
    `${missing.length} host consumer(s) reach across a realm we cut and have no row: ${missing.join(' | ')}. `
    + 'Look at each one before writing it down — that look is the coverage this repository was missing.')
  assert.deepEqual(stale, [],
    `${stale.length} row(s) name a pair the current closure no longer asks for: ${stale.join(' | ')}. `
    + 'A table nobody maintains becomes folklore, which is the failure this gate replaced.')
})

function unsupported({ status, evidence }, mentions) {
  if (status === '挂载未调用') return mentions.length ? null : 'claims a harness mentions it, and none does ()'
  if (status === '未挂载') return mentions.length ? `claims nothing mentions it, but ${mentions.join(', ')} do` : null
  if (status !== '已调用') return `status "${status}" is outside the vocabulary 已调用 / 挂载未调用 / 未挂载`
  if (!mentions.length) return 'claims a real call, but no harness file mentions the package at all'
  const anchor = /`([^`]+?)\s*::\s*([^`]+?)`/.exec(evidence)
  if (!anchor) return 'claims a real call with no `file :: anchor`'
  const [, file, token] = anchor
  if (!existsSync(join(root, file))) return `the evidence file is gone (${file})`
  if (!read(file).includes(token)) return `${file} no longer contains "${token}"`
}

test('each row\'s status is supported by its own evidence', () => {
  const index = harnessIndex(rows.map(row => row.pkg))
  const bad = []
  for (const row of rows) {
    const problem = unsupported(row, index.get(row.pkg))
    if (problem) bad.push(`${keyOf(row)}: ${problem}`)
  }
  assert.deepEqual(bad, [], `${bad.length} ledger row(s) are not supported by their evidence:\n  ${bad.join('\n  ')}`)
})

test('the uncovered count sits at its ceiling, so a new consumer cannot enter quietly', () => {
  const applicable = applicableRows()
  const uncovered = applicable.filter(row => row.status !== '已调用').length
  const ceiling = notCoveredCeiling()
  assert.ok(uncovered <= ceiling,
    `${uncovered} of ${applicable.length} applicable consumer pairs have never been executed, above the ceiling of `
    + `${ceiling} for host ${hostRelease}. A host upgrade added a consumer: probe it first, then decide what it costs.`)
  assert.equal(uncovered, ceiling,
    `${uncovered} uncovered of ${applicable.length} applicable rows for host ${hostRelease}, and the table still says ${ceiling} — `
    + 'a row got covered (lower the ceiling) or the table and the derivation disagree.')
})
