import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import yaml from 'js-yaml'
import { comparisonPins, family, pair, releases, umbrella } from '../scripts/probe-upstream.mjs'
import { discover, record, report } from '../ci/upstream-issues.mjs'

const a = '0.5.0-rc.1', b = '0.4.1-alpha.1', c = '0.4.1', d = '0.4.2-rc.1'
const meta = (...versions) => ({
  versions: Object.fromEntries(versions.toReversed().map(v => [v, { dependencies: {} }])),
  time: Object.fromEntries(versions.map((v, i) => [v, new Date(1_700_000_000_000 + i * 1000).toISOString()])),
  'dist-tags': { latest: a, next: a, alpha: b },
})

function fixture() {
  const issues = [], writes = [], active = new Set()
  const db = {
    list: async () => issues,
    get: async number => issues[number - 1],
    async create(title, body) {
      const issue = { title, body, state: 'open', user: { login: 'github-actions[bot]' }, number: issues.length + 1 }
      issues.push(issue)
      writes.push('create')
      return issue
    },
    async update(number, body) {
      issues[number - 1].body = body
      writes.push('update')
    },
    completed: async id => !active.has(id),
  }
  const lookup = async () => meta(a, b, c, d)
  const scan = (input, options) => discover(input, { db, lookup, run: '10', ...options })
  return { issues, writes, db, active, scan }
}

function results({ target, previous }) {
  return ['Ubuntu', 'WSL2'].flatMap(os => [previous, target].map(v => ({
    name: [os, target, v].join(' '), conclusion: 'success', html_url: 'https://example.test/job',
    steps: [{ name: os === 'Ubuntu' ? 'World' : 'L2', conclusion: 'success' }],
  })))
}

test('npm time determines adjacent public versions, independent of tags, pins and SemVer order', () => {
  const list = releases(meta(a, '0.0.0-stage.1', b, '9.0.0-internal.4', '0.4.2+build.1'))
  assert.deepEqual(list.map(x => x.version), [a, b])
  assert.equal(pair(list).previous, a)
  assert.throws(() => pair(list, a), /no predecessor/)
  assert.throws(() => releases(meta(b)), /two public/)
  assert.throws(() => releases({ ...meta(a, b), time: {} }), /publication time/)
})

test('the first poll announces only the newest pair before checking siblings', async () => {
  const { scan, issues, writes } = fixture()
  const input = meta(a, b, c)
  const result = await scan(input, { lookup: async () => {
    assert.equal(issues.length, 1)
    assert.equal(record(issues[0]).status, 'waiting')
    return input
  } })
  assert.deepEqual(result, [{ ...pair(releases(input)), issue: 1 }])
  assert.deepEqual(writes, ['create', 'update'])
  assert.equal(record(issues[0]).status, 'running')
})

test('polls skip running and closed issues, backfill every intervening release and share lookups', async () => {
  const { scan, issues, writes, active } = fixture()
  await scan(meta(a, b))
  active.add('10')
  const idle = { run: '11', lookup: () => assert.fail('no family request when idle') }
  assert.deepEqual(await scan(meta(a, b), idle), [])
  issues[0].state = 'closed'
  issues[0].title = 'renamed'
  active.clear()
  assert.deepEqual(await scan(meta(a, b), idle), [])
  assert.equal(writes.length, 2)
  const calls = []
  const pairs = await scan(meta(a, b, c, d), { run: '12', lookup: async name => {
    calls.push(name)
    return meta(a, b, c, d)
  } })
  assert.deepEqual(pairs.map(p => [p.target, p.previous]), [[c, b], [d, c]])
  assert.deepEqual(calls.sort(), family.filter(x => x !== umbrella).sort())
  assert.equal(issues.length, 3)
})

test('a missing package on either side postpones testing without posting repeatedly', async () => {
  for (const missing of [a, b]) {
    const { scan, issues, writes } = fixture()
    const input = meta(a, b)
    const lookup = async name => name === family.at(-1) ? meta(missing === a ? b : a) : input
    assert.deepEqual(await scan(input, { lookup }), [])
    assert.ok(issues[0].body.includes('- ' + missing + ':'))
    assert.deepEqual(await scan(input, { run: '11', lookup }), [])
    assert.deepEqual(writes, ['create', 'update'])
    const ready = await scan(input, { run: '12' })
    assert.equal(ready[0].issue, 1)
    assert.equal(issues.length, 1)
  }
})

test('partial or interrupted discovery resumes against the original predecessor', async () => {
  const { scan, issues } = fixture()
  await assert.rejects(scan(meta(a, b), { lookup: async () => { throw Error('registry offline') } }), /offline/)
  assert.equal(record(issues[0]).status, 'waiting')
  await scan(meta(a, b), { run: '11' })
  const recovered = await scan(meta(a, b), { run: '12' })
  assert.equal(recovered[0].previous, a)
  assert.equal(record(issues[0]).run, '12')
  assert.equal(issues.length, 1)
})

test('a manual probe has no issue operations and rejects unsupported or unknown versions', async () => {
  const { scan, writes } = fixture()
  const input = meta(a, b, c)
  assert.equal((await scan(input, { manual: true }))[0].target, c)
  assert.equal((await scan(input, { manual: true, version: b }))[0].previous, a)
  await assert.rejects(scan(input, { manual: true, version: '0.0.0-stage.1' }), /Unknown/)
  assert.deepEqual(writes, [])
})

test('same-commit reports show both jobs and gate results and preserve edits and closed state', async () => {
  const { scan, issues, db, writes } = fixture()
  const pairs = await scan(meta(a, b))
  const jobs = ['Ubuntu', 'WSL2'].flatMap(os => [a, b].map(v => ({
    name: [os, b, v].join(' '), conclusion: v === b ? 'failure' : 'success', html_url: 'https://example.test/job',
    steps: [{ name: os === 'Ubuntu' ? 'Consumers' : 'L2', conclusion: v === b ? 'failure' : 'success' }],
  })))
  issues[0].body += '\nMaintainer notes'
  await assert.rejects(report(pairs, jobs.slice(1), db, '10'), /Incomplete/)
  await report(pairs, jobs, db, '9')
  assert.equal(record(issues[0]).status, 'running')
  await report(pairs, jobs, db, '10')
  assert.match(issues[0].body, /Consumers \| success \| failure/)
  assert.match(issues[0].body, /L2 \| success \| failure/)
  assert.match(issues[0].body, /Maintainer notes$/)
  assert.equal(record(issues[0]).status, 'done')
  assert.deepEqual(await scan(meta(a, b), { run: '11' }), [])
  await report(pairs, jobs, db, '10')
  assert.equal(writes.length, 3)
  assert.equal(record({ ...issues[0], user: { login: 'someone-else' } }), undefined)
})

test('temporary pins follow each manifest including the root search dependency and independent peers', () => {
  for (const version of [a, b]) {
    const deps = comparisonPins(version, { dependencies: { '@deepseek-ai/cordis': '~4.3.1-alpha.1' } })
    for (const name of family) assert.equal(deps[name], version)
    assert.equal(deps['@deepseek-ai/dsh-util-text-search'], version)
    assert.equal(deps['@deepseek-ai/cordis'], '4.3.1-alpha.1')
  }
})

test('both platforms use the comparison matrix and only trusted reporting jobs can write issues', () => {
  const workflow = yaml.load(readFileSync(new URL('../.github/workflows/drift.yml', import.meta.url), 'utf8'))
  assert.equal(workflow.on.schedule[0].cron, '13,43 * * * *')
  assert.deepEqual(workflow.permissions, { contents: 'read' })
  for (const name of ['compare', 'behavior']) {
    const job = workflow.jobs[name]
    assert.equal(job.permissions, undefined)
    assert.equal(job.strategy['fail-fast'], false)
    assert.match(job.strategy.matrix.include, /fromJSON\(needs\.scan\.outputs\.matrix\)/)
    const install = job.steps.find(s => s.name === 'Install host')
    assert.match(install.run, /--prepare "\$VERSION"/)
    assert.match(install.run, /--verify "\$VERSION"/)
  }
  assert.equal(workflow.jobs.scan.concurrency['cancel-in-progress'], false)
  assert.match(workflow.jobs.report.if, /!cancelled\(\).*schedule/)
})

