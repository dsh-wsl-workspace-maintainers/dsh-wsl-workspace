// A malformed workflow can die before GitHub creates a job or annotation.
// A duplicate name without a run or uses (2026-10-22) even parsed as YAML. Read the workflows
// offline, check the step shape, and check the npm wiring in both directions.
// Manual gates need a reason below, including known gaps such as docs-claims.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import yaml from 'js-yaml'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Scripts a maintainer runs by hand, each with the reason it is not on CI. An unexplained orphan is the
 * finding this map exists to make loud; `test:docs-claims` is a row that is honest about not being wired.
 */
const MAINTAINER_ONLY = {
  'test:wsl-idle': 'Requires WSLg and an unused, stopped distribution. CI intentionally keeps the WSL2 test guest running.',
  'test:replay': 'plants defects into the working tree and reverts them; a tree with a planted defect is what a CI job must never be. Its recorded output is what CI checks (`test:readings`).',
  'test:shapes': 'the offline half is `test:world`; the real arm spawns `wsl.exe` per shape.',
  'test:node:fresh': 'a local convenience: build, then the node bucket, for when `lib/` may be stale.',
  'test:compat': 'boots a real installed host per release; `compat.yml` runs the same script weekly, not this command.',
  'test:docs-claims': 'NOT ON CI — the claims registry runs locally. The catalog row for it has claimed a CI home it does not have; wiring it into `lint-build` is an open decision, recorded here rather than assumed.',
  'test:rank': 'the same command runs inside `test:node` (`check-rank-parity.mjs --strict`); the bucket is the local spelling.',
  'lint:portability': 'the advisory scan; the enforceable subset runs in `test:unit` via `check-portable-spelling.test.mjs`.',
  'lint:portability:strict': 'the advisory pass with nothing waived.',
  'typecheck:gate': '`runtime-tests` runs the plain gate; this is the manual spelling.',
  'test:wsl': '`compat-wsl-matrix` in `acceptance-nightly.yml` runs the individual drivers directly with the plane and distribution in the environment; the bucket is the local one-command form.',
  'test:realm-probe': 'driven by `test:host-seams`, which is its nightly CI home; the single-command form exists to re-measure one arm.',
  'test:confine-probe': 'driven by `test:host-seams`.',
  'test:rc2-consumers': 'driven by `test:host-seams`.',
}
const RUNS_INSIDE_A_BUCKET = {
  'verify:artifact': 'acceptance/run-l0.mjs runs verify-artifact-identity in its isolated checkout.',
  'typecheck': '`runtime-tests` runs `node scripts/typecheck-gate.mjs`, which is the same check against a recorded budget; the raw count is the local reading.',
  'release:readings': 'a pre-tag act by design: it runs the replay, which rewrites the working tree. What CI checks is its recorded output.',
  'test:profile': '`test:host-seams` runs `tests/host-profile-isolation.mjs` on nightly; the named script is the local spelling.',
}

const scripts = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).scripts
const dir = join(repoRoot, '.github', 'workflows')
const workflows = new Map()
const jobs = []
const steps = []
for (const name of readdirSync(dir).filter(name => /\.ya?ml$/.test(name))) {
  const doc = yaml.load(readFileSync(join(dir, name), 'utf8'))
  workflows.set(name, doc)
  for (const [id, spec] of Object.entries(doc.jobs ?? {})) {
    const where = name + '#' + id
    jobs.push({ where, spec })
    for (const step of spec.steps ?? []) steps.push({ where, step })
  }
}

const commands = steps.filter(({ step }) => typeof step.run === 'string')
const npmCalls = commands.flatMap(({ where, step }) =>
  Array.from(step.run.matchAll(/npm(?:\.cmd)? run ([A-Za-z0-9:_-]+)/g), ([, name]) => ({ where, name })))

test('nightly reads the checked-out bundle before installation, with Windows replay', () => {
  const nightly = workflows.get('acceptance-nightly.yml').jobs
  const core = workflows.get('ci.yml').jobs
  const l0 = readFileSync(join(repoRoot, 'acceptance/run-l0.mjs'), 'utf8')
  assert.ok(core['acceptance-l0'].steps.some(s => s.run === 'node acceptance/run-l0.mjs'))
  assert.ok(l0.includes('scripts/verify-artifact-identity.mjs'))
  assert.ok(l0.includes('scripts/verify-install.mjs'))
  assert.ok(core['runtime-tests'].steps.some(s => s.run === 'node scripts/typecheck-gate.mjs --strict'))
  const replay = nightly['replay-heartbeat']
  assert.match(replay['runs-on'], /^windows-/)
  assert.ok(replay.steps.some(s => s.run?.includes('test:replay -- --strict --json')))
  const names = nightly['compat-wsl-matrix'].steps.map(s => s.uses ?? s.run)
  const order = ['actions/checkout@', 'actions/setup-node@', 'node scripts/verify-lib-sync.mjs --check-only', 'npm ci']
  const valid = steps => order.every((prefix, i) => steps[i]?.startsWith(prefix))
  assert.ok(valid(names))
  assert.ok(!valid([names[2], names[0], names[1], ...names.slice(3)]))
  assert.ok(!valid(names.filter((_, i) => i !== 2)))
})

test('every CI step actually runs something', () => {
  assert.ok(steps.length >= 20, `read ${steps.length} steps across the workflows — the reader is not seeing them`)
  const hollow = steps
    .filter(({ step }) => step.run === undefined && step.uses === undefined)
    .map(({ where, step }) => `${where}: "${step.name ?? '(unnamed)'}"`)
  assert.deepEqual(hollow, [], `steps with a name but neither run: nor uses: — GitHub rejects the whole file:\n  ${hollow.join('\n  ')}`)
})

test('a step never names an npm script the manifest does not offer', () => {
  const missing = npmCalls.filter(({ name }) => scripts[name] === undefined)
    .map(({ where, name }) => `${where}: npm run ${name}`)
  assert.deepEqual(missing, [], `CI would die on a script that does not exist:\n  ${missing.join('\n  ')}`)
})

test('every check script is either on CI or declared as a maintainer act', () => {
  const inCi = new Set(npmCalls.map(call => call.name))
  for (const { step } of commands) {
    for (const m of step.run.matchAll(/node (?:--[\w=-]+ )*([\w./-]+\.(?:mjs|ts|sh))/g)) inCi.add(m[1])
  }
  const unaccounted = Object.keys(scripts)
    .filter(name => /^(test|verify|lint|release|ci)[:_]/.test(name) || name === 'typecheck')
    .filter(name => !inCi.has(name))
    .filter(name => !inCi.has(scripts[name].replace(/^node (?:--[\w=-]+ )*/, '')))
    .filter(name => MAINTAINER_ONLY[name] === undefined && RUNS_INSIDE_A_BUCKET[name] === undefined)
  assert.deepEqual(unaccounted, [], `scripts nothing runs and nothing explains:\n  ${unaccounted.join('\n  ')}`)
  const stale = Object.keys(MAINTAINER_ONLY).filter(name => scripts[name] === undefined)
  assert.deepEqual(stale, [], `MAINTAINER_ONLY declares scripts the manifest no longer offers: ${stale.join(', ')}`)
})

test('job-level env never uses the step-only runner context', () => {
  // GitHub rejects this at zero jobs (measured on run 51365843137); js-yaml alone accepts it.
  const offenders = jobs.filter(({ spec }) => JSON.stringify(spec.env ?? {}).includes('runner.'))
    .map(({ where }) => where)
  assert.deepEqual(offenders, [], `jobs.*.env references runner.* (unrecognized named-value on GitHub):\n${offenders.join(', ')}`)
})

test('the workflow that publishes the package still gates on the two readings', () => {
  const release = workflows.get('release.yml')
  assert.ok(release !== undefined, 'release.yml disappeared — the readings gate has no home then')
  const body = JSON.stringify(release)
  for (const needed of ['test:contract', 'test:readings', 'install-pinned.mjs']) {
    assert.ok(body.includes(needed), `the publish job no longer runs ${needed}`)
  }
})
