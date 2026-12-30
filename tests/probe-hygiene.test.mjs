// #78: loading a second package instance broke instanceof. #92: a probe
// that printed its verdict without exiting timed out and held a native DLL
// open across npm ci. Guard both seam gates and prove each rule on a sample.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { json, read, root } from '../scripts/gate-files.mjs'

const support = join(root, 'tests', 'support')
// Renaming a ticket-prefixed probe used to make it invisible to this check.
// Follow the PR and nightly rosters. Manual host-probe and command-census
// only come under these rules when added to a gate.
const runners = [read('scripts/run-seams.mjs'), json('package.json').scripts?.['test:host-seams'] ?? '']
const names = runners.flatMap(text => Array.from(text.matchAll(/tests\/support\/([\w.-]+\.mjs)/g), m => m[1]))
const probes = [...new Set(names)].filter(name => !name.endsWith('.test.mjs'))

const RULES = [
  {
    id: 'exit-through-finish',
    why: 'a probe that prints a verdict and keeps running reads as a dead suite to a runner that waits on the pipe; `report.mjs` exits for you',
    hook: /process\.exitCode\s*=/,
  },
  {
    id: 'mount-by-mount-row',
    why: 'a loader row naming a host package resolves a second copy of the same file; mount it through `mountedRow`/`mountedPath` so the row and the probe agree on one module',
    hook: /^ {6}name: ['"]@deepseek-ai\//m,
  },
]

test('a probe is named for what it measures, not for the ticket that produced it', () => {
  // Keep issue numbers in headers and docs/CHECK-CATALOG.md.
  const offenders = readdirSync(support).filter(name => /^w\d+-/.test(name))
  assert.deepEqual(offenders, [], `tests/support carries issue-numbered file names: ${offenders.join(', ')}`)
})

test('the gate actually names probes, so a clean scan means something', () => {
  assert.ok(probes.length >= 3, `run-seams names ${probes.length} probe file(s) — a scan over nothing is vacuously green`)
  for (const name of probes) assert.ok(existsSync(join(support, name)), `run-seams names a probe that does not exist: ${name}`)
})

test('no gated probe uses the two shapes the shared helpers replaced', () => {
  const violations = []
  for (const name of probes) {
    const text = read(join(support, name))
    for (const rule of RULES) {
      if (rule.hook.test(text)) violations.push(`${name}: ${rule.id} — ${rule.why}`)
    }
  }
  assert.deepEqual(violations, [], `${violations.length} gated probe(s) bypass the shared instrument:\n  ${violations.join('\n  ')}`)
})

test('every gated probe takes rows from host-closure and exits through report', () => {
  const missing = []
  for (const name of probes) {
    const text = read(join(support, name))
    if (!text.includes("from './report.mjs'")) missing.push(`${name}: does not import ./report.mjs`)
    if (/@deepseek-ai\/dsh-/.test(text) && !text.includes("from './host-closure.mjs'")) {
      missing.push(`${name}: names a host package but does not import ./host-closure.mjs`)
    }
  }
  assert.deepEqual(missing, [], `${missing.length} gated probe(s) re-derive what the shared modules answer:\n  ${missing.join('\n  ')}`)
})

test('the checker catches both shapes in a sample — the rules are not ornament', () => {
  const sample = [
    "      name: '@deepseek-ai/dsh-tool-fs'",
    'process.exitCode = 1',
  ].join('\n')
  const caught = RULES.filter(rule => rule.hook.test(sample)).map(rule => rule.id)
  assert.deepEqual(caught, RULES.map(rule => rule.id), `the sample should trip every rule; it tripped ${caught.join(', ') || '(none)'}`)
})
