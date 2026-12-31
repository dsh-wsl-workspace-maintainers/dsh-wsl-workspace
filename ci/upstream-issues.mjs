// No npm install in either job with issue write access. The issue is the durable
// record of a publication, including after a maintainer closes or renames it.
import { appendFileSync } from 'node:fs'
import { metadata, missingPackages, pair, publicVersion, releases, umbrella } from '../scripts/probe-upstream.mjs'

const env = process.env
const start = '<!-- upstream-drift:v2 '
const end = '<!-- /upstream-drift -->'
const section = /<!-- upstream-drift:v2 ([^\n]+?) -->[\s\S]*?<!-- \/upstream-drift -->/
const link = id => env.GITHUB_SERVER_URL + '/' + env.GITHUB_REPOSITORY + '/actions/runs/' + id
const maxAttempts = 3

export function record(issue) {
  if (issue.user?.login !== 'github-actions[bot]' || issue.pull_request || !issue.body?.includes(start)) return
  const match = section.exec(issue.body)
  let state
  if (match) {
    try { state = JSON.parse(match[1]) } catch { /* recover the release from the bot heading below */ }
  }
  if (publicVersion(state?.target) && publicVersion(state.previous)
    && typeof state.published === 'string' && Number.isFinite(Date.parse(state.published))
    && ['waiting', 'running', 'done', 'exhausted'].includes(state.status)
    && typeof state.run === 'string' && /^\d+$/.test(state.run)
    && (state.attempts === undefined || (Number.isSafeInteger(state.attempts) && state.attempts >= 0))) {
    // v2 markers written before the retry limit have already spent one attempt if running.
    if (state.attempts === undefined) state.attempts = state.status === 'running' ? 1 : 0
    return state
  }
  console.warn('Invalid upstream marker on issue #' + issue.number + '. Inspect the record before retrying.')
  const target = [
    state?.target,
    /\n\*\*@deepseek-ai\/dsh ([^*\n]+)\*\* was published at /.exec(issue.body)?.[1],
    /^upstream drift: @deepseek-ai\/dsh (\S+) vs /.exec(issue.title)?.[1],
  ].find(publicVersion)
  if (target) return { target, status: 'invalid' }
}

function body(state, message) {
  return [
    start + JSON.stringify(state) + ' -->',
    '**@deepseek-ai/dsh ' + state.target + '** was published at ' + state.published + '.',
    'Previous public release by npm publication time: **' + state.previous + '**.',
    '', message, '', '[Workflow run](' + link(state.run) + ')', end,
  ].join('\n')
}

