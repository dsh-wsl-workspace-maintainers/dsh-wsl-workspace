import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import yaml from 'js-yaml'
import { changeOnlyCurrent, joinParts, preview } from './measure-release.mjs'
import { sectionOf } from '../scripts/unwrap-prose.mjs'
import { CATALOG, catalogStats, unitLabel } from '../tests/replay/defects.mjs'

const read = path => readFileSync(path, 'utf8')
const workflow = yaml.load(read('.github/workflows/release-measure.yml'))
const { version } = JSON.parse(read('package.json'))

test('the first Windows jobs are independent and strictly downstream of the real preview', () => {
  assert.deepEqual(workflow.permissions, { contents: 'read' })
  assert.deepEqual(workflow.on, { push: { branches: ['measure/v*'] } })
  const { prepare, replay, drills, readings } = workflow.jobs
  assert.equal(prepare.needs, undefined)
  assert.equal(prepare.steps.at(-3).run, 'node ci/measure-release.mjs preview "$GITHUB_OUTPUT"')
  assert.equal(prepare.steps.at(-2).run, 'node --test ci/l4-observations.test.mjs ci/s7-probe.test.mjs ci/terminal-host.mjs')
  assert.equal(prepare.steps.at(-1).run, 'npm run prepublishOnly')
  for (const job of Object.values(workflow.jobs)) {
    assert.ok(!job.if && !job.permissions && !job['continue-on-error'])
    assert.equal(job.steps[0].with['persist-credentials'], false)
    assert.equal(job.steps[0].with.ref, '${{ github.sha }}')
    for (const step of job.steps) {
      assert.ok(!step['continue-on-error'])
      if (step.run || step.uses !== 'actions/upload-artifact@v4') assert.ok(!step.if)
    }
  }
  for (const [job, kind] of [[replay, 'replay'], [drills, 'drills']]) {
    assert.equal(job.needs, 'prepare')
    assert.equal(job['runs-on'], 'windows-latest')
    assert.equal(job.steps[2].uses, './.github/actions/release-windows')
    assert.ok(job.steps.indexOf(job.steps.find(s => s.id === 'capture')) > 2)
    assert.equal(job.steps.find(s => s.id === 'capture').run, 'node scripts/release-readings.mjs --measure-' + kind)
  }
  assert.equal(drills.steps[3].run, './acceptance/run-drills.ps1 -Root "$PWD"')
  assert.deepEqual(readings.needs, ['prepare', 'replay', 'drills'])
  assert.equal(readings.steps.at(-3).run, 'node scripts/release-readings.mjs --join-measurements')
  assert.match(readings.steps.at(-2).run, /measure-release\.mjs export/)
  assert.equal(readings.steps.at(-1).with['if-no-files-found'], 'error')
  assert.doesNotMatch(JSON.stringify(workflow), /npm (?:publish|pack)|git push|git tag|release create|actions: write/)
})

test('cross-run or partial measurements cannot be joined', () => {
  const live = catalogStats()
  const target = { sha: 'a'.repeat(40), run: '4', attempt: '1', digest: 'b'.repeat(64) }
  const inputs = 'c'.repeat(64)
  const replay = { head: target.sha.slice(0, 7), inputsSha256: inputs, platform: 'win32',
    total: live.replayUnits, caught: live.replayUnits, strict: 1, invariantStrict: 1, variantsTotal: live.replayVariants,
    variantsCaught: live.replayVariants, catalogUnits: live.catalogUnits, catalogVariants: live.catalogVariants,
    gateRuns: live.replayVariants, misses: [],
    probeOnlyUnits: CATALOG.filter(u => !u.variants.some(v => v.replay)).map(unitLabel) }
  const drills = { file: 'drills-2026-12-29T05-46-48-777Z.json', total: live.acceptanceDrills, caught: live.acceptanceDrills, allCaught: true }
  const a = { target, kind: 'replay', value: replay }
  const b = { target, kind: 'drills', value: drills }
  assert.deepEqual(joinParts(target, a, b, inputs), { replay, drills })
  for (const field of Object.keys(target)) {
    const other = { ...target, [field]: 'different' }
    assert.throws(() => joinParts(target, { ...a, target: other }, b, inputs))
    assert.throws(() => joinParts(target, a, { ...b, target: other }, inputs))
  }
  assert.throws(() => joinParts(target, b, a, inputs))
  assert.throws(() => joinParts(target, { ...a, value: { ...replay, probeOnlyUnits: [] } }, b, inputs))
  assert.throws(() => joinParts(target, a, b, 'stale'))
  for (const field of Object.keys(replay)) {
    assert.throws(() => joinParts(target, { ...a, value: { ...replay, [field]: null } }, b, inputs))
  }
  for (const field of Object.keys(drills)) {
    assert.throws(() => joinParts(target, a, { ...b, value: { ...drills, [field]: null } }, inputs))
  }
})

test('both rehearsal consumers reject polluted stdout, stale candidates and incomplete packages', () => {
  const notes = {}
  for (const [lang, file] of [['zh', 'CHANGELOG.zh.md'], ['en', 'CHANGELOG.md']]) {
    notes[lang] = createHash('sha256').update(sectionOf(read(file), version)).digest('hex')
  }
  const pack = { bytes: 100, files: 1, integrity: 'sha512-' + 'a'.repeat(86) + '==' }
  const row = { version, mode: '--prepare', desktop: 'accepted', replay: 'missing', failures: [], notes, pack }
  const a = preview('--prepare', JSON.stringify(row))
  const candidate = { ...row, mode: '--candidate', replay: 'current' }
  assert.deepEqual(preview('--candidate', JSON.stringify(candidate)), a)
  assert.throws(() => preview('--prepare', 'build output\n' + JSON.stringify(row)))
  for (const diff of [{ notes: null }, { pack: null }, { version: 'other' }, { mode: '--prepare' }, { replay: 'historical' }, { desktop: 'unverified' },
    { notes: { ...notes, en: '' } }, { failures: ['pack'] }, { pack: { ...pack, files: 0 } }, { pack: { ...pack, integrity: '' } }]) {
    assert.throws(() => preview('--candidate', JSON.stringify({ ...candidate, ...diff })))
  }
})

test('outside the bound workflow a worker cannot emit a reading or start a Windows replay', () => {
  for (const mode of ['--measure-drills', '--measure-replay', '--join-measurements']) {
    assert.throws(() => execFileSync(process.execPath, ['scripts/release-readings.mjs', mode], {
      stdio: 'pipe', windowsHide: true, env: { ...process.env, GITHUB_ACTIONS: '' },
    }), error => error.status === 1 && !error.stdout.includes('running the replay') && error.stderr.includes('workflow identity'))
  }
})

test('only the target version may change when importing or exporting a reading', () => {
  const before = JSON.stringify({ note: 'fixture', versions: { older: { caught: 1 } } })
  const after = { note: 'fixture', versions: { older: { caught: 1 }, current: { caught: 2 } } }
  const verify = object => changeOnlyCurrent(before, JSON.stringify(object), 'current')
  assert.deepEqual(verify(after), { caught: 2 })
  assert.throws(() => verify({ ...after, note: 'changed' }))
  assert.throws(() => verify({ ...after, extra: 1 }))
  assert.throws(() => verify(JSON.parse(before)))
  delete after.versions.older
  assert.throws(() => verify(after))
})
