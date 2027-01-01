import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import yaml from 'js-yaml'
import { decide, fingerprint, runPreflight } from './preflight.mjs'

const workflow = file => yaml.load(readFileSync(new URL(`../.github/workflows/${file}.yml`, import.meta.url), 'utf8'))
const preflight = workflow('acceptance-release')
const release = workflow('release')
const repo = 'dsh-wsl-workspace-maintainers/dsh-wsl-workspace'
const sha = 'b'.repeat(40)
const digest = 'c'.repeat(64)
const now = Date.parse('2026-12-31T12:00:00Z')
const branch = 'release/v1.2.3'
const path = '.github/workflows/acceptance-release.yml'

function fixture(input = { sha, digest }) {
  const { sha, digest } = input
  const ctx = { repo, repoId: 7, sha, tag: 'v1.2.3', digest, now }
  const success = { status: 'completed', conclusion: 'success' }
  const run = {
    ...success, id: 50, workflow_id: 4, path, event: 'push', head_branch: branch, head_sha: sha,
    run_attempt: 1, created_at: '2026-12-31T10:30:00Z', updated_at: '2026-12-31T10:46:00Z',
    repository: { id: 7, full_name: repo }, head_repository: { id: 7, full_name: repo },
  }
  // Use the real workflow's job and step names. A rename cannot silently
  // disable reuse or leave the job policy pointing at a retired gate.
  const jobs = Object.values(preflight.jobs).flatMap(job => (job.strategy?.matrix.group ?? ['']).map(group => {
    const expand = name => name.replace('${{ needs.artifact-identity.outputs.digest }}', digest)
      .replace('${{ matrix.group }}', group)
    return {
      ...success, run_id: 50, run_attempt: 1, head_sha: sha, name: expand(job.name),
      steps: job.steps.map(step => ({ ...success, name: expand(step.name ?? step.uses ?? step.run) })),
    }
  }))
  jobs.forEach((job, i) => { job.id = i + 90 })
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
  'outside the two-hour boundary by one millisecond': f => { f.ctx.now += 30 * 60000 + 1 },
  'finish before creation': f => { f.run.updated_at = '2026-12-31T10:29:00Z' },
  'untrusted workflow id': f => { f.run.workflow_id = f.file.id = 0 },
  'indirect ref': f => { f.ref.object.type = 'tag' },
  'missing date': f => { delete f.run.created_at },
  'wrong dependency or artifact digest': f => { f.ctx.digest = 'f'.repeat(64) },
  'missing drills': f => { f.jobs = f.data.jobs = f.jobs.filter(j => !j.name.includes('D1-D8')); f.data.total_count-- },
  'missing S7': f => { f.data.jobs = f.jobs.filter(j => !j.name.includes('S7')); f.data.total_count-- },
  'missing S6': f => { f.data.jobs = f.jobs.filter(j => !j.name.includes('S6')); f.data.total_count-- },
  'truncated response': f => { f.data.total_count++ },
  'duplicate job': f => { f.jobs[2] = f.jobs[1] },
  'different job SHA': f => { f.jobs[1].head_sha = '' },
  'foreign job': f => { f.jobs[1].run_id++ },
  'wrong attempt': f => { f.jobs[0].run_attempt++ },
  'missing browser arm': f => { f.jobs[1].steps = f.jobs[1].steps.filter(s => !s.name.startsWith('L4 installed')) },
  'duplicate corpus': f => { f.jobs.at(-1).steps.push({ ...f.jobs.at(-1).steps.find(s => s.name === 'Corpus drills') }) },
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

test('every declared step requires an independent completed record including at confirmation', async () => {
  const f = fixture()
  f.ctx.now += 30 * 60000
  assert.equal(await decide(f.ctx, f.get), '50')
  for (const job of f.jobs) {
    const original = job.steps
    for (const step of original) {
      job.steps = original.filter(s => s !== step)
      assert.equal(await decide(f.ctx, f.get), '', step.name)
      await assert.rejects(decide(f.ctx, f.get, '50'))
    }
    job.steps = original
  }
  for (const job of Object.values(preflight.jobs)) {
    assert.ok(job.steps.every(step => step.name))
    assert.equal(new Set(job.steps.map(s => s.name)).size, job.steps.length)
  }
})

test('the checked-out package, policy, dependency pins, locks and extra output files affect the binding', t => {
  const root = mkdtempSync(join(tmpdir(), 'preflight-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim()
  git('init', '-q')
  const files = ['lib/a.js', 'docs/README.md', 'docs/driving.md', 'ci/pinned-deps.json', 'ci/deps/package.json', 'ci/deps/package-lock.json',
    'ci/deps-conflict/package.json', 'ci/deps-conflict/package-lock.json', 'package-lock.json', path, 'ci/preflight.mjs',
    '.github/actions/release-windows/action.yml', 'acceptance/prepare-core.ps1', 'acceptance/lib/l4-plan.ps1', 'acceptance/run-l4.ps1']
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), 'original')
  }
  writeFileSync(join(root, 'package.json'), '{"files":["lib","docs/driving.md"]}')
  git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@invalid', 'commit', '-qm', 'fixture')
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
  assert.deepEqual(publish.permissions, { contents: 'write', 'id-token': 'write', actions: 'read' })
  assert.deepEqual(preflight.permissions, { contents: 'read' })
  const early = preflight.jobs['artifact-identity'].steps
  assert.equal(early[0].with['fetch-depth'], 0)
  const prepare = early.findIndex(s => s.run === 'node ci/measure-release.mjs candidate')
  const tools = early.findIndex(s => s.run === 'node ci/release-guard.mjs tools')
  assert.ok(tools > early.findIndex(s => s.run === 'node ci/install-pinned.mjs') && tools < prepare)
  assert.equal(early[tools].if, "steps.identity.outputs.legacy != 'true'")
  assert.ok(prepare > early.findIndex(s => s.run === 'node ci/install-pinned.mjs'))
  assert.ok(prepare < early.findIndex(s => s.run === 'node acceptance/run-l0.mjs'))
  const cross = preflight.jobs['cross-system-e2e'].steps
  assert.deepEqual(cross.at(-1).with.path.trim().split('\n'), [2, 3, 4].map(n => `acceptance/results/l${n}-*.json`))
  for (const job of Object.values(preflight.jobs)) {
    assert.equal(job.permissions, undefined)
    if (job['runs-on'] === 'windows-latest') {
      assert.equal(job.steps.filter(s => s.uses === './.github/actions/release-windows').length, 1)
      assert.match(job.steps[2].run, /node ci\/preflight\.mjs verify/)
      assert.equal(job.steps[3].uses, './.github/actions/release-windows')
    } else assert.equal(job.steps.filter(s => s.uses === 'actions/cache@v4').length, 1)
  }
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
    assert.equal(job.steps[0].with.ref, job === preflight.jobs['artifact-identity']
      ? '${{ inputs.ref || github.sha }}' : '${{ needs.artifact-identity.outputs.sha }}')
    for (const step of job.steps.filter(s => s.run)) {
      assert.ok(!step['continue-on-error'])
      if (['node ci/measure-release.mjs candidate', 'node ci/release-guard.mjs tools'].includes(step.run)) {
        assert.equal(step.if, "steps.identity.outputs.legacy != 'true'")
      } else assert.equal(step.if, undefined)
    }
  }
  const windows = preflight.jobs['cross-system-e2e'].steps.map(s => s.run)
  const browser = preflight.jobs.browser
  assert.equal(browser.strategy['fail-fast'], false)
  assert.deepEqual(browser.strategy.matrix.group, ['S1-S2-S3-S7', 'S1-S4-S5-S6'])
  assert.equal(browser.needs, 'artifact-identity')
  const execute = browser.steps.find(step => step.run?.includes('run-l4.ps1'))
  assert.equal(execute.env.GROUP, '${{ matrix.group }}')
  assert.match(execute.run, /Get-L4Group \$env:GROUP/)
  assert.match(execute.run, /run-l4\.ps1 -Root "\$PWD" -Only \$probes/)
  assert.ok(windows.includes('node acceptance/run-l2.mjs'))
  assert.ok(windows.includes('./acceptance/run-l3.ps1 -Root "$PWD"'))
  const nightly = Object.values(workflow('acceptance-nightly').jobs).flatMap(job => job.steps)
  assert.ok(nightly.some(step => step.run === './acceptance/run-l4.ps1 -Root "$PWD"'))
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

test('the checkout binds, verifies, selects and confirms the identical run or blocks publication', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'receipt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const actual = fingerprint(head)
  const output = join(dir, 'out')
  const env = {
    GITHUB_EVENT_NAME: 'push', GITHUB_REF_TYPE: 'branch', GITHUB_REF: 'refs/heads/' + branch,
    GITHUB_REPOSITORY: repo, GITHUB_REPOSITORY_ID: '7', GITHUB_SHA: head, GITHUB_WORKFLOW_SHA: head,
    GITHUB_WORKFLOW_REF: `${repo}/${path}@refs/heads/${branch}`, GITHUB_OUTPUT: output,
    GITHUB_STEP_SUMMARY: join(dir, 'summary'),
  }
  await runPreflight('bind', env)
  assert.equal(readFileSync(output, 'utf8'), `digest=${actual}\n`)
  await runPreflight('verify', { ...env, EXPECTED_DIGEST: actual })
  await assert.rejects(runPreflight('bind', { ...env, GITHUB_WORKFLOW_SHA: sha }), /match the push/)
  await assert.rejects(runPreflight('verify', { ...env, EXPECTED_DIGEST: digest }), /differ/)
  const tag = { ...env, GITHUB_REF_TYPE: 'tag', GITHUB_REF: 'refs/tags/v1.2.3', RELEASE_TAG: 'v1.2.3',
    GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/release.yml@refs/tags/v1.2.3` }
  const api = fixture({ sha: head, digest: actual })
  t.mock.method(Date, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async url => {
    const prefix = `https://api.github.com/repos/${repo}/`
    assert.ok(url.startsWith(prefix))
    return { ok: true, json: () => api.get(url.slice(prefix.length)) }
  })
  await runPreflight('select', tag)
  assert.match(readFileSync(output, 'utf8'), /receipt=50\n$/)
  const confirm = () => runPreflight('confirm', { ...tag, EXPECTED_RUN: '50' })
  await confirm()
  await assert.rejects(runPreflight('confirm', tag), /invalid release context/)
  for (const change of [{ GITHUB_SHA: sha }, { GITHUB_WORKFLOW_SHA: sha }, { GITHUB_WORKFLOW_REF: path },
    { GITHUB_REF: 'refs/tags/v1.2.4' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' }]) {
    await assert.rejects(runPreflight('select', { ...tag, ...change }), /invalid release context/)
  }
  api.run.run_attempt++
  await runPreflight('select', tag)
  assert.match(readFileSync(output, 'utf8'), /receipt=\n$/)
  await assert.rejects(confirm(), /changed or expired/)
})

test('release setup joins every worker, pins WSL2 and retains the verified fallback', () => {
  const action = yaml.load(readFileSync('.github/actions/release-windows/action.yml', 'utf8'))
  assert.equal(action.runs.steps.length, 6)
  const steps = action.runs.steps.filter(s => s.if !== "inputs.legacy == 'true'")
  assert.equal(action.runs.using, 'composite')
  assert.equal(steps.length, 5)
  assert.match(steps[0].run, /prepare-core\.ps1 -ReleaseOnly -Start Setup/)
  assert.equal(steps[1].uses, 'actions/cache@v4')
  assert.equal(steps[1].with.path, 'ci/deps/node_modules')
  assert.equal(steps[2].run, './acceptance/prepare-core.ps1 -ReleaseOnly')
  assert.equal(steps[2].id, 'prepare')
  assert.equal(steps[3].uses, 'Vampire/setup-wsl@v3')
  assert.equal(steps[3].with.distribution, 'Ubuntu-24.04')
  assert.match(steps[4].run, /provision-wsl\.ps1 -Distro Ubuntu-24\.04 -WslVersion 2/)
  for (const [i, step] of steps.entries()) {
    assert.equal(step.if, i >= 3 ? "inputs.legacy == 'true' || steps.prepare.outputs.imported != 'true'"
      : i === 1 ? undefined : "inputs.legacy != 'true'")
    assert.equal(step['continue-on-error'], undefined)
  }
  const worker = readFileSync('acceptance/prepare-core.ps1', 'utf8')
  for (const required of ['npm.cmd ci', 'node ci/install-pinned.mjs', 'Wait-Worker Install', 'Wait-Worker Provision',
    'Get-AcceptanceNpmHost', 'Import-UbuntuImage', 'provision-wsl.ps1 -Distro Ubuntu-24.04 -WslVersion 2']) {
    assert.ok(worker.includes(required), required)
  }
})

test('manual repair pins every job and restores only the missing runner helpers for the pre-split workflow', () => {
  const identity = preflight.jobs['artifact-identity']
  const bind = identity.steps.find(s => s.id === 'identity')
  assert.equal(identity.outputs.sha, '${{ steps.identity.outputs.sha }}')
  assert.equal(identity.outputs.legacy, '${{ steps.identity.outputs.legacy }}')
  assert.equal(bind.if, undefined)
  assert.equal(bind.shell, 'pwsh')
  assert.match(bind.run, /GITHUB_EVENT_NAME -ceq 'workflow_dispatch' -and/)
  assert.match(bind.run, /git rev-parse HEAD:\.github\/workflows\/acceptance-release.yml/)
  assert.match(bind.run, /53ba74423783576e20e315ad6d4efec871750f9c/)
  assert.match(bind.run, /node ci\/preflight.mjs bind/)
  assert.match(bind.run, /sha=\$sha/)
  for (const job of Object.values(preflight.jobs).filter(j => j['runs-on'] === 'windows-latest')) {
    const [checkout, , verify, setup] = job.steps
    assert.equal(checkout.with.ref, '${{ needs.artifact-identity.outputs.sha }}')
    assert.equal(checkout.with['fetch-depth'], "${{ needs.artifact-identity.outputs.legacy == 'true' && '0' || '1' }}")
    assert.equal(verify.if, undefined)
    assert.equal(verify.env.EXPECTED_SHA, checkout.with.ref)
    assert.equal(verify.env.LEGACY, '${{ needs.artifact-identity.outputs.legacy }}')
    assert.match(verify.run, /git rev-parse HEAD\) -cne \$env:EXPECTED_SHA/)
    assert.match(verify.run, /GITHUB_EVENT_NAME -cne 'workflow_dispatch'/)
    assert.match(verify.run, /git restore --source=\$env:GITHUB_WORKFLOW_SHA --worktree -- \.github\/actions\/release-windows\/action.yml acceptance\/lib\/l4-plan.ps1\n/)
    assert.match(verify.run, /else \{\s+node ci\/preflight.mjs verify/)
    assert.equal(setup.with.legacy, verify.env.LEGACY)
    assert.equal(setup.if, undefined)
  }
  const action = yaml.load(readFileSync('.github/actions/release-windows/action.yml', 'utf8'))
  assert.equal(action.inputs.legacy.default, 'false')
  const legacy = action.runs.steps.filter(s => s.if === "inputs.legacy == 'true'")
  assert.equal(legacy.length, 1)
  for (const cmd of ['npm ci', 'node ci/install-pinned.mjs', 'npm i -g pnpm@11']) assert.ok(legacy[0].run.includes(cmd))
  const browser = preflight.jobs.browser.steps.find(s => s.run?.includes('Get-L4Group'))
  assert.match(browser.run, /Test-L4Complete \$report.results \$probes.Count/)
  assert.match(browser.run, /\$report.results\[\$i\].id -cne \$expected/)
  assert.equal(fixture().jobs.length, 5)
})
