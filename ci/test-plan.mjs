/**
 * The single machine-readable test plan.
 *
 * Package scripts and CI invoke buckets by id; the argv, platform, WSL matrix, plane, timeout,
 * owner and gate metadata live here. `tests/script-reachability.test.mjs` derives reachability from
 * this plan, and `tests/docs-debt.test.mjs` checks the human catalogue's projection against it.
 *
 * This file deliberately contains no product imports. It is readable on a clean checkout before
 * dependencies are installed, which is what lets the documentation and reachability gates consume
 * the same plan that the runners execute.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const node = (...argv) => ['node', ...argv]
const npm = (...argv) => ['npm', ...argv]
const step = (id, argv, extra = {}) => ({ id, argv, ...extra })
/**
 * Test files spend most of their wall clock in per-file process startup, so a little oversubscription
 * hides it: 1.5x the cores measured ~0.25 s faster than Node's 1x default on this 12-core box, and a
 * 4-core CI runner gets 6 workers. One-off scripts keep the default.
 */
const testConcurrency = Math.max(4, Math.round(cpus().length * 1.5))

const unitFiles = [
  'tests/mutation-gate.test.mjs',
  'tests/variants.test.ts',
  'tests/host-version.test.ts',
  'tests/paths.test.ts',
  'tests/references.test.ts',
  'tests/locales.test.ts',
  'tests/readme-compat.test.mjs',
  'tests/wsl-output-decode.test.ts',
  'tests/wsl-connection.test.ts',
  'tests/default-distro-parity.test.ts',
  'tests/deliberate-reds.test.mjs',
  'tests/probe-hygiene.test.mjs',
  'tests/client-classnames.test.ts',
  'tests/support/fake-child-process.test.mjs',
  'tests/support/profile-factory.test.mjs',
  'tests/support/fixture-recipes.test.mjs',
  'tests/support/drivers/in-process.test.mjs',
  'tests/support/drivers/backroom.test.mjs',
  'tests/support/three-arm.test.mjs',
  'tests/risk-map.test.mjs',
  'tests/variant-message.test.ts',
  'tests/route-body.test.ts',
  'tests/wsl-env.test.ts',
  'tests/wsl-bash-protocol.test.ts',
  'tests/wsl-bash-starve.test.ts',
  'tests/wsl-bash-tty.test.ts',
  'tests/pty-readiness.test.mjs',
  'scripts/check-portable-spelling.test.mjs',
  'scripts/check-unit-closure.mjs',
  'tests/tool-contract.test.mjs',
  'tests/script-reachability.test.mjs',
  'tests/parity-claims.test.mjs',
  'tests/workflow-shape.test.mjs',
  'tests/docs-debt.test.mjs',
  'tests/wsl-run-code-guard.test.ts',
]

const capabilityFiles = [
  'tests/capabilities/path-fs.test.mjs',
  'tests/capabilities/preset.test.mjs',
  'tests/capabilities/preset-persona.test.mjs',
  'tests/capabilities/preset-persona-shape.test.mjs',
  'tests/capabilities/preset-delegation.test.mjs',
  'tests/capabilities/preset-image.test.mjs',
  'tests/capabilities/preset-image-provider.test.mjs',
  'tests/capabilities/preset-declaration.test.mjs',
  'tests/capabilities/workspace.test.mjs',
  'tests/capabilities/search.test.mjs',
  'tests/capabilities/run-code.test.mjs',
  'tests/capabilities/client-api.test.mjs',
  'tests/capabilities/client-apply.test.mjs',
  'tests/capabilities/client-references.test.mjs',
  'tests/capabilities/jobs.test.mjs',
  'tests/capabilities/jobs-registry.test.mjs',
  'tests/capabilities/skills.test.mjs',
]

const nodeFiles = [
  'tests/shell.test.ts',
  'tests/fs-execution-context.test.ts',
  'tests/wsl-jobs.test.ts',
  'tests/wsl-search.test.ts',
  'tests/wsl-bash-env.test.ts',
  'tests/wsl-bash-parity.test.ts',
  'tests/wsl-bash-spill.test.ts',
  'tests/wsl-bash-session.test.ts',
  'tests/wsl-terminal-tool.test.ts',
  'tests/client-lifecycle.test.mjs',
  'tests/consumer-coverage.test.mjs',
]

