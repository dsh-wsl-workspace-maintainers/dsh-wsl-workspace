import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateMutationReport } from '../scripts/mutation-gate.mjs'
import { observedFailure, runGate } from '../scripts/mutation-engine.mjs'

const row = (canonical, verdict = 'caught', risk = 'S-APPARATUS/fail-closed-empty') => ({ canonical, verdict, risk })

test('mutation gate requires every high-risk plant and the overall floor', () => {
  assert.equal(evaluateMutationReport({ rows: [row(true), row(false)] }).ok, true)
  assert.equal(evaluateMutationReport({ rows: [row(true), row(true, 'MISS')] }).ok, false)
  assert.equal(evaluateMutationReport({ rows: [row(true), row(false, 'MISS')] }, { minimum: 0.9 }).ok, false)
  assert.equal(evaluateMutationReport({ rows: [row(true), row(false, 'MISS')] }, { minimum: 0.5 }).ok, true)
})

// @risk S-APPARATUS/fail-closed-empty rep=empty:report role=assert
test('mutation gate fails closed on invalid or empty reports', () => {
  assert.equal(evaluateMutationReport({ rows: [row(true, 'INVALID')] }).ok, false)
  assert.equal(evaluateMutationReport({ rows: [] }).ok, false)
  assert.equal(evaluateMutationReport(null).ok, false)
})

// @risk S-APPARATUS/timeout-observed rep=shape:timeout-red role=assert
// @risk S-APPARATUS/fail-closed-empty rep=empty:report role=negative
test('a timeout after an observed test failure is a catch; a silent timeout is an error', () => {
  assert.equal(observedFailure('✖ a healthy install draws no error row\n'), true)
  assert.equal(observedFailure('AssertionError: expected null\n'), true)
  assert.equal(observedFailure('spawnSync ETIMEDOUT\n'), false)
  assert.equal(observedFailure('all tests passed\n'), false)
})

// @risk S-APPARATUS/empty-highrisk rep=empty:highrisk role=assert
test('a report with no canonical row is not a pass', () => {
  assert.equal(evaluateMutationReport({ rows: [row(false)] }).ok, false)
  assert.equal(evaluateMutationReport({ rows: [row(true)] }).ok, true)
})

test('a canonical row without a declared seam/class is not a pass', () => {
  assert.equal(evaluateMutationReport({ rows: [{ canonical: true, verdict: 'caught' }] }).ok, false)
  assert.equal(evaluateMutationReport({ rows: [{ canonical: true, verdict: 'caught', risk: null }] }).ok, false)
  assert.equal(evaluateMutationReport({ rows: [row(true, 'caught', 'S-NO/class')] }).ok, false)
  assert.equal(evaluateMutationReport({ rows: [row(true, 'caught', 'S-APPARATUS/fail-closed-empty')] }).ok, true)
})

test('a gate timeout terminates its process tree and remains an error without failure output', () => {
  const result = runGate('client', 250)
  assert.equal(result.ok, false)
  assert.equal(result.status, 124)
  assert.equal(result.error, 'ETIMEDOUT')
  assert.equal(result.timedOutAfterFailure, undefined)
})