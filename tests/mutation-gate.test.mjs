import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateMutationReport } from '../scripts/mutation-gate.mjs'

const row = (canonical, verdict = 'caught') => ({ canonical, verdict })

test('mutation gate requires every high-risk plant and the overall floor', () => {
  assert.equal(evaluateMutationReport({ rows: [row(true), row(false)] }).ok, true)
  assert.equal(evaluateMutationReport({ rows: [row(true), row(true, 'MISS')] }).ok, false)
  assert.equal(evaluateMutationReport({ rows: [row(true), row(false, 'MISS')] }, { minimum: 0.9 }).ok, false)
  assert.equal(evaluateMutationReport({ rows: [row(true), row(false, 'MISS')] }, { minimum: 0.5 }).ok, true)
})

test('mutation gate fails closed on invalid or empty reports', () => {
  assert.equal(evaluateMutationReport({ rows: [row(true, 'INVALID')] }).ok, false)
  assert.equal(evaluateMutationReport({ rows: [] }).ok, false)
  assert.equal(evaluateMutationReport(null).ok, false)
})
