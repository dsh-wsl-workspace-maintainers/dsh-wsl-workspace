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
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const node = (...argv) => ['node', ...argv]
const npm = (...argv) => ['npm', ...argv]
const step = (id, argv, extra = {}) => ({ id, argv, ...extra })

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
  'tests/support/driver-equivalence.test.mjs',
  'tests/support/three-arm.test.mjs',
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
  'tests/capabilities/client-apply-compat.test.mjs',
  'tests/capabilities/client-references.test.mjs',
  'tests/capabilities/jobs.test.mjs',
  'tests/capabilities/jobs-registry.test.mjs',
  'tests/capabilities/skills.test.mjs',
  'tests/capabilities/skills-discovery.test.mjs',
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
        step('unit-files', node('--experimental-strip-types', '--test', ...unitFiles)),
        step('doc-paths', node('scripts/check-doc-paths.mjs')),
        step('discoverability', node('scripts/check-discoverability.mjs')),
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
        step('host-materialize', node('tests/host-materialize.mjs')),
        step('host-materialize-pty', node('tests/host-materialize.mjs', '--pty')),
        step('host-declare', node('tests/host-declare.mjs')),
        step('host-declare-pty', node('tests/host-declare.mjs', '--pty')),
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

export const RISKS = Object.freeze({
  'R-PATH-SHAPE': Object.freeze({ surface: 'path/fs', invariant: 'UNC, drive and Linux paths resolve to the same session world without escaping the workspace.' }),
  'R-PATH-POLICY': Object.freeze({ surface: 'path/fs', invariant: 'The policy is judged on the resolved target and denies writes outside the allowed roots.' }),
  'R-FS-ENCODING': Object.freeze({ surface: 'path/fs', invariant: 'UTF-16LE, UTF-8, NUL and odd-length captures are decoded without losing bytes or throwing.' }),
  'R-FS-LIMITS': Object.freeze({ surface: 'path/fs', invariant: 'Empty, boundary and over-limit inputs are refused or truncated with an explicit result.' }),
  'R-SHELL-LIFETIME': Object.freeze({ surface: 'shell', invariant: 'A shell keeps state while alive, rebuilds only when necessary, and never replays a live command.' }),
  'R-SHELL-CANCEL': Object.freeze({ surface: 'shell', invariant: 'Caller cancellation and timeout are distinct, bounded, and leave the next call usable.' }),
  'R-SHELL-OUTPUT': Object.freeze({ surface: 'shell', invariant: 'stdout and stderr preserve bytes across caps, spills, signals and multi-byte boundaries.' }),
  'R-JOBS-OWNERSHIP': Object.freeze({ surface: 'jobs', invariant: 'Only the live owner can read or stop a job, and disposal reaps only that owner’s children.' }),
  'R-JOBS-OUTPUT': Object.freeze({ surface: 'jobs', invariant: 'Background output is pulled exactly once across empty, incremental, capped and completed states.' }),
  'R-SEARCH-PARSE': Object.freeze({ surface: 'search', invariant: 'grep/glob frames parse empty, truncated, NUL and multi-byte input without inventing matches.' }),
  'R-SEARCH-LIMITS': Object.freeze({ surface: 'search', invariant: 'Result caps are inclusive at the boundary and preserve partial results after timeout or spill.' }),
  'R-SKILLS-DISCOVERY': Object.freeze({ surface: 'skills', invariant: 'Nested, linked and malformed skill roots are discovered within depth/root budgets.' }),
  'R-SKILLS-CACHE': Object.freeze({ surface: 'skills', invariant: 'Create, edit, delete and dispose invalidate the catalog without stale or duplicate entries.' }),
  'R-PRESET-TRANSFORM': Object.freeze({ surface: 'preset', invariant: 'Variant generation replaces or removes each target row exactly once and preserves unknown rows.' }),
  'R-PRESET-DECLARATION': Object.freeze({ surface: 'preset', invariant: 'Declaration publication is atomic, stale entries are retired, and nested groups stay whole.' }),
  'R-CLIENT-STATE': Object.freeze({ surface: 'client', invariant: 'Healthy, loading, empty, error and busy states render the text and actions a user can act on.' }),
  'R-CLIENT-REFERENCES': Object.freeze({ surface: 'client', invariant: 'File references from WSL sessions open the same resource the session can read.' }),
  'R-WORKSPACE-LIFECYCLE': Object.freeze({ surface: 'workspace', invariant: 'Create, open, list, reload and close are idempotent under retry and roll back partial failure.' }),
  'R-PACKAGING-CLOSURE': Object.freeze({ surface: 'packaging', invariant: 'Every install shape resolves the same declared closure and fails loudly when it does not.' }),
  'R-HOST-COMPAT': Object.freeze({ surface: 'host', invariant: 'Host-version boundaries select a supported API shape and fail closed on malformed evidence.' }),
  'R-REALM-BOUNDARY': Object.freeze({ surface: 'host', invariant: 'Services and tools are called in the realm that owns them, with a positive control for the other realm.' }),
  'R-APPARATUS-INTEGRITY': Object.freeze({ surface: 'apparatus', invariant: 'The test apparatus measures the shipped object, names its premises, and cannot pass by measuring nothing.' }),
})

const BUCKET_METADATA = {
  unit: { layer: 'capability', surface: ['path/fs', 'preset', 'shell', 'client', 'apparatus'], riskIds: ['R-PATH-SHAPE', 'R-FS-ENCODING', 'R-FS-LIMITS', 'R-PRESET-TRANSFORM', 'R-SHELL-CANCEL', 'R-CLIENT-STATE', 'R-APPARATUS-INTEGRITY'], oracle: 'Pure functions and fake boundaries obey their declared invariants.', portability: { host: 'any' } },
  win32: { layer: 'capability', surface: ['skills', 'path/fs', 'shell'], riskIds: ['R-SKILLS-DISCOVERY', 'R-SKILLS-CACHE', 'R-PATH-POLICY', 'R-SHELL-LIFETIME'], oracle: 'Windows-only adapters preserve the same contracts as the portable core.', portability: { host: 'pinned' } },
  node: { layer: 'capability', surface: ['preset', 'shell', 'jobs', 'search', 'packaging', 'apparatus'], riskIds: ['R-PRESET-TRANSFORM', 'R-PRESET-DECLARATION', 'R-SHELL-LIFETIME', 'R-JOBS-OWNERSHIP', 'R-JOBS-OUTPUT', 'R-SEARCH-PARSE', 'R-PACKAGING-CLOSURE', 'R-APPARATUS-INTEGRITY'], oracle: 'Real host integration points are mounted, called and observed in the correct realm.', portability: { host: 'pinned' } },
  capabilities: { layer: 'capability', surface: ['path/fs', 'preset', 'shell', 'jobs', 'search', 'skills', 'client', 'workspace', 'host'], riskIds: ['R-PATH-SHAPE', 'R-PRESET-TRANSFORM', 'R-PRESET-DECLARATION', 'R-SHELL-LIFETIME', 'R-JOBS-OWNERSHIP', 'R-JOBS-OUTPUT', 'R-SEARCH-LIMITS', 'R-SKILLS-DISCOVERY', 'R-SKILLS-CACHE', 'R-CLIENT-STATE', 'R-CLIENT-REFERENCES', 'R-WORKSPACE-LIFECYCLE', 'R-HOST-COMPAT'], oracle: 'Neutral capability invariants hold across representative input classes and boundaries without issue-specific hints.', portability: { host: 'pinned' } },
  seams: { layer: 'regression', surface: ['client', 'search', 'path/fs', 'host'], riskIds: ['R-CLIENT-STATE', 'R-SEARCH-PARSE', 'R-FS-ENCODING', 'R-REALM-BOUNDARY'], oracle: 'The observed red/skip set equals the declared ledger and every probe has a live positive control.', portability: { host: 'pinned' } },
  'node-fresh': { layer: 'capability', surface: ['packaging'], riskIds: ['R-PACKAGING-CLOSURE'], oracle: 'A clean rebuild runs the same node bucket without stale artifacts.', portability: { host: 'pinned' } },
  wsl: { layer: 'e2e', surface: ['path/fs', 'shell'], riskIds: ['R-PATH-SHAPE', 'R-FS-ENCODING', 'R-SHELL-LIFETIME'], oracle: 'A real distribution completes the smoke round-trip and reports failures explicitly.', portability: { host: 'pinned' } },
  rank: { layer: 'capability', surface: ['skills'], riskIds: ['R-SKILLS-DISCOVERY'], oracle: 'Provider ranks match the host implementation or fail as not verified.', portability: { host: 'pinned' } },
  profile: { layer: 'regression', surface: ['packaging', 'preset'], riskIds: ['R-PACKAGING-CLOSURE', 'R-PRESET-DECLARATION'], oracle: 'Profile-shaped installs stay isolated and name missing closure packages.', portability: { host: 'pinned' } },
  compat: { layer: 'e2e', surface: ['packaging', 'host'], riskIds: ['R-PACKAGING-CLOSURE', 'R-HOST-COMPAT'], oracle: 'Each declared host release installs, starts, answers and uninstalls in an isolated profile.', portability: { host: 'multi' } },
  replay: { layer: 'discovery', surface: ['multi'], riskIds: ['R-APPARATUS-INTEGRITY'], oracle: 'Every canonical defect class is re-planted and noticed by a named check.', portability: { host: 'pinned' } },
  mutation: { layer: 'discovery', surface: ['multi'], riskIds: ['R-APPARATUS-INTEGRITY'], oracle: 'Every high-risk mutant is killed and the overall mutation score stays above the declared floor.', portability: { host: 'pinned' } },
  contract: { layer: 'capability', surface: ['preset', 'host'], riskIds: ['R-PRESET-DECLARATION', 'R-HOST-COMPAT'], oracle: 'Service names, worlds and mounts have no undeclared collision.', portability: { host: 'pinned' } },
  readings: { layer: 'regression', surface: ['release'], riskIds: ['R-APPARATUS-INTEGRITY'], oracle: 'Release readings are present, current and derived from the shipped tree.', portability: { host: 'pinned' } },
  'apparatus-size': { layer: 'regression', surface: ['apparatus'], riskIds: ['R-APPARATUS-INTEGRITY'], oracle: 'The apparatus stays inside its declared size budget.', portability: { host: 'any' } },
  shapes: { layer: 'capability', surface: ['path/fs', 'shell'], riskIds: ['R-PATH-SHAPE', 'R-SHELL-OUTPUT'], oracle: 'Representative input shapes survive the public execution path.', portability: { host: 'any' } },
  matrix: { layer: 'regression', surface: ['release'], riskIds: ['R-HOST-COMPAT'], oracle: 'Declared releases and compatibility evidence stay in sync.', portability: { host: 'any' } },
  'docs-claims': { layer: 'regression', surface: ['docs'], riskIds: ['R-APPARATUS-INTEGRITY'], oracle: 'Documentation claims match the code and constants they describe.', portability: { host: 'any' } },
  'host-probe': { layer: 'e2e', surface: ['host'], riskIds: ['R-HOST-COMPAT', 'R-APPARATUS-INTEGRITY'], oracle: 'A real host exposes the expected plugin surface and reports its own premises.', portability: { host: 'multi' } },
  'realm-probe': { layer: 'regression', surface: ['host', 'path/fs'], riskIds: ['R-REALM-BOUNDARY'], oracle: 'The same call answers in one realm and fails in the other, and the mutation removes the token.', portability: { host: 'pinned' } },
  'confine-probe': { layer: 'regression', surface: ['path/fs', 'host'], riskIds: ['R-PATH-POLICY', 'R-REALM-BOUNDARY'], oracle: 'Sandbox ownership is observed in both the root and generated world.', portability: { host: 'pinned' } },
  'rc2-consumers': { layer: 'capability', surface: ['host', 'workspace'], riskIds: ['R-REALM-BOUNDARY', 'R-WORKSPACE-LIFECYCLE'], oracle: 'Each derived consumer is mounted and called once with its realm recorded.', portability: { host: 'pinned' } },
  'command-census': { layer: 'capability', surface: ['shell'], riskIds: ['R-SHELL-LIFETIME', 'R-SHELL-CANCEL', 'R-SHELL-OUTPUT'], oracle: 'Representative real commands settle inside their own deadline without protocol leakage.', portability: { host: 'pinned' } },
  world: { layer: 'regression', surface: ['path/fs', 'search', 'client'], riskIds: ['R-PATH-SHAPE', 'R-SEARCH-LIMITS', 'R-CLIENT-REFERENCES'], oracle: 'Every provider derives the same world for the same cwd or refuses explicitly.', portability: { host: 'pinned' } },
  client: { layer: 'regression', surface: ['client'], riskIds: ['R-CLIENT-STATE', 'R-CLIENT-REFERENCES', 'R-WORKSPACE-LIFECYCLE'], oracle: 'The committed client renders every reachable state and dispatches the expected action.', portability: { host: 'pinned' } },
  install: { layer: 'regression', surface: ['packaging'], riskIds: ['R-PACKAGING-CLOSURE'], oracle: 'Every supported install shape loads the published entry or names the missing closure.', portability: { host: 'pinned' } },
  session: { layer: 'e2e', surface: ['shell', 'path/fs', 'skills', 'jobs'], riskIds: ['R-SHELL-LIFETIME', 'R-PATH-SHAPE', 'R-SKILLS-DISCOVERY', 'R-JOBS-OUTPUT'], oracle: 'One real WSL session completes all six tool tasks with per-cell ceilings.', portability: { host: 'pinned' } },
  'three-arm': { layer: 'e2e', surface: ['host', 'workspace'], riskIds: ['R-PATH-SHAPE', 'R-REALM-BOUNDARY', 'R-WORKSPACE-LIFECYCLE'], oracle: 'A/B/C attribute a boundary failure only when both prerequisite arms pass.', portability: { host: 'pinned' } },
  'lib-sync': { layer: 'static', surface: ['packaging'], riskIds: ['R-PACKAGING-CLOSURE', 'R-APPARATUS-INTEGRITY'], oracle: 'Committed lib bytes exactly match HEAD.', portability: { host: 'any' } },
  'verify-lib': { layer: 'static', surface: ['packaging'], riskIds: ['R-PACKAGING-CLOSURE'], oracle: 'Every builtin call in lib has a matching node: import.', portability: { host: 'any' } },
  'artifact-identity': { layer: 'static', surface: ['packaging'], riskIds: ['R-PACKAGING-CLOSURE', 'R-APPARATUS-INTEGRITY'], oracle: 'Ignore-scripts and prepack builds produce byte-identical tarballs.', portability: { host: 'any' } },
  typecheck: { layer: 'static', surface: ['apparatus'], riskIds: ['R-APPARATUS-INTEGRITY'], oracle: 'Type errors do not exceed the declared baseline.', portability: { host: 'pinned' } },
  'verify-install': { layer: 'static', surface: ['packaging'], riskIds: ['R-PACKAGING-CLOSURE'], oracle: 'The install tree satisfies the package manifest and runtime closure.', portability: { host: 'any' } },
  'wsl-src': { layer: 'e2e', surface: ['path/fs', 'shell', 'search', 'host'], riskIds: ['R-PATH-SHAPE', 'R-SHELL-LIFETIME', 'R-SEARCH-PARSE', 'R-HOST-COMPAT'], oracle: 'The src plane passes the real-WSL compatibility sequence.', portability: { host: 'pinned' } },
  'wsl-lib': { layer: 'e2e', surface: ['path/fs', 'shell', 'search', 'host'], riskIds: ['R-PATH-SHAPE', 'R-SHELL-LIFETIME', 'R-SEARCH-PARSE', 'R-HOST-COMPAT'], oracle: 'The shipped lib plane passes the same real-WSL sequence.', portability: { host: 'pinned' } },
  'plane-src': { layer: 'e2e', surface: ['path/fs', 'shell', 'search', 'host'], riskIds: ['R-APPARATUS-INTEGRITY', 'R-HOST-COMPAT'], oracle: 'Every src-plane log contains the expected module reading.', portability: { host: 'pinned' } },
  'plane-lib': { layer: 'e2e', surface: ['path/fs', 'shell', 'search', 'host'], riskIds: ['R-APPARATUS-INTEGRITY', 'R-HOST-COMPAT'], oracle: 'Every lib-plane log contains the expected module reading.', portability: { host: 'pinned' } },
}

for (const [id, metadata] of Object.entries(BUCKET_METADATA)) {
  const bucket = TEST_PLAN.buckets[id]
  if (bucket === undefined) throw new Error(`test metadata names an unknown bucket: ${id}`)
  Object.assign(bucket, metadata)
}
for (const [id, bucket] of Object.entries(TEST_PLAN.buckets)) {
  if (BUCKET_METADATA[id] === undefined) throw new Error(`test bucket has no risk metadata: ${id}`)
  for (const riskId of bucket.riskIds) {
    if (RISKS[riskId] === undefined) throw new Error(`${id} names an unknown risk: ${riskId}`)
  }
}

/** The catalogue projection, kept in one formatter so docs cannot drift from plan metadata. */
export function testPlanCatalogRows() {
  return Object.entries(TEST_PLAN.buckets).map(([id, bucket]) => {
    const entry = bucket.script ? `npm run ${bucket.script}` : `node ci/test-plan.mjs ${id}`
    const cells = [id, entry, bucket.os, bucket.wsl, bucket.plane.join('/') || '—', bucket.timeout, bucket.owner, bucket.gate]
    return `| ${cells.map(cell => `\`${cell}\``).join(' | ')} |`
  })
}

export function testPlanRiskRows() {
  return Object.entries(TEST_PLAN.buckets).map(([id, bucket]) => {
    const cells = [id, bucket.layer, bucket.surface.join('/'), bucket.riskIds.join(','), bucket.oracle, bucket.portability.host]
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