test('an independently versioned peer must also be available before scheduling', async () => {
  const { scan, issues } = fixture()
  const input = meta(a, b)
  input.versions[b].dependencies['@deepseek-ai/cordis'] = '~8.0.0'
  assert.deepEqual(await scan(input), [])
  assert.match(issues[0].body, /cordis@8\.0\.0/)
  assert.equal((await scan(input, { lookup: async () => meta(a, b, '8.0.0') }))[0].issue, 1)
})

test('an unsupported manifest delays only its two adjacent pairs and can recover in place', async () => {
  const { scan, issues, writes } = fixture()
  const first = '0.3.0'
  await scan(meta(first, a), { lookup: async () => meta(first, a) })
  issues[0].state = 'closed'
  const input = meta(first, a, b, c, d)
  const key = '@deepseek-ai/cordis'
  input.versions[b].dependencies[key] = '^4.3.0'
  assert.throws(() => comparisonPins(b, input.versions[b]), /Unsupported host dependency/)
  for (const run of ['11', '12']) {
    const pairs = await scan(input, { run })
    assert.deepEqual(pairs, [{ issue: 4, ...pair(releases(input), d) }])
    for (const issue of issues.slice(1, 3)) {
      assert.equal(record(issue).status, 'waiting')
      assert.ok(issue.body.includes('- ' + b + ': Unsupported host dependency ' + key + ' ^4.3.0'))
    }
  }
  const before = writes.length
  await assert.rejects(scan(input, { manual: true, version: b }), /Unsupported host dependency/)
  assert.equal((await scan(input, { manual: true, version: d }))[0].previous, c)
  assert.equal(writes.length, before)
  input.versions[b].dependencies = {}
  const recovered = await scan(input, { run: '13' })
  assert.deepEqual(recovered.map(p => p.issue), [2, 3, 4])
  assert.equal(issues.length, 4)
})

test('an inaccessible run is left alone on 404, but permission and service errors propagate', async t => {
  const { scan, issues, db, active } = fixture()
  const warnings = t.mock.method(console, 'warn', () => {})
  await scan(meta(a, b))
  const prior = issues[0].body
  const completed = db.completed
  for (const status of [401, 403, 429, 500]) {
    const error = Object.assign(Error('run lookup'), { status })
    db.completed = async () => { throw error }
    await assert.rejects(scan(meta(a, b, c, d), { run: '11' }), error)
  }
  const calls = []
  db.completed = async id => {
    calls.push(id)
    if (id === '10') throw Object.assign(Error('run lookup'), { status: 404 })
    return completed(id)
  }
  assert.deepEqual((await scan(meta(a, b, c, d), { run: '11' })).map(p => p.target), [c, d])
  active.add('11')
  assert.deepEqual(await scan(meta(a, b, c, d), { run: '12' }), [])
  assert.deepEqual(calls, ['10', '10', '11'])
  assert.equal(issues[0].body, prior)
  assert.equal(issues.length, 3)
  assert.match(warnings.mock.calls[0].arguments.join(' '), /#1.*10.*404/)
  db.completed = completed
  assert.deepEqual((await scan(meta(a, b, c, d), { run: '13' })).map(p => p.target), [b])
})

test('corrupt bot markers still reserve the release without blocking backfill or being rewritten', async t => {
  const warnings = t.mock.method(console, 'warn', () => {})
  for (const state of ['closed', 'open']) {
    for (const broken of ['"status":"edited"', 'bad json']) {
      const { scan, issues, active } = fixture()
      await scan(meta(a, b))
      issues[0].state = state
      issues[0].title = 'renamed'
      const damaged = issues[0].body = issues[0].body.replace('"status":"running"', broken)
      assert.deepEqual((await scan(meta(a, b, c, d), { run: '11' })).map(p => p.target), [c, d])
      active.add('11')
      assert.deepEqual(await scan(meta(a, b, c, d), { run: '12' }), [])
      assert.equal(issues[0].body, damaged)
      assert.equal(issues.length, 3)
    }
  }
  assert.match(warnings.mock.calls[0].arguments.join(' '), /#1/)
})

test('a late scan or report cannot take an issue from another run', async () => {
  const { scan, issues, db } = fixture()
  const pairs = await scan(meta(a, b))
  assert.deepEqual(await scan(meta(a, b)), [])
  const get = db.get
  db.get = async number => {
    issues[0].body = issues[0].body.replace('"run":"10"', '"run":"99"')
    return get(number)
  }
  assert.deepEqual(await scan(meta(a, b), { run: '11' }), [])
  await report(pairs, results(pairs[0]), db, '10')
  assert.equal(record(issues[0]).run, '99')
  assert.equal(record(issues[0]).status, 'running')
})

test('timeouts and jobs without a check result get at most three attempts and retain evidence', async () => {
  for (const conclusion of ['timed_out', 'skipped', 'success', 'failure']) {
    const { scan, issues, db } = fixture()
    for (const run of ['10', '11', '12']) {
      const pairs = await scan(meta(a, b), { run })
      assert.equal(pairs.length, 1)
      const jobs = results(pairs[0]).map(job => ({ ...job, conclusion, steps: [] }))
      await report(pairs, jobs, db, run)
      assert.equal(record(issues[0]).status, run === '12' ? 'exhausted' : 'waiting')
      assert.ok(issues[0].body.includes('[' + conclusion + ']'))
      if (run !== '12') assert.match(issues[0].body, /next poll will retry/)
    }
    assert.match(issues[0].body, /manual/i)
    assert.deepEqual(await scan(meta(a, b), { run: '13' }), [])
    assert.equal(issues.length, 1)
  }
})

test('interrupted runs share the retry limit, including an older marker with no attempt count', async () => {
  const { scan, issues, db } = fixture()
  await scan(meta(a, b))
  issues[0].body = issues[0].body.replace(/,"attempts":1/, '')
  for (const run of ['11', '12']) {
    const pairs = await scan(meta(a, b), { run })
    assert.equal(pairs.length, 1)
    const jobs = results(pairs[0])
    jobs[0].conclusion = 'cancelled'
    await assert.rejects(report(pairs, jobs, db, run), /Incomplete/)
  }
  assert.deepEqual(await scan(meta(a, b), { run: '13' }), [])
  assert.equal(record(issues[0]).status, 'exhausted')
  assert.match(issues[0].body, /manual/i)
})

test('malformed dependency values cannot become issue markup or bypass strict pin checks', async () => {
  const key = '@deepseek-ai/cordis'
  for (const dependencies of [null, [], { [key]: 4 }, { [key]: null }, { [key]: 'bad\n<!-- /upstream-drift -->' }]) {
    const { scan, issues } = fixture()
    const input = meta(a, b)
    input.versions[b].dependencies = dependencies
    assert.throws(() => comparisonPins(b, input.versions[b]), /host dependenc/)
    assert.deepEqual(await scan(input), [])
    assert.equal(record(issues[0]).status, 'waiting')
    assert.equal(issues[0].body.match(/<!-- \/upstream-drift -->/g).length, 1)
  }
})

test('a timed-out arm retries independently and a real install failure is a final result', async () => {
  const { scan, issues, db } = fixture()
  await scan(meta(a, b))
  issues[0].state = 'closed'
  const input = meta(a, b, c, d)
  const pairs = await scan(input, { run: '11' })
  const jobs = pairs.flatMap(results)
  jobs[0].conclusion = 'timed_out'
  jobs[4].conclusion = 'failure'
  jobs[4].steps = [{ name: 'Install host', conclusion: 'failure' }]
  await report(pairs, jobs, db, '11')
  assert.equal(record(issues[1]).status, 'waiting')
  assert.equal(record(issues[2]).status, 'done')
  assert.match(issues[2].body, /Install host \| failure/)
  const retry = await scan(input, { run: '12' })
  assert.deepEqual(retry.map(p => p.target), [c])
  await report(retry, results(retry[0]), db, '12')
  assert.equal(record(issues[1]).status, 'done')
  assert.deepEqual(await scan(input, { run: '13' }), [])
})
