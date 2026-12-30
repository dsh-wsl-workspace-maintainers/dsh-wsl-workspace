// No npm install in either job with issue write access. The issue is the durable
// record of a publication, including after a maintainer closes or renames it.
import { appendFileSync } from 'node:fs'
import { metadata, missingPackages, pair, publicVersion, releases, umbrella } from '../scripts/probe-upstream.mjs'

const env = process.env
const start = '<!-- upstream-drift:v2 '
const end = '<!-- /upstream-drift -->'
const section = /<!-- upstream-drift:v2 ([^\n]+?) -->[\s\S]*?<!-- \/upstream-drift -->/
const link = id => env.GITHUB_SERVER_URL + '/' + env.GITHUB_REPOSITORY + '/actions/runs/' + id

export function record(issue) {
  if (issue.user?.login !== 'github-actions[bot]' || issue.pull_request) return
  const match = section.exec(issue.body)
  if (!match) return
  const state = JSON.parse(match[1])
  if (!publicVersion(state.target) || !publicVersion(state.previous) || !Number.isFinite(Date.parse(state.published))
    || !['waiting', 'running', 'done'].includes(state.status) || !/^\d+$/.test(state.run))
    throw Error('Invalid upstream marker on issue #' + issue.number)
  return state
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
  if (!response.ok) throw Error('GitHub ' + path.split('?')[0] + ' returned ' + response.status)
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

async function update(db, number, state, message, owner) {
  const issue = await db.get(number)
  const current = record(issue)
  if (issue.state !== 'open' || !current || current.target !== state.target || current.status === 'done'
    || (owner && current.run !== owner)) return false
  const next = issue.body.replace(section, () => body(state, message))
  if (next !== issue.body) await db.update(number, next)
  return true
}

export async function discover(meta, { db = store, run = env.GITHUB_RUN_ID, manual = false, version, lookup } = {}) {
  const list = releases(meta)
  if (manual) {
    const chosen = pair(list, version || undefined)
    const gaps = await missingPackages([chosen], meta, lookup)
    for (const [v, names] of gaps) if (names.length) throw Error(v + ' missing ' + names.join(', '))
    return [chosen]
  }

  const records = new Map()
  const pending = []
  for (const issue of await db.list()) {
    const item = record(issue)
    if (!item || records.has(item.target)) continue
    records.set(item.target, item)
    if (issue.state !== 'open' || item.status === 'done') continue
    if (item.status === 'running' && item.run !== run && !await db.completed(item.run)) continue
    pending.push({ issue: issue.number, ...item })
  }

  // Bootstrap with just the newest pair. After that, announce in order so a
  // partial scan can resume without skipping intervening releases.
  const since = Math.max(...[...records.values()].map(item => Date.parse(item.published)))
  for (const item of records.size ? list.slice(1) : list.slice(-1)) {
    if (Date.parse(item.published) < since || records.has(item.version)) continue
    const state = { ...pair(list, item.version), status: 'waiting', run }
    const title = 'upstream drift: ' + umbrella + ' ' + state.target + ' vs ' + state.previous
    const issue = await db.create(title, body(state, 'Checking package availability for both versions.'))
    pending.push({ issue: issue.number, ...state })
  }

  const gaps = await missingPackages(pending, meta, lookup)
  const ready = []
  for (const { issue, target, previous, published, run: created } of pending) {
    const missing = [previous, target].filter(v => gaps.get(v).length)
    const selected = { target, previous, published }
    if (missing.length) {
      const message = 'Waiting for npm packages. The next poll will retry.\n\n'
        + missing.map(v => '- ' + v + ': ' + gaps.get(v).join(', ')).join('\n')
      await update(db, issue, { ...selected, status: 'waiting', run: created }, message)
    } else if (ready.length < 128 && await update(db, issue, { ...selected, status: 'running', run },
      'Comparing both releases against plugin commit `' + env.GITHUB_SHA + '`.')) {
      ready.push({ issue, ...selected })
    }
  }
  return ready
}

export function render(pair, jobs) {
  const versions = [pair.previous, pair.target]
  const rows = ['| Check | Previous ' + pair.previous + ' | New ' + pair.target + ' |', '| --- | --- | --- |']
  for (const platform of ['Ubuntu', 'WSL2']) {
    const arms = versions.map(v => jobs.find(job => job.name === [platform, pair.target, v].join(' ')))
    if (arms.some(job => !job?.conclusion || job.conclusion === 'cancelled')) throw Error('Incomplete ' + platform + ' matrix')
    rows.push('| ' + platform + ' | ' + arms.map(j => '[' + j.conclusion + '](' + j.html_url + ')').join(' | ') + ' |')
    const checks = platform === 'Ubuntu'
      ? ['Install host', 'World', 'Contract', 'Node', 'Consumers', 'Host seams', 'Typecheck']
      : ['Install host', 'Provision WSL2', 'L2']
    for (const check of checks) {
      const results = arms.map(job => job.steps.find(step => step.name === check)?.conclusion ?? 'not run')
      rows.push('| ' + check + ' | ' + results.join(' | ') + ' |')
    }
  }
  return 'Plugin commit `' + env.GITHUB_SHA + '`\n\n' + rows.join('\n')
    + '\n\nA new failure needs investigation. Failures on both sides may predate this release. Skipped steps give no verdict.'
}

export async function report(pairs, jobs, db = store, run = env.GITHUB_RUN_ID) {
  const failures = []
  for (const { issue, ...pair } of pairs) {
    try {
      await update(db, issue, { ...pair, status: 'done', run }, render(pair, jobs), run)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Incomplete reports will be retried on the next poll')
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
