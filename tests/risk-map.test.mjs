import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  checkAddresses, checkCoverage, checkDuplicates, checkOrphans, parseSource,
} from '../scripts/risk-map.mjs'
import { REPRESENTATIVE_KINDS } from '../ci/risk-model.mjs'

const CLASSES = new Map([
  ['S-PROTOCOL/stdin-cap', { key: 'S-PROTOCOL/stdin-cap', coverage: 'test' }],
  ['S-PROTOCOL/frame-tail', { key: 'S-PROTOCOL/frame-tail', coverage: 'test' }],
])

const FIXTURE = [
  "// @risk S-PROTOCOL/stdin-cap rep=at:32768 role=assert",
  "test('an input at the ceiling is accepted', () => {})",
  "// @risk S-PROTOCOL/frame-tail rep=above:20 role=assert",
  "test('every tail is recognised', () => {})",
  "// @risk S-PROTOCOL/stdin-cap rep=at:32768 role=assert",
  "test('the same branch again', () => {})",
  "// @risk S-PROTOCOL/frame-tail rep=ordinary:1 role=assert",
  "test('an ordinary value is not a class', () => {})",
  "for (const claim of CLAIMS) {",
  "  test(claim.id, () => {})",
  "}",
  '',
].join('\n')

test('the parser attaches a pragma to the next test/it and keeps dynamic names countable', () => {
  const parsed = parseSource(FIXTURE, 'fixture.test.mjs')
  assert.deepEqual(parsed.errors, [])
  assert.equal(parsed.checks.length, 4)
  assert.equal(parsed.tests.length, 5, 'four literal tests and one generated test')
  assert.equal(parsed.checks[0].test, 'an input at the ceiling is accepted')
  assert.equal(parsed.checks[1].test, 'every tail is recognised')
  assert.ok(parsed.tests.some(entry => entry.name === '(dynamic@10)'))
})

test('a duplicate is one branch with two asserts', () => {
  const parsed = parseSource(FIXTURE, 'fixture.test.mjs')
  const errors = checkDuplicates(parsed.checks)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /S-PROTOCOL\/stdin-cap@at:32768: duplicate/)
})

test('an ordinary representative is rejected; a boundary or shape is not', () => {
  const parsed = parseSource(FIXTURE, 'fixture.test.mjs')
  const errors = checkAddresses(parsed.checks, CLASSES)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /ordinary:1 has no allowed kind/)
  assert.ok(!REPRESENTATIVE_KINDS.includes('ordinary'))
})

test('an unknown class is rejected', () => {
  const parsed = parseSource("// @risk S-NO/thing rep=at:1 role=assert\ntest('x', () => {})", 'fixture.test.mjs')
  const errors = checkAddresses(parsed.checks, CLASSES)
  assert.match(errors[0], /unknown risk S-NO\/thing/)
})

test('coverage fails closed when a test class has no assert and a replay class has no unit', () => {
  const classes = new Map([
    ['S-PROTOCOL/stdin-cap', { key: 'S-PROTOCOL/stdin-cap', coverage: 'test' }],
    ['S-PROTOCOL/frame-tail', { key: 'S-PROTOCOL/frame-tail', coverage: 'replay' }],
  ])
  const errors = checkCoverage([], [], classes)
  assert.ok(errors.some(error => /stdin-cap: no role=assert/.test(error)))
  assert.ok(errors.some(error => /frame-tail: coverage=replay but no replay unit/.test(error)))
})

test('the orphan ratchet only goes down', () => {
  const parsed = parseSource(FIXTURE, 'fixture.test.mjs')
  assert.deepEqual(checkOrphans(parsed.tests, parsed.checks, { 'fixture.test.mjs': 1 }), [])
  const errors = checkOrphans(parsed.tests, parsed.checks, { 'fixture.test.mjs': 0 })
  assert.equal(errors.length, 1)
  assert.match(errors[0], /1 unannotated test\(s\), ratchet allows 0/)
})

test('a skipped test cannot be an assert, but a live control still may be', () => {
  const skipped = parseSource(
    "// @risk S-PROTOCOL/stdin-cap rep=at:32768 role=assert\ntest.skip('the skipped branch', () => {})",
    'fixture.test.mjs',
  )
  assert.equal(skipped.checks[0].skipped, true)
  const errors = checkAddresses(skipped.checks, CLASSES)
  assert.match(errors[0], /skipped test cannot be role=assert/)
  const control = parseSource(
    "// @risk S-PROTOCOL/stdin-cap rep=at:32768 role=control\ntest.skip('the skipped control', () => {})",
    'fixture.test.mjs',
  )
  assert.deepEqual(checkAddresses(control.checks, CLASSES), [])
})

test('a stray pragma and a pragma on a dynamic test are both red', () => {
  const stray = parseSource("// @risk S-PROTOCOL/stdin-cap rep=at:1 role=assert\nconst x = 1", 'fixture.test.mjs')
  assert.match(stray.errors[0], /not attached to a test\/it/)
  const dynamic = parseSource("// @risk S-PROTOCOL/stdin-cap rep=at:1 role=assert\ntest(claim.id, () => {})", 'fixture.test.mjs')
  assert.match(dynamic.errors[0], /dynamic test name/)
})