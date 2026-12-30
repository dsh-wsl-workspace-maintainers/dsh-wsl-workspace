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