const localWslSteps = [
  step('smoke', node('--experimental-strip-types', 'tests/smoke.ts')),
  step('exec-shape', node('--experimental-strip-types', 'tests/exec-shape.mjs')),
  step('shell-extra', node('tests/shell-extra.mjs')),
  step('make-smoke-built', node('scripts/make-smoke-built.mjs')),
  step('smoke-built', node('--experimental-strip-types', 'tests/smoke-built.ts')),
  step('fs-real', node('--experimental-strip-types', 'scripts/compatibility/fs-real.mjs')),
  step('skills-real', node('--experimental-strip-types', 'scripts/compatibility/skills-real.mjs')),
  step('search-real', node('--experimental-strip-types', 'scripts/compatibility/search-real.mjs')),
  step('relay-real', node('--experimental-strip-types', 'scripts/compatibility/relay-real.mjs')),
  step('relay-profile-real', node('--experimental-strip-types', 'scripts/compatibility/relay-profile-real.mjs')),
]

const wslSrcSteps = [
  ...localWslSteps.map(stepSpec => stepSpec.id === 'relay-profile-real'
    ? { ...stepSpec, env: { MSYS_NO_PATHCONV: '1', WSL_COMPAT_ROOT: '/tmp/dsh-wsl-relay-profile' } }
    : stepSpec),
  step('tool-bash-real', node('--experimental-strip-types', 'scripts/compatibility/tool-bash-real.mjs')),
  step('bash-session-real', node('--experimental-strip-types', 'scripts/compatibility/bash-session-real.mjs')),
  step('parity-selftest', node('--experimental-strip-types', 'scripts/compatibility/bash-parity-real.mjs', '--self-test'), {
    env: { MSYS_NO_PATHCONV: '1' },
  }),
  step('bash-parity-real', node('--experimental-strip-types', 'scripts/compatibility/bash-parity-real.mjs'), {
    // The Windows bash runner rewrites POSIX-shaped assignments unless path conversion is disabled.
    env: { MSYS_NO_PATHCONV: '1', WSL_COMPAT_ROOT: '/tmp/dsh-wsl-parity' },
  }),
]

const wslLibSteps = [
  step('fs-real', node('--experimental-strip-types', 'scripts/compatibility/fs-real.mjs')),
  step('search-real', node('--experimental-strip-types', 'scripts/compatibility/search-real.mjs'), {
    env: { MSYS_NO_PATHCONV: '1', WSL_COMPAT_ROOT: '/tmp/dsh-wsl-lib' },
  }),
  step('relay-real', node('--experimental-strip-types', 'scripts/compatibility/relay-real.mjs')),
  step('relay-profile-real', node('--experimental-strip-types', 'scripts/compatibility/relay-profile-real.mjs'), {
    env: { MSYS_NO_PATHCONV: '1', WSL_COMPAT_ROOT: '/tmp/dsh-wsl-relay-profile-lib' },
  }),
  step('tool-bash-real', node('--experimental-strip-types', 'scripts/compatibility/tool-bash-real.mjs')),
  step('bash-session-real', node('--experimental-strip-types', 'scripts/compatibility/bash-session-real.mjs')),
  step('parity-selftest', node('--experimental-strip-types', 'scripts/compatibility/bash-parity-real.mjs', '--self-test')),
  step('bash-parity-real', node('--experimental-strip-types', 'scripts/compatibility/bash-parity-real.mjs'), {
    env: { MSYS_NO_PATHCONV: '1', WSL_COMPAT_ROOT: '/tmp/dsh-wsl-parity-lib' },
  }),
]

const planeEvidence = plane => [
  step('fs-real', node('scripts/verify-plane-log.mjs', `logs/${plane === 'lib' ? 'lib-' : ''}fs-real.log`, plane, 'fs')),
  step('search-real', node('scripts/verify-plane-log.mjs', `logs/${plane === 'lib' ? 'lib-' : ''}search-real.log`, plane, 'search')),
  ...(plane === 'src'
    ? [step('skills-real', node('scripts/verify-plane-log.mjs', 'logs/skills-real.log', plane, 'skills'))]
    : []),
  step('relay-real', node('scripts/verify-plane-log.mjs', `logs/${plane === 'lib' ? 'lib-' : ''}relay-real.log`, plane, 'relay')),
  step('relay-profile-real', node('scripts/verify-plane-log.mjs', `logs/${plane === 'lib' ? 'lib-' : ''}relay-profile-real.log`, plane, 'relay')),
  step('tool-bash-real', node('scripts/verify-plane-log.mjs', `logs/${plane === 'lib' ? 'lib-' : ''}tool-bash-real.log`, plane, 'shell')),
  step('bash-session-real', node('scripts/verify-plane-log.mjs', `logs/${plane === 'lib' ? 'lib-' : ''}bash-session-real.log`, plane, 'wsl-bash-tool')),
  step('bash-parity-real', node('scripts/verify-plane-log.mjs', `logs/${plane === 'lib' ? 'lib-' : ''}bash-parity-real.log`, plane, 'wsl-bash-tool')),
]

export const TEST_PLAN = {
  version: 2,
  matrices: {
    wsl: {
      os: 'windows',
      runner: 'windows-latest',
      distribution: 'Ubuntu-24.04',
      user: 'root',
      timeoutMinutes: 35,
      failFast: false,
      axes: { wslVersion: [1, 2], plane: ['src', 'lib'] },
      exclude: [{ wslVersion: 1, plane: 'src' }],
    },
  },
  ci: {
    'lint-build': ['lib-sync', 'verify-lib', 'unit', 'client', 'artifact-identity', 'apparatus-size', 'matrix'],
    'runtime-tests': ['node', 'capabilities', 'world', 'contract', 'readings', 'install', 'typecheck', 'verify-install', 'profile', 'seams'],
    'wsl-gate': ['win32', 'session', 'wsl-src', 'wsl-lib', 'host-probe', 'command-census', 'plane-src', 'plane-lib'],
  },
  buckets: {
    unit: {
      script: 'test:unit', os: 'portable', wsl: '—', plane: [], timeout: 'lint-build 15m',
      owner: 'lint-build', gate: 'required',
      steps: [
        // One step: the test files run while the four tree readers run beside them, and every file is
        // still named here for the reachability registry.
        step('unit-files', node('ci/unit-bucket.mjs',
          '--gates',
          'scripts/check-doc-paths.mjs',
          'scripts/check-discoverability.mjs',
          'scripts/risk-map.mjs',
          'ci/issue-matrix.mjs',
          '--',
          'node', '--experimental-strip-types', `--test-concurrency=${testConcurrency}`, '--test', ...unitFiles)),
      ],
    },
    win32: {
      script: 'test:win32', os: 'windows', wsl: 'WSL2/lib cell', plane: ['lib'], timeout: 'wsl-gate 35m',
      owner: 'wsl-gate', gate: 'required',
      steps: [step('win32-files', node('--experimental-strip-types', '--test',
        'tests/wsl-skills.test.ts', 'tests/fs-policy.test.ts', 'tests/relay-node.test.mjs'))],
    },
    node: {
      script: 'test:node', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests', gate: 'required',
      steps: [
        step('node-files', node('--experimental-strip-types', '--test', ...nodeFiles)),
        // Both tiers of each probe run concurrently inside this step; they share only the built lib/.
        step('host-materialize-pair', node('ci/host-shapes.mjs', 'tests/host-materialize.mjs')),
        step('host-declare-pair', node('ci/host-shapes.mjs', 'tests/host-declare.mjs')),
        step('persistent-shell-fallback', node('tests/persistent-shell-fallback.mjs')),
        step('shell-execute-shape', node('tests/shell-execute-shape.mjs')),
        step('typecheck-gate-self-test', node('scripts/typecheck-gate.mjs', '--self-test')),
        step('rank-parity-strict', node('scripts/check-rank-parity.mjs', '--strict')),
        step('host-prompt-parity', node('scripts/check-host-prompt-parity.mjs')),
      ],
    },
    capabilities: {
      script: 'test:capabilities', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests', gate: 'required',
      steps: [step('capability-files', node('--experimental-strip-types', '--test', ...capabilityFiles))],
    },
    seams: {
      script: 'test:seams', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m; suite 15m',
      owner: 'runtime-tests', gate: 'deliberate-red ledger',
      steps: [step('seam-ledger', node('scripts/run-seams.mjs'), { timeoutMs: 900_000 })],
    },
    'node-fresh': {
      script: 'test:node:fresh', os: 'portable', wsl: '—', plane: [], timeout: 'local',
      owner: 'maintainer', gate: 'manual',
      steps: [step('build', npm('run', 'build')), { id: 'node', bucket: 'node' }],
    },
    wsl: {
      script: 'test:wsl', os: 'windows', wsl: 'local distro', plane: ['src'], timeout: 'local',
      owner: 'maintainer', gate: 'manual', steps: localWslSteps,
    },
    rank: {
      script: 'test:rank', os: 'portable', wsl: '—', plane: [], timeout: 'local',
      owner: 'maintainer', gate: 'manual',
      steps: [step('rank-parity', node('scripts/check-rank-parity.mjs'))],
    },
    profile: {
      script: 'test:profile', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests', gate: 'required',
      steps: [step('profile-isolation', node('tests/host-profile-isolation.mjs'))],
    },
    compat: {
      script: 'test:compat', os: 'windows', wsl: 'WSL1', plane: ['lib'], timeout: 'compat-window 40m',
      owner: 'compat-window', gate: 'scheduled',
      steps: [step('compat-window', ['bash', 'scripts/verify-dsh-compat.sh'])],
    },
    replay: {
      script: 'test:replay', os: 'portable', wsl: '—', plane: [], timeout: 'local',
      owner: 'maintainer', gate: 'manual',
      steps: [step('replay', node('tests/replay/run.mjs'))],
    },
    mutation: {
      script: 'test:mutation', os: 'portable', wsl: '—', plane: [], timeout: 'local',
      owner: 'maintainer', gate: 'manual',
      steps: [step('mutation-gate', node('scripts/mutation-gate.mjs'), { timeoutMs: 1_800_000 })],
    },
    contract: {
      script: 'test:contract', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests/release', gate: 'required',
      steps: [step('host-contract', node('scripts/check-host-contract.mjs', '--check'))],
    },
    readings: {
      script: 'test:readings', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests/release', gate: 'required',
      steps: [step('release-readings', node('scripts/release-readings.mjs', '--check'))],
    },
    'apparatus-size': {
      script: 'test:apparatus-size', os: 'linux', wsl: '—', plane: [], timeout: 'lint-build 15m',
      owner: 'lint-build', gate: 'required',
      steps: [step('apparatus-size', node('scripts/check-apparatus-size.mjs'))],
    },
    shapes: {
      script: 'test:shapes', os: 'portable', wsl: 'optional', plane: [], timeout: 'local',
      owner: 'maintainer', gate: 'manual',
      steps: [step('smoke-shapes', node('--experimental-strip-types', 'scripts/smoke-shapes.mjs'))],
    },
    matrix: {
      script: 'test:matrix', os: 'linux', wsl: '—', plane: [], timeout: 'lint-build 15m',
      owner: 'lint-build', gate: 'required',
      steps: [
        step('release-matrix', node('scripts/check-release-matrix.mjs')),
        step('release-matrix-self-test', node('scripts/check-release-matrix.mjs', '--self-test'), { when: '--self-test' }),
      ],
    },
    'docs-claims': {
      script: 'test:docs-claims', os: 'portable', wsl: '—', plane: [], timeout: 'local',
      owner: 'maintainer', gate: 'manual',
      steps: [step('docs-claims', node('--experimental-strip-types', 'scripts/run-docs-claims.mjs'))],
    },
    'host-probe': {
      script: 'test:host-probe', os: 'windows', wsl: 'WSL1/2 lib', plane: ['lib'], timeout: 'wsl-gate 35m',
      owner: 'wsl-gate', gate: 'required',
      steps: [step('host-probe', node('tests/support/host-probe.mjs'))],
    },
    'realm-probe': {
      script: 'test:realm-probe', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests', gate: 'seam ledger',
      steps: [step('realm-probe', node('--experimental-strip-types', 'tests/support/realm-probe.mjs'))],
    },
    'confine-probe': {
      script: 'test:confine-probe', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests', gate: 'seam ledger',
      steps: [step('confine-probe', node('--experimental-strip-types', 'tests/support/confine-probe.mjs'))],
    },
    'rc2-consumers': {
      script: 'test:rc2-consumers', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests', gate: 'seam ledger',
      steps: [step('rc2-consumers', node('--experimental-strip-types', 'tests/support/rc2-consumers.mjs'))],
    },
    'command-census': {
      script: 'test:command-census', os: 'windows', wsl: 'WSL1/2 lib', plane: ['lib'], timeout: 'wsl-gate 35m',
      owner: 'wsl-gate', gate: 'required',
      steps: [step('command-census', node('tests/support/command-census.mjs'))],
    },
    world: {
      script: 'test:world', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests', gate: 'required',
      steps: [step('world-consistency', node('--experimental-strip-types', '--test', 'tests/world-consistency.test.mjs'))],
    },
    client: {
      script: 'test:client', os: 'linux', wsl: '—', plane: [], timeout: 'lint-build 15m',
      owner: 'lint-build', gate: 'required',
      steps: [step('client-dom', node('--test', 'tests/client-dom.test.mjs'))],
    },
    install: {
      script: 'test:install', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests', gate: 'required',
      steps: [step('install-shapes', node('--experimental-strip-types', '--test', 'tests/install-shapes.test.mjs'))],
    },
    session: {
      script: 'test:session', os: 'windows', wsl: 'WSL2', plane: ['lib'], timeout: 'wsl-gate 35m',
      owner: 'wsl-gate', gate: 'required',
      steps: [step('session-gate', node('--experimental-strip-types', 'tests/support/g5-session-probe.mjs'))],
    },
    'three-arm': {
      script: 'test:three-arm', os: 'windows', wsl: 'WSL2', plane: ['lib'], timeout: 'local',
      owner: 'maintainer', gate: 'manual',
      steps: [step('three-arm', node('--experimental-strip-types', 'tests/support/three-arm-runner.mjs'))],
    },
    'lib-sync': {
      script: 'verify:lib-sync', os: 'linux', wsl: '—', plane: [], timeout: 'lint-build 15m',
      owner: 'lint-build', gate: 'required',
      steps: [step('lib-sync', node('scripts/verify-lib-sync.mjs'))],
    },
    'verify-lib': {
      script: 'verify', os: 'linux', wsl: '—', plane: [], timeout: 'lint-build 15m',
      owner: 'lint-build', gate: 'required',
      steps: [step('verify-lib', node('scripts/verify-lib.mjs'))],
    },
    'artifact-identity': {
      script: 'verify:artifact', os: 'linux', wsl: '—', plane: [], timeout: 'lint-build 15m',
      owner: 'lint-build', gate: 'required',
      steps: [step('artifact-identity', node('scripts/verify-artifact-identity.mjs'))],
    },
    typecheck: {
      script: 'typecheck:gate', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests', gate: 'required',
      steps: [step('typecheck-gate', node('scripts/typecheck-gate.mjs'))],
    },
    'verify-install': {
      script: 'verify:install', os: 'linux', wsl: '—', plane: [], timeout: 'runtime-tests 20m',
      owner: 'runtime-tests', gate: 'required',
      steps: [step('verify-install', node('scripts/verify-install.mjs'))],
    },
    'wsl-src': {
      script: 'test:wsl-src', os: 'windows', wsl: 'WSL1/2', plane: ['src'], timeout: 'wsl-gate 35m',
      owner: 'wsl-gate', gate: 'required', runner: 'wsl', steps: wslSrcSteps,
    },
    'wsl-lib': {
      script: 'test:wsl-lib', os: 'windows', wsl: 'WSL1/2', plane: ['lib'], timeout: 'wsl-gate 35m',
      owner: 'wsl-gate', gate: 'required', runner: 'wsl', env: { DSH_WSL_TEST_PLANE: 'lib' }, steps: wslLibSteps,
    },
    'plane-src': {
      script: 'verify:plane', os: 'windows', wsl: 'WSL1/2', plane: ['src'], timeout: 'wsl-gate 35m',
      owner: 'wsl-gate', gate: 'required', runner: 'aggregate', steps: planeEvidence('src'),
    },
    'plane-lib': {
      script: 'test:plane-lib', os: 'windows', wsl: 'WSL1/2', plane: ['lib'], timeout: 'wsl-gate 35m',
      owner: 'wsl-gate', gate: 'required', runner: 'aggregate', steps: planeEvidence('lib'),
    },
  },
}

/** The catalogue projection, kept in one formatter so docs cannot drift from plan metadata. */
export function testPlanCatalogRows() {
  return Object.entries(TEST_PLAN.buckets).map(([id, bucket]) => {
    const entry = bucket.script ? `npm run ${bucket.script}` : `node ci/test-plan.mjs ${id}`
    const cells = [id, entry, bucket.os, bucket.wsl, bucket.plane.join('/') || '—', bucket.timeout, bucket.owner, bucket.gate]
    return `| ${cells.map(cell => `\`${cell}\``).join(' | ')} |`
  })
}

function executable(argv) {
  return process.platform === 'win32' && argv[0] === 'npm' ? 'npm.cmd' : argv[0]
}

function runSync(stepSpec, { capture = false, env = {} } = {}) {
  const options = {
    cwd: repoRoot,
    env: { ...process.env, ...env, ...(stepSpec.env ?? {}) },
    encoding: capture ? 'utf8' : undefined,
    stdio: capture ? 'pipe' : 'inherit',
    maxBuffer: 64 * 1024 * 1024,
    timeout: stepSpec.timeoutMs,
  }
  if (process.platform === 'win32' && stepSpec.argv[0] === 'npm') options.shell = true
  return spawnSync(executable(stepSpec.argv), stepSpec.argv.slice(1), options)
}

function failureStatus(result) {
  if (result.error !== undefined) return 1
  return result.status ?? 1
}

function runAggregate(bucket) {
  let failed = false
  for (const stepSpec of bucket.steps) {
    const result = runSync(stepSpec)
    if (result.status !== 0) failed = true
  }
  if (failed) process.exitCode = 1
  else console.log('plane evidence collected')
}

function runWsl(bucket) {
  mkdirSync(join(repoRoot, 'logs'), { recursive: true })
  const plane = bucket.plane[0]
  const prefix = plane === 'lib' ? 'lib-' : ''
  let failed = false
  for (const stepSpec of bucket.steps) {
    const started = Date.now()
    const result = runSync(stepSpec, { capture: true, env: bucket.env })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    writeFileSync(join(repoRoot, 'logs', `${prefix}${stepSpec.id}.log`), output)
    const rc = failureStatus(result)
    console.log(`::group::${prefix}${stepSpec.id}`)
    console.log(`rc=${rc}`)
    console.log(`elapsed=${Math.round((Date.now() - started) / 1000)}s`)
    const summary = output.split(/\r?\n/).filter(line =>
      plane === 'src'
        ? /checks passed|bash-session-real: RED|  FAIL/.test(line)
        : /  FAIL|: RED|checks passed/.test(line))
    for (const line of summary.slice(0, plane === 'src' ? 25 : 20)) console.log(line)
    if (stepSpec.id === 'bash-session-real' || (rc !== 0 && stepSpec.id === 'parity-selftest')) {
      console.log(output.trimEnd())
    } else {
      console.log(output.trimEnd().split('\n').slice(plane === 'src' ? -6 : -8).join('\n'))
    }
    console.log('::endgroup::')
    if (rc !== 0) failed = true
  }
  if (failed) process.exitCode = 1
}

function runBucket(id, args = []) {
  const bucket = TEST_PLAN.buckets[id]
  if (bucket === undefined) throw new Error(`unknown test bucket: ${id}`)
  // `npm run verify:plane -- <log> <src|lib> [module ...]` remains the one-command utility spelling;
  // without arguments the same bucket runs CI's complete src-plane evidence set from the plan.
  if (id === 'plane-src' && args.length > 0) {
    const result = runSync(step('verify-plane-log', node('scripts/verify-plane-log.mjs', ...args)))
    if (result.error !== undefined || result.status !== 0) process.exitCode = failureStatus(result)
    return
  }
  if (bucket.runner === 'wsl') return runWsl(bucket)
  if (bucket.runner === 'aggregate') return runAggregate(bucket)
  // Preserve the usual `npm run <script> -- <args>` utility spellings for single-command buckets
  // (for example test:replay -- --only …, test:contract -- --update and typecheck:gate -- --record).
  const forwardArgs = args.length > 0 && bucket.steps.length === 1
    && bucket.steps[0].argv !== undefined && bucket.steps[0].when === undefined
  for (const plannedStep of bucket.steps) {
    const stepSpec = forwardArgs ? { ...plannedStep, argv: [...plannedStep.argv, ...args] } : plannedStep
    if (stepSpec.when !== undefined && !args.includes(stepSpec.when)) continue
    if (stepSpec.argv === undefined) {
      runBucket(stepSpec.bucket)
      continue
    }
    const result = runSync(stepSpec, { env: bucket.env })
    if (result.error !== undefined) {
      console.error(`test-plan: ${id}/${stepSpec.id}: ${result.error.message}`)
      process.exitCode = 1
      return
    }
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1
      return
    }
  }
}

function main(argv) {
  const [flag, ...args] = argv
  if (flag === '--list') {
    console.log(Object.keys(TEST_PLAN.buckets).join('\n'))
    return
  }
  if (flag === '--json') {
    console.log(JSON.stringify(TEST_PLAN, null, 2))
    return
  }
  if (flag === undefined || flag.startsWith('-')) {
    console.error('usage: node ci/test-plan.mjs <bucket> | --list | --json')
    process.exitCode = 2
    return
  }
  try {
    runBucket(flag, args)
  } catch (error) {
    console.error(`test-plan: ${error?.message ?? error}`)
    process.exitCode = 1
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
