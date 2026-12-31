import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import yaml from 'js-yaml'
import { decide, fingerprint } from './preflight.mjs'

const workflow = file => yaml.load(readFileSync(new URL(`../.github/workflows/${file}.yml`, import.meta.url), 'utf8'))
const preflight = workflow('acceptance-release')
const release = workflow('release')
const repo = 'dsh-wsl-workspace-maintainers/dsh-wsl-workspace'
const sha = 'b'.repeat(40)
const digest = 'c'.repeat(64)
const now = Date.parse('2026-12-31T12:00:00Z')
const branch = 'release/v1.2.3'
const path = '.github/workflows/acceptance-release.yml'

function fixture() {
  const ctx = { repo, repoId: 7, sha, tag: 'v1.2.3', digest, now }
  const success = { status: 'completed', conclusion: 'success' }
  const run = {
    ...success, id: 50, workflow_id: 4, path, event: 'push', head_branch: branch, head_sha: sha,
    run_attempt: 1, created_at: '2026-12-31T10:30:00Z', updated_at: '2026-12-31T10:46:00Z',
    repository: { id: 7, full_name: repo }, head_repository: { id: 7, full_name: repo },
  }
  // Use the real workflow's job and step names. A rename cannot silently
  // disable reuse or leave the job policy pointing at a retired gate.
  const jobs = Object.values(preflight.jobs).map((job, i) => ({
    ...success, id: i + 90, run_id: 50, run_attempt: 1, head_sha: sha,
    name: job.name.replace('${{ needs.artifact-identity.outputs.digest }}', digest),
    steps: job.steps.map(step => ({ ...success, name: step.name ?? step.uses ?? step.run })),
  }))
  const file = { id: 4, path, state: 'active' }
  const ref = { ref: `refs/heads/${branch}`, object: { type: 'commit', sha } }
  const page = { total_count: 1, workflow_runs: [run] }
  const data = { total_count: jobs.length, jobs }
  const routes = new Map([
    ['actions/workflows/acceptance-release.yml', file],
    [`git/ref/heads/${branch}`, ref],
    [`actions/workflows/4/runs?branch=release%2Fv1.2.3&event=push&head_sha=${sha}&per_page=1`, page],
    ['actions/runs/50/attempts/1/jobs?per_page=100', data],
  ])
  return { ctx, get: async key => routes.get(key), file, ref, run, page, jobs, data }
}

test('only an exact completed branch preflight can replace the call and be confirmed again', async () => {
  const { ctx, get } = fixture()
  assert.equal(await decide(ctx, get), '50')
  assert.equal(await decide(ctx, get, '50'), '50')
  await assert.rejects(decide(ctx, get, '51'), /changed or expired/)
  const unavailable = async () => { throw Error('timeout') }
  assert.equal(await decide(ctx, unavailable), '')
  await assert.rejects(decide(ctx, unavailable, '50'), /changed or expired/)
})

for (const [label, mutate] of Object.entries({
  'fork caller': f => { f.ctx.repo = 'fork/project' },
  'repository transferred': f => { f.run.repository.id++ },
  'external head': f => { f.run.head_repository.full_name = 'fork/project' },
  'lookalike name': f => { f.file.path = '.github/workflows/other.yml' },
  'different workflow': f => { f.run.workflow_id++ },
  'disabled workflow': f => { f.file.state = 'disabled_manually' },
  'different workflow path': f => { f.run.path += '@other' },
  'moved release branch': f => { f.ref.object.sha = 'a'.repeat(40) },
  'other release': f => { f.run.head_branch = 'release/v1.2.4' },
  'other SHA': f => { f.run.head_sha = 'a'.repeat(40) },
  'pull request': f => { f.run.event = 'pull_request' },
  'manual run': f => { f.run.event = 'workflow_dispatch' },
  'rerun': f => { f.run.run_attempt++ },
  'ambiguous runs': f => { f.page.total_count++ },
  'missing run': f => { f.page.workflow_runs = [] },
  'stale run': f => { f.ctx.now += 31 * 60000 },
  'future run': f => { f.run.updated_at = '2027-01-01T00:00:00Z' },
  'missing date': f => { delete f.run.created_at },
  'wrong dependency or artifact digest': f => { f.ctx.digest = 'f'.repeat(64) },
  'missing drills': f => { f.jobs.pop() },
  'truncated response': f => { f.data.total_count++ },
  'duplicate job': f => { f.jobs[2] = f.jobs[1] },
  'different job SHA': f => { f.jobs[1].head_sha = '' },
  'foreign job': f => { f.jobs[1].run_id++ },
  'wrong attempt': f => { f.jobs[0].run_attempt++ },
  'missing browser arm': f => { f.jobs[1].steps = f.jobs[1].steps.filter(s => !s.name.startsWith('L4 installed')) },
  'duplicate corpus': f => { f.jobs[2].steps.push({ ...f.jobs[2].steps.find(s => s.name === 'Corpus drills') }) },
})) {
  test(`full fallback on ${label}`, async () => {
    const f = fixture()
    mutate(f)
    assert.equal(await decide(f.ctx, f.get), '')
    await assert.rejects(decide(f.ctx, f.get, '50'))
  })
}
for (const verdict of ['failure', 'cancelled', 'skipped', 'timed_out', null]) {
  test(`${verdict} at run, job or step level never authorizes publication`, async () => {
    const f = fixture()
    for (const item of [f.run, ...f.jobs, ...f.jobs.flatMap(job => job.steps)]) {
      item.conclusion = verdict
      assert.equal(await decide(f.ctx, f.get), '')
      item.conclusion = 'success'
    }
  })
}

