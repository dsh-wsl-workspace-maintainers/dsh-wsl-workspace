// Reuse GitHub's record of a completed branch push. No cache entry, attached
// report, commit status or workflow display name is a source of authority.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const repository = 'dsh-wsl-workspace-maintainers/dsh-wsl-workspace'
const workflow = '.github/workflows/acceptance-release.yml'
const lifetime = 2 * 60 * 60 * 1000
const complete = item => item?.status === 'completed' && item.conclusion === 'success'
const positive = n => Number.isSafeInteger(n) && n > 0
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim()

// Hash the checkout, including the complete npm payload (also untracked
// additions), both dependency planes and the exact workflow/policy revision.
// The tree also binds tests, probes and all other tracked files.
export function fingerprint(sha, root = '.') {
  const at = (...args) => git('-C', root, ...args)
  if (!/^[0-9a-f]{40}$/.test(sha) || at('rev-parse', 'HEAD') !== sha) throw Error('unexpected checkout')
  const pkg = JSON.parse(readFileSync(join(root, 'package.json')))
  const inputs = ['package.json', ...pkg.files, 'package-lock.json', 'ci/pinned-deps.json',
    'ci/deps/package.json', 'ci/deps/package-lock.json', 'ci/deps-conflict/package.json',
    'ci/deps-conflict/package-lock.json', workflow, 'ci/preflight.mjs', '.github/actions/release-windows/action.yml',
    'acceptance/prepare-core.ps1', 'acceptance/lib/l4-plan.ps1', 'acceptance/run-l4.ps1']
  if (pkg.files.some(file => file.startsWith('docs/'))) inputs.push('docs/README.md')
  const hash = createHash('sha256').update(`release-preflight-v1\n${sha}\n${at('rev-parse', 'HEAD^{tree}')}\n`)
  function include(path) {
    const file = join(root, path)
    const stat = lstatSync(file)
    if (stat.isDirectory()) {
      for (const child of readdirSync(file).sort()) include(`${path}/${child}`)
    } else if (stat.isFile()) {
      hash.update(`${path}\0${stat.size}\0`).update(readFileSync(file))
    } else throw Error('unexpected release input')
  }
  for (const path of inputs) include(path)
  return hash.digest('hex')
}

function validJobs(data, run, digest) {
  const setup = ['Checkout release commit', 'Set up Node']
  const install = ['Install locked dependencies', 'Restore pinned dependency cache']
  const windows = [...setup, 'Verify release inputs', 'Prepare locked dependencies, pinned host and WSL2']
  const reports = 'Upload acceptance reports'
  const required = new Map([
    ['release L0 artifact identity + static typecheck', [...setup, 'Bind release inputs', ...install,
      'committed lib matches HEAD before any build', 'pinned host tree for full typecheck',
      'Verify S7 request conversion and terminal routing',
      'Check candidate versions, dependencies, package and replay inputs', 'Full typecheck',
      'check archived measurements, current host contract and corpus ledger', 'L0 identity and clean install', reports]],
    [`release L2 + L3 + isolated S1 on real WSL2 [${digest}]`, [...windows, 'L2 boundary', 'L3 host',
      'L4 installed Bash with isolated subprocess service', reports]],
    [`release fault-injection detection strength (D1-D8) [${digest}]`, [...windows,
      'live D1–D8 calibration for this checkout', 'Corpus drills', reports]],
    ...['S1-S2-S3-S7', 'S1-S4-S5-S6'].map(group =>
      [`release browser ${group} [${digest}]`, [...windows, `L4 browser ${group}`, reports]]),
  ])
  if (data.total_count !== required.size || !Array.isArray(data.jobs) || data.jobs.length !== required.size) return false
  const ids = new Set()
  for (const job of data.jobs) {
    const steps = required.get(job.name)
    if (!steps || !complete(job) || !positive(job.id) || ids.has(job.id) ||
        job.run_id !== run.id || job.run_attempt !== 1 || job.head_sha !== run.head_sha ||
        !Array.isArray(job.steps) || !job.steps.every(complete) ||
        !steps.every(name => job.steps.filter(step => step.name === name).length === 1)) return false
    ids.add(job.id)
    required.delete(job.name)
  }
  return required.size === 0
}