async function github(path, data, method = 'POST') {
  const response = await fetch(env.GITHUB_API_URL + '/repos/' + env.GITHUB_REPOSITORY + '/' + path, {
    method: data ? method : 'GET',
    headers: { Authorization: 'Bearer ' + env.GH_TOKEN, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) {
    const error = Error('GitHub ' + path.split('?')[0] + ' returned ' + response.status)
    error.status = response.status
    throw error
  }
  return response.json()
}

async function pages(path, key) {
  const result = []
  for (let page = 1; ; page++) {
    const response = await github(path + '&per_page=100&page=' + page)
    const rows = key ? response[key] : response
    result.push(...rows)
    if (rows.length < 100) return result
  }
}

const store = {
  list: () => pages('issues?state=all&creator=github-actions%5Bbot%5D'),
  get: number => github('issues/' + number),
  create: (title, body) => github('issues', { title, body }),
  update: (number, body) => github('issues/' + number, { body }, 'PATCH'),
  completed: async id => (await github('actions/runs/' + id)).status === 'completed',
}

async function runCompleted(db, id) {
  try {
    return await db.completed(id)
  } catch (error) {
    if (error.status !== 404) throw error
    return null
  }
}

async function update(db, number, expected, status, run, message) {
  const issue = await db.get(number)
  const current = record(issue)
  if (issue.state !== 'open' || !current || current.target !== expected.target || current.previous !== expected.previous
    || current.published !== expected.published || current.status !== expected.status || current.run !== expected.run
    || (expected.attempts !== undefined && current.attempts !== expected.attempts)) return false
  const { target, previous, published } = current
  const attempts = current.attempts + (status === 'running' ? 1 : 0)
  if (status === 'retry') {
    status = attempts >= maxAttempts ? 'exhausted' : 'waiting'
    message += '\n\nIncomplete comparison (attempt ' + attempts + ' of ' + maxAttempts + ').'
    if (status === 'waiting') message += ' The next poll will retry.'
  }
  if (status === 'exhausted')
    message += '\n\nNo more automatic attempts after ' + attempts + ' runs. Inspect the logs and use a manual comparison.'
  const state = { target, previous, published, status, run, attempts }
  const next = issue.body.replace(section, () => body(state, message))
  if (next !== issue.body) await db.update(number, next)
  return true
}

export async function discover(meta, { db = store, run = env.GITHUB_RUN_ID, manual = false, version, lookup } = {}) {
  const list = releases(meta)
  if (manual) {
    const chosen = pair(list, version || undefined)
    const gaps = await missingPackages([chosen], meta, lookup)
    for (const [v, names] of gaps) if (names.length) throw Error(v + ' unavailable: ' + names.join(', '))
    return [chosen]
  }

  const dates = new Map(list.map(item => [item.version, item.published]))
  const records = new Set()
  const runs = new Map()
  let since = -Infinity
  const pending = []
  for (const issue of await db.list()) {
    const item = record(issue)
    if (!item || records.has(item.target)) continue
    // A damaged record can reserve a release, but cannot supply a trusted timestamp or a runnable pair.
    const published = dates.get(item.target) ?? item.published
    if (!published) continue
    records.add(item.target)
    since = Math.max(since, Date.parse(published))
    if (issue.state !== 'open' || !['waiting', 'running'].includes(item.status)) continue
    if (item.status === 'running') {
      if (item.run === run) continue
      // All pairs dispatched together share one run, including if that run has since disappeared.
      if (!runs.has(item.run)) runs.set(item.run, await runCompleted(db, item.run))
      if (runs.get(item.run) === null)
        console.warn('Issue #' + issue.number + ': run ' + item.run + ' returned 404. Leaving ownership unchanged.')
      if (!runs.get(item.run)) continue
    }
    if (item.attempts >= maxAttempts) {
      await update(db, issue.number, item, 'exhausted', item.run, 'The last run ended without a complete report.')
      continue
    }
    pending.push({ ...item, issue: issue.number })
  }

  // Bootstrap with just the newest pair. After that, announce in order so a
  // partial scan can resume without skipping intervening releases.
  for (const item of records.size ? list.slice(1) : list.slice(-1)) {
    if (Date.parse(item.published) < since || records.has(item.version)) continue
    const state = { ...pair(list, item.version), status: 'waiting', run }
    const title = 'upstream drift: ' + umbrella + ' ' + state.target + ' vs ' + state.previous
    const issue = await db.create(title, body(state, 'Checking package availability for both versions.'))
    pending.push({ issue: issue.number, ...state })
  }

  const gaps = await missingPackages(pending, meta, lookup)
  const ready = []
  for (const item of pending) {
    const { issue, target, previous, published } = item
    const missing = [previous, target].filter(v => gaps.get(v).length)
    if (missing.length) {
      const message = 'Waiting for compatible npm packages. The next poll will retry.\n\n'
        + missing.map(v => '- ' + v + ': ' + gaps.get(v).join(', ')).join('\n')
      await update(db, issue, item, 'waiting', item.run, message)
    } else if (ready.length < 128 && await update(db, issue, item, 'running', run,
      'Comparing both releases against plugin commit `' + env.GITHUB_SHA + '`.')) {
      ready.push({ issue, target, previous, published })
    }
  }
  return ready
}

export function render(pair, jobs) {
  let complete = true
  const versions = [pair.previous, pair.target]
  const rows = ['| Check | Previous ' + pair.previous + ' | New ' + pair.target + ' |', '| --- | --- | --- |']
  for (const platform of ['Ubuntu', 'WSL2']) {
    const arms = versions.map(v => jobs.find(job => job.name === [platform, pair.target, v].join(' ')))
    if (arms.some(job => !job?.conclusion || job.conclusion === 'cancelled')) throw Error('Incomplete ' + platform + ' matrix')
    rows.push('| ' + platform + ' | ' + arms.map(j => '[' + j.conclusion + '](' + j.html_url + ')').join(' | ') + ' |')
    const checks = platform === 'Ubuntu'
      ? ['Install host', 'World', 'Contract', 'Node', 'Consumers', 'Host seams', 'Typecheck']
      : ['Install host', 'Provision WSL2', 'L2']
    // A real failure (including installation) is a verdict. Setup alone or an empty job isn't.
    for (const job of arms) {
      const verdict = job.steps?.some(step => checks.includes(step.name) && (step.conclusion === 'failure'
        || (step.conclusion === 'success' && !['Install host', 'Provision WSL2'].includes(step.name))))
      if (!['success', 'failure'].includes(job.conclusion) || !verdict) complete = false
    }
    for (const check of checks) {
      const results = arms.map(job => job.steps?.find(step => step.name === check)?.conclusion ?? 'not run')
      rows.push('| ' + check + ' | ' + results.join(' | ') + ' |')
    }
  }
  const message = 'Plugin commit `' + env.GITHUB_SHA + '`\n\n' + rows.join('\n')
    + '\n\nA new failure needs investigation. Failures on both sides may predate this release. Skipped steps give no verdict.'
  return { message, complete }
}

export async function report(pairs, jobs, db = store, run = env.GITHUB_RUN_ID) {
  const failures = []
  for (const { issue, ...pair } of pairs) {
    try {
      const { message, complete } = render(pair, jobs)
      await update(db, issue, { ...pair, status: 'running', run }, complete ? 'done' : 'retry', run, message)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Incomplete reports will be checked on the next poll')
}

if (import.meta.main) {
  if (process.argv[2] === 'scan') {
    const pairs = await discover(await metadata(umbrella), {
      manual: env.GITHUB_EVENT_NAME !== 'schedule', version: env.REQUESTED_VERSION,
    })
    const matrix = pairs.flatMap(({ target, previous }) => [previous, target].map(version => ({ target, version })))
    console.log('Comparison pairs:', JSON.stringify(pairs))
    appendFileSync(env.GITHUB_OUTPUT, 'pairs=' + JSON.stringify(pairs) + '\nmatrix=' + JSON.stringify(matrix) + '\n')
  } else if (process.argv[2] === 'report' && env.GITHUB_EVENT_NAME === 'schedule') {
    const jobs = await pages('actions/runs/' + env.GITHUB_RUN_ID + '/jobs?filter=latest', 'jobs')
    await report(JSON.parse(env.PAIRS), jobs)
  } else throw Error('Expected scan or a scheduled report')
}
