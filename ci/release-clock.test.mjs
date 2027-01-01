import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { summarize } from './release-clock.mjs'

const at = clock => '2026-12-31T' + clock + '+08:00'
const hash = 'a'.repeat(40)
const start = ['start', at('21:53:41'), 'drill']
const preview = ['preview', at('23:18:07')]

test('first preview ends elapsed time, parallel checks count once, controls finish separately', () => {
  const data = summarize([
    start, ['blocked', at('22:04:43'), '1', 'measure'], ['diagnose', at('22:05:00'), '1'],
    ['fix', at('22:10:06'), hash], ['measured', at('22:22:45'), '2'],
    ['candidate', at('22:28:46'), hash], ['ready', at('22:42:01')], ['phase', at('22:42:42'), 'reuse'],
    ['blocked', at('22:43:31'), '3', 'pack'], ['diagnose', at('22:43:32'), '3'],
    ['candidate', at('23:01:30'), hash], ['ready', at('23:16:34')], ['phase', at('23:17:13'), 'reuse'],
    preview, ['finish', at('23:34:05')],
    ['run', at('23:01:30'), '4', 'nightly', 'cancelled', at('23:20:04')],
    ['run', at('23:01:30'), '5', 'preflight', 'success', at('23:16:34')],
    ['run', at('21:51:00'), '6', 'checks', 'failure', at('21:54:00')],
    ['run', at('23:18:30'), '7', 'control', 'success', at('23:34:05')],
  ])
  assert.deepEqual(data, {
    mode: 'drill', estimated: false, start: start[1], success: preview[1],
    candidates: 2, beforeFirstCandidate: 2105, betweenCandidatePushes: 1964,
    total: 5066, paused: 0, excludingPauses: null, beforeFinalCandidate: 4069, candidateToReady: 904,
    betweenStages: 39, secondStage: 54, afterSuccess: 958, blockedRuns: 2,
    firstBlocked: at('22:04:43'), firstDiagnosticDelay: 17, recordedCloud: 997 + 19,
  })
})

test('an estimated start and explicit pauses survive midnight without treating gaps as breaks', () => {
  const data = summarize([
    ['estimate', at('23:55:00'), 'live'], ['pause', at('23:56:00')], ['resume', at('23:59:00')],
    ['published', '2027-01-01T00:05:00+08:00'],
  ])
  assert.equal(data.total, 600)
  assert.equal(data.estimated, true)
  assert.equal(data.excludingPauses, 420)
  assert.equal(data.recordedCloud, null)
  assert.equal(data.firstDiagnosticDelay, null)
  assert.equal(summarize([start]).total, null)
})

test('reject reversed, ambiguous and incomplete events and do not record free text', () => {
  const stamp = start[1], pause = ['pause', stamp]
  const workflow = ['run', stamp, '1', 'measure', 'failure', preview[1]]
  for (const rows of [
    [], [start, start], [start, pause, pause], [start, pause, preview], [start, ['resume', stamp]],
    [start, ['published', stamp]], [start, ['diagnose', stamp, '1']], [start, ['finish', stamp]],
    [start, ['candidate', stamp, 'branch']], [start, ['blocked', stamp, '1', 'arbitrary text']],
    [start, ['run', preview[1], '1', 'measure', 'success', stamp]], [start, workflow, workflow],
    [start, ['ready', stamp]], [start, ['phase', stamp, 'manual']], [start, ['pause', at('21:53:40')]],
    [start, ['pause', '2026-02-30T11:22:33+08:00']], [start, preview, preview],
  ]) assert.throws(() => summarize(rows))
})

test('CLI accepts only a local timeline and persists successful entries under Git', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'release-clock-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const opts = { cwd, stdio: 'pipe', encoding: 'utf8' }
  execFileSync('git', ['init', '-q'], opts)
  const record = (...args) => JSON.parse(execFileSync(process.execPath, [
    join(import.meta.dirname, 'release-clock.mjs'), '20261231-1', ...args,
  ], opts))
  record('start', 'drill', start[1])
  assert.throws(() => record('start', 'live'))
  record('preview', preview[1])
  record('run', '123', 'second', 'success', at('23:17:13'), preview[1])
  const report = record('report')
  assert.equal(report.events.length, 3)
  assert.equal(report.seconds.recordedCloud, 54)
  assert.equal(execFileSync('git', ['status', '--porcelain'], opts), '')
})