export async function lookup({ repo, repoId, sha, tag, digest, now = Date.now() }, get) {
  if (repo !== repository || !positive(repoId) || !/^[0-9a-f]{40}$/.test(sha) ||
      !/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(tag) || !/^[a-f0-9]{64}$/.test(digest)) return null
  const branch = `release/${tag}`
  const same = r => r?.id === repoId && r.full_name === repository
  const file = await get('actions/workflows/acceptance-release.yml')
  if (file.path !== workflow || file.state !== 'active' || !positive(file.id)) return null
  const ref = await get(`git/ref/heads/${branch}`)
  if (ref.ref !== `refs/heads/${branch}` || ref.object?.type !== 'commit' || ref.object.sha !== sha) return null
  const query = new URLSearchParams({ branch, event: 'push', head_sha: sha, per_page: '1' })
  const page = await get(`actions/workflows/${file.id}/runs?${query}`)
  if (page.total_count !== 1 || !Array.isArray(page.workflow_runs) || page.workflow_runs.length !== 1) return null
  const [run] = page.workflow_runs
  if (!complete(run) || run.event !== 'push' || run.head_branch !== branch || run.head_sha !== sha ||
      !same(run.repository) || !same(run.head_repository) || run.path !== workflow ||
      run.workflow_id !== file.id || !positive(run.id) || run.run_attempt !== 1) return null
  if (typeof run.created_at !== 'string' || typeof run.updated_at !== 'string') return null
  const created = Date.parse(run.created_at)
  const finished = Date.parse(run.updated_at)
  if (!(now - lifetime <= created && created <= finished && finished <= now)) return null
  const jobs = await get(`actions/runs/${run.id}/attempts/1/jobs?per_page=100`)
  return validJobs(jobs, run, digest) ? String(run.id) : null
}

export async function decide(context, get, expected = '') {
  let receipt
  try { receipt = await lookup(context, get) } catch { /* incomplete or inaccessible API evidence */ }
  if (expected && receipt !== expected) throw Error('preflight evidence changed or expired before publication')
  return receipt ?? ''
}

export async function runPreflight(mode, env) {
  const sha = git('rev-parse', 'HEAD')
  const digest = fingerprint(sha)
  const emit = (key, value) => appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`)
  if (mode === 'bind') {
    if (env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF_TYPE === 'branch' &&
        (env.GITHUB_SHA !== sha || env.GITHUB_WORKFLOW_SHA !== sha ||
         env.GITHUB_WORKFLOW_REF !== `${env.GITHUB_REPOSITORY}/${workflow}@${env.GITHUB_REF}`)) {
      throw Error('branch checkout and workflow must match the push')
    }
    return emit('digest', digest)
  }
  if (mode === 'verify') {
    if (env.EXPECTED_DIGEST !== digest) throw Error('Windows preflight inputs differ from L0')
    return
  }
  if (!['select', 'confirm'].includes(mode) || env.GITHUB_EVENT_NAME !== 'push' ||
      env.GITHUB_REF_TYPE !== 'tag' || env.GITHUB_SHA !== sha || env.GITHUB_WORKFLOW_SHA !== sha ||
      env.GITHUB_WORKFLOW_REF !== `${env.GITHUB_REPOSITORY}/.github/workflows/release.yml@${env.GITHUB_REF}` ||
      env.GITHUB_REF !== `refs/tags/${env.RELEASE_TAG}` ||
      (mode === 'confirm' && !env.EXPECTED_RUN)) throw Error('invalid release context')
  const ctx = { sha, digest, tag: env.RELEASE_TAG, repo: env.GITHUB_REPOSITORY, repoId: Number(env.GITHUB_REPOSITORY_ID) }
  const signal = AbortSignal.timeout(20000)
  const receipt = await decide(ctx, async path => {
    const response = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
      signal, redirect: 'error', headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
    })
    if (!response.ok) throw Error('Actions evidence unavailable')
    return response.json()
  }, mode === 'confirm' ? env.EXPECTED_RUN : '')
  const message = receipt ? `Verified release preflight [run ${receipt}](https://github.com/${repository}/actions/runs/${receipt}) for ${sha}.`
    : `No reusable preflight for ${sha}. Running all release jobs.`
  appendFileSync(env.GITHUB_STEP_SUMMARY, message + '\n')
  if (mode === 'select') emit('receipt', receipt)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runPreflight(process.argv[2], process.env)