test('the checked-out package, policy, dependency pins, locks and extra output files affect the binding', t => {
  const root = mkdtempSync(join(tmpdir(), 'preflight-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim()
  git('init', '-q')
  const files = ['lib/a.js', 'ci/pinned-deps.json', 'ci/deps/package.json', 'ci/deps/package-lock.json',
    'ci/deps-conflict/package.json', 'ci/deps-conflict/package-lock.json', 'package-lock.json', path, 'ci/preflight.mjs']
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), 'original')
  }
  writeFileSync(join(root, 'package.json'), '{"files":["lib"]}')
  git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
  const head = git('rev-parse', 'HEAD')
  const initial = fingerprint(head, root)
  assert.throws(() => fingerprint(sha, root))
  for (const file of files) {
    writeFileSync(join(root, file), 'modified')
    assert.notEqual(fingerprint(head, root), initial, file)
    writeFileSync(join(root, file), 'original')
  }
  writeFileSync(join(root, 'lib/untracked.js'), '')
  assert.notEqual(fingerprint(head, root), initial)
})

test('preflight checks out a SHA, keeps all live gates mandatory and grants writes only to publish', () => {
  const { plan, publish, 'release-acceptance': full } = release.jobs
  assert.deepEqual(release.permissions, { contents: 'read' })
  assert.deepEqual(plan.permissions, { contents: 'read', actions: 'read' })
  assert.deepEqual(full.permissions, { contents: 'read' })
  assert.equal(plan.steps.find(s => s.id === 'select').if, "github.event_name == 'push'")
  assert.equal(full.needs, 'plan')
  assert.equal(full.if, "needs.plan.outputs.receipt == ''")
  assert.equal(full.with.ref, '${{ needs.plan.outputs.sha }}')
  assert.deepEqual(publish.needs, ['plan', 'release-acceptance'])
  assert.equal(publish.if.trim(), "!cancelled() && needs.plan.result == 'success' && " +
    "((github.event_name == 'push' && needs.plan.outputs.receipt != '' && needs.release-acceptance.result == 'skipped') || " +
    "(needs.plan.outputs.receipt == '' && needs.release-acceptance.result == 'success'))")
  const confirm = publish.steps.findIndex(s => s.run === 'node ci/preflight.mjs confirm')
  assert.ok(confirm > 0 && confirm < publish.steps.findIndex(s => s.run?.includes('npm publish --registry')))
  assert.equal(publish.steps[confirm].if, "needs.plan.outputs.receipt != ''")
  assert.equal(publish.steps[confirm].env.EXPECTED_RUN, '${{ needs.plan.outputs.receipt }}')
  for (const run of ['verify-lib-sync.mjs', 'npm run build', 'verify-install.mjs', 'check-desktop-trigger.mjs', 'test:readings']) {
    assert.ok(publish.steps.slice(0, confirm).some(s => !s.if && s.run?.includes(run)), run)
  }
  for (const job of Object.values(preflight.jobs)) {
    assert.ok(!job.if && !job['continue-on-error'])
    assert.equal(job.steps[0].with.ref, '${{ inputs.ref || github.sha }}')
    for (const step of job.steps.filter(s => s.run)) {
      assert.ok(!step['continue-on-error'])
      if (step.run.startsWith('node ci/preflight.mjs ')) assert.equal(step.if, "github.event_name != 'workflow_dispatch'")
      else assert.equal(step.if, undefined)
    }
  }
  const windows = preflight.jobs['cross-system-e2e'].steps.map(s => s.run)
  assert.ok(windows.includes('./acceptance/run-l4.ps1 -Root "$PWD"'))
  assert.ok(windows.includes('./acceptance/run-l4.ps1 -Root "$PWD" -SubprocessRealm -Only p16-s1-normal.mjs'))
  assert.doesNotMatch(JSON.stringify(workflow('ci')), /run-l4\.ps1/)
})

test('all workflow dependencies resolve without cycles and the publish path has no nightly dependency', () => {
  for (const file of ['ci', 'acceptance-release', 'acceptance-nightly', 'release']) {
    const { jobs } = workflow(file)
    const seen = new Set()
    function visit(id, ancestors = []) {
      assert.ok(Object.hasOwn(jobs, id), `${file} missing ${id}`)
      assert.ok(!ancestors.includes(id), `cycle through ${id}`)
      if (seen.has(id)) return
      for (const dep of [jobs[id].needs ?? []].flat()) visit(dep, [...ancestors, id])
      seen.add(id)
    }
    for (const id of Object.keys(jobs)) visit(id)
  }
  assert.equal(release.jobs['release-acceptance'].uses, './.github/workflows/acceptance-release.yml')
  assert.deepEqual(Object.keys(release.jobs).sort(), ['plan', 'publish', 'release-acceptance'])
  assert.deepEqual(preflight.on.push.branches, ['release/**'])
  assert.equal(preflight.jobs['cross-system-e2e'].needs, 'artifact-identity')
  assert.equal(preflight.jobs['detection-drills'].needs, 'artifact-identity')
  const checks = release.jobs.publish.steps.find(s => s.run?.includes('actions/runs?'))
  for (const field of ['actions/workflows/ci.yml', '.workflow_id', '.head_repository.id', '.head_sha == $sha']) {
    assert.ok(checks.run.includes(field))
  }
})
