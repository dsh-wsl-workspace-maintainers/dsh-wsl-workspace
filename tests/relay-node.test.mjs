// #40 Under ConPTY the Desktop Electron executable writes no shell bytes.
// Probe the candidate list independently from the interpreter and mount decisions.
import test from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import {
  classifyNodeProbe, isElectronHost, pathNodeCandidates, persistentShellAllowed,
  probeRelayNode, relayNodeCandidates, resolveRelayNode,
} from '../src/shared/relay-node.ts'

const ELECTRON = 'C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe'
const RUNTIME = 'C:\\Program Files\\DeepSeek Harness\\resources\\runtime\\primary-runtime'
const BUNDLED = `${RUNTIME}\\dependencies\\node\\bin\\node.exe`

/** A Desktop host command line, as `DesktopHostProcess` builds it. */
const DESKTOP_ARGV = [
  ELECTRON,
  '--expose-internals',
  'C:\\Program Files\\DeepSeek Harness\\resources\\app.asar.unpacked\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\bin.js',
  'C:\\Program Files\\DeepSeek Harness\\resources\\app.asar.unpacked\\dsh',
  'C:\\Users\\tester\\.dsh\\profiles\\desktop',
  RUNTIME,
  'C:\\Program Files\\DeepSeek Harness\\resources\\runtime\\pnpm\\bin\\pnpm.mjs',
  'C:\\Program Files\\DeepSeek Harness\\resources\\runtime\\bin',
]

function desktop(overrides = {}) {
  return relayNodeCandidates({
    argv: DESKTOP_ARGV, execPath: ELECTRON, platform: 'win32',
    env: { DSH_DESKTOP_NODE_EXECUTABLE: ELECTRON }, exists: () => true,
    ...overrides,
  })
}

test('the Desktop runtime payload named in argv is the first candidate', () => {
  const candidates = desktop()
  assert.equal(candidates[0].path, BUNDLED)
  assert.match(candidates[0].source, /argv/)
  // The payload the Desktop's own node launcher names is kept, but only after
  // the real payload: on the Desktop it points at the Electron executable.
  const env = candidates.find(candidate => candidate.path === ELECTRON)
  assert.ok(env !== undefined, `the env candidate should still be listed: ${JSON.stringify(candidates)}`)
  assert.match(env.source, /DSH_DESKTOP_NODE_EXECUTABLE/)
  assert.ok(
    candidates.findIndex(candidate => candidate.path === BUNDLED) < candidates.indexOf(env),
    'the bundled payload must be preferred over the env variable',
  )
})

test('the same payload is found beside the executable, and only once', () => {
  const candidates = desktop({ argv: [ELECTRON, '--expose-internals', 'entry.js', RUNTIME], env: {} })
  // argv and the executable-relative lookup name the same file.
  assert.equal(candidates.filter(candidate => candidate.path === BUNDLED).length, 1)
  assert.match(candidates[0].source, /argv/)
})

test('a candidate that does not exist is dropped', () => {
  const candidates = desktop({ exists: path => path === BUNDLED })
  assert.deepEqual(candidates.map(candidate => candidate.path), [BUNDLED])
})

test('a POSIX host looks for `node`, and a macOS bundle finds its Resources payload', () => {
  // The module always runs on the host's own platform, so `join`/`dirname` are
  // the host's — build the expectation the same way rather than hard-coding a
  // separator the test machine may not use.
  const exe = join('/Applications', 'DeepSeek Harness.app', 'Contents', 'MacOS', 'DeepSeek Harness')
  const bundled = join(dirname(exe), '..', 'Resources', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node')
  const candidates = relayNodeCandidates({
    argv: [exe, 'entry.js'],
    execPath: exe,
    env: {},
    platform: 'darwin',
    exists: () => true,
  })
  assert.ok(candidates.some(candidate => candidate.path === bundled), JSON.stringify(candidates))
  for (const candidate of candidates) assert.match(candidate.path, /node$/, 'a POSIX host looks for `node`, not `node.exe`')
})

test('the probe accepts a real node and rejects the Electron executable', () => {
  assert.deepEqual(classifyNodeProbe('["24.21.0",null]'), { ok: true, version: '24.21.0' })
  // With ELECTRON_RUN_AS_NODE both versions are present. A bare --version
  // string or JSON followed by the result of -p must also be rejected.
  for (const [output, reason] of [
    ['["24.21.0","38.4.0"]', /Electron 38\.4\.0/],
    ['v38.4.0\n', /did not report a node version/],
    ['["24.13.1",null]true\n'],
    ['["18.20.0",null]', /older than/],
    [''],
    ['["24.0.0","38.4.0","extra"]'],
  ]) {
    const probe = classifyNodeProbe(output)
    assert.equal(probe.ok, false, output)
    if (reason) assert.match(probe.reason, reason)
  }
})

test('the running node passes the probe; a missing executable does not', async () => {
  const probe = await probeRelayNode(process.execPath)
  assert.equal(probe.ok, true, JSON.stringify(probe))
  assert.equal(probe.ok === true ? probe.version : '', process.versions.node)
  const missing = await probeRelayNode('dsh-wsl-workspace-no-such-node-9f2c')
  assert.equal(missing.ok, false)
})

test('a non-Electron host keeps process.execPath and spawns nothing', async () => {
  assert.equal(isElectronHost(), false, 'these tests run on plain node')
  const resolution = await resolveRelayNode()
  assert.equal(resolution.path, process.execPath)
  assert.equal(resolution.fallback, false)
  assert.deepEqual(resolution.rejected, [])
})

test('the PATH lookup answers with a list, never throws', async () => {
  const candidates = await pathNodeCandidates(process.platform)
  assert.ok(Array.isArray(candidates))
  for (const candidate of candidates) assert.match(candidate.source, /on PATH/)
})

// #51 Falling back to Electron must demote only the persistent shell.
test('a fallback interpreter demotes the persistent shell, and only that', () => {
  const resolved = fallback => ({ path: fallback ? ELECTRON : BUNDLED, source: 'fixture', rejected: [], fallback })
  for (const [ready, node, expected, why] of [
    [true, resolved(false), true, 'probe yes + real node: mount, exactly as before'],
    [true, resolved(true), false, 'probe yes + Electron last resort: demote, which is the issue #51 row'],
    [false, resolved(false), false, 'a probe that already said no stays no'],
    [true, undefined, false, 'no interpreter answer is not a yes: the mount needs both halves'],
    [false, undefined, false, 'neither half: no mount'],
  ]) assert.equal(persistentShellAllowed(ready, node), expected, why)
})
