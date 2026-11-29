import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_VARIANT_FAILURES, MAX_VARIANT_REASON_CHARS, capFailures, displayReason } from '../src/shared/variant-message.ts'

// @risk S-PRESET/reason-cap rep=at:300 role=assert
test('a 300-code-point reason is kept; 301 is marked as cut', () => {
  const exact = 'x'.repeat(MAX_VARIANT_REASON_CHARS)
  assert.equal(displayReason(exact), exact, 'exactly at the ceiling is not truncated')

  const over = 'x'.repeat(MAX_VARIANT_REASON_CHARS + 1)
  const shown = displayReason(over)
  assert.equal(Array.from(shown).length, MAX_VARIANT_REASON_CHARS + 1, '300 code points plus the marker')
  assert.ok(shown.endsWith('…'), 'the cut is named rather than silent')
  assert.equal(Array.from(shown).slice(0, MAX_VARIANT_REASON_CHARS).join(''), exact,
    'the first 300 code points are preserved')

  // A cut through a surrogate pair would answer invalid UTF-8; the helper counts code points.
  const astral = '😀'.repeat(MAX_VARIANT_REASON_CHARS + 1)
  const astralShown = displayReason(astral)
  assert.equal(Array.from(astralShown).length, MAX_VARIANT_REASON_CHARS + 1)
  assert.equal(Array.from(astralShown).slice(0, MAX_VARIANT_REASON_CHARS).join(''),
    '😀'.repeat(MAX_VARIANT_REASON_CHARS))
})

// @risk S-PRESET/failure-cap rep=at:16 role=assert
test('exactly 16 failures are kept; the seventeenth is counted, not shown', () => {
  const failures = Array.from({ length: MAX_VARIANT_FAILURES }, (_, index) => ({ id: `wsl-${index}` }))
  const exact = capFailures(failures)
  assert.equal(exact.kept.length, MAX_VARIANT_FAILURES, 'exactly at the ceiling keeps every failure')
  assert.equal(exact.truncated, 0)

  const over = capFailures([...failures, { id: 'wsl-16' }])
  assert.equal(over.kept.length, MAX_VARIANT_FAILURES)
  assert.equal(over.truncated, 1, 'the dropped failure is counted so the dialog can say so')
  assert.equal(over.kept.some(failure => failure.id === 'wsl-16'), false,
    'the cap keeps arrival order and drops the tail')
})