import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { beforePush, checkSource, importedArtifact, validateTools } from './release-guard.mjs'

const source = 'a'.repeat(40), candidate = 'b'.repeat(40)
const archive = 'ci/release-readings.json'
const history = (paths, ancestor = source) => (cmd, ...args) => {
  if (cmd === 'merge-base') {
    assert.deepEqual(args, [source, candidate])
    return ancestor + '\n'
  }
  assert.equal(cmd, 'diff')
  assert.deepEqual(args, ['--no-renames', '--name-only', '-z', source, candidate, '--'])
  return paths.join('\0') + '\0'
}

test('a release candidate requires the archive import and an ancestor, and permits S7-only repairs', () => {
  checkSource(source, candidate, history([archive]))
  checkSource(source, candidate, history([archive, 'acceptance/lib/l4-terminal.mjs', 'ci/terminal-host.mjs']))
  assert.throws(() => checkSource(source, candidate, history([archive], 'c'.repeat(40))), /ancestor/)
  assert.throws(() => checkSource(candidate, candidate, history([archive])), /source/)
  assert.throws(() => checkSource(source, candidate, history(['ci/terminal-host.mjs'])), /scope/)
  for (const path of ['src/index.ts', 'lib/client.js', 'ci/pinned-deps.json', 'acceptance/run-drills.ps1',
    'package-lock.json', 'tests/replay/run.mjs', 'CHANGELOG.md', '.github/workflows/release-measure.yml',
    'ci/preflight.mjs', 'ci/release-guard.mjs', 'acceptance/lib/l4-terminal.mjs\n']) {
    assert.throws(() => checkSource(source, candidate, history([archive, path])), /scope/)
  }
})

test('a modified or foreign measurement file is rejected before any tests or push', () => {
  const row = { sha: source, data: 'fixture', digest: 'source', summary: { version: 'v' } }
  const artifact = JSON.stringify(row)
  const receipt = sha => {
    assert.equal(sha, source)
    return createHash('sha256').update(artifact).digest('hex')
  }
  assert.deepEqual(importedArtifact(artifact, receipt), row)
  for (const field of ['data', 'digest', 'summary']) {
    assert.throws(() => importedArtifact(JSON.stringify({ ...row, [field]: null }), receipt), /exact artifact/)
  }
  assert.throws(() => importedArtifact(artifact, () => 'wrong'), /exact artifact/)
  assert.throws(() => importedArtifact('{"sha":"../"}', () => assert.fail()), /exact artifact/)
  for (const args of [['candidate'], ['measure', 'unexpected'], ['publish'], ['tools']]) {
    assert.throws(() => beforePush(...args), /mode or artifact/)
  }
})

test('the pinned conversion, reminders and cross-session controls must all run without skips', () => {
  const lines = ['ok 1 - the first S7 tool survives the host pre-step reminder on the wire',
    'ok 2 - S7 script and scoped model: context', 'ok 3 - S7 script and scoped model: superseded',
    'ok 4 - a stale or quoted key cannot select a script through reminders',
    '# tests 4', '# pass 4', '# skipped 0']
  assert.equal(validateTools(0, lines.join('\r\n')), 4)
  for (const bad of [...lines.map((_, i) => lines.filter((_, j) => j !== i).join('\n')),
    lines.join('\n').replace('context', 'wrong'), '', '# tests 0\n# pass 0\n# skipped 0']) {
    assert.throws(() => validateTools(0, bad), /incomplete/)
  }
  assert.throws(() => validateTools(1, lines.join('\n')), /incomplete/)
})
