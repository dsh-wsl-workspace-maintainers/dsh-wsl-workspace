/**
 * The relay-interpreter face: the pure decisions behind issue #40/#50.
 *
 * `@deepseek-ai/dsh-tool-subagent`-style host drift is not the subject here; this probe drives the
 * three functions that decide whether a persistent (PTY) shell may be mounted: which executable
 * candidates exist, what a candidate says it is, and whether the resolution is a real node or the
 * Electron executable in disguise. All three are pure (or injected), so this runs without a host.
 *
 * Usage: node probes/relay-surface.mjs
 */
import { join } from 'node:path'

const {
  classifyNodeProbe,
  isElectronHost,
  persistentShellAllowed,
  relayNodeCandidates,
} = await import('../src/shared/relay-node.ts')

const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

// #40: an Electron executable answers `["<node version>", "<electron version>"]`; a real node
// answers `["<version>", null]`. No version-shaped check can separate them.
const cases = {
  node: '["24.21.0",null]',
  electron: '["24.21.0","44.7.0"]',
  old: '["18.19.0",null]',
  garbage: 'not json',
}
const classified = Object.fromEntries(Object.entries(cases).map(([label, stdout]) => [label, classifyNodeProbe(stdout)]))
say('classify', {
  nodeOk: classified.node.ok === true,
  electronOk: classified.electron.ok,
  electronReason: classified.electron.reason,
  oldOk: classified.old.ok,
  garbageOk: classified.garbage.ok,
})

// Candidate order: argv payload, then the payload beside the executable, then the Desktop's own
// node launcher. A duplicate path appears once.
const runtime = 'C:\\Apps\\DF\\resources\\runtime\\primary-runtime'
const nodeAt = root => join(root, 'dependencies', 'node', 'bin', 'node.exe')
const candidates = relayNodeCandidates({
  argv: ['C:\\Apps\\DF\\DeepSeek Harness.exe', runtime],
  execPath: 'C:\\Apps\\DF\\DeepSeek Harness.exe',
  env: { DSH_DESKTOP_NODE_EXECUTABLE: 'C:\\Apps\\DF\\DeepSeek Harness.exe' },
  platform: 'win32',
  exists: path => [nodeAt(runtime), 'C:\\Apps\\DF\\DeepSeek Harness.exe'].includes(path),
})
say('candidates', {
  count: candidates.length,
  first: candidates[0]?.path ?? null,
  firstFromArgv: candidates[0]?.source?.includes('argv') === true,
  desktopNodeLast: candidates.at(-1)?.source === 'DSH_DESKTOP_NODE_EXECUTABLE',
  unique: new Set(candidates.map(candidate => candidate.path.toLowerCase())).size === candidates.length,
})

// #40's actual repair: a `fallback: true` resolution (the Electron executable is the only thing
// left) must demote the persistent shell even when the substrate probe said PTY works.
const resolution = fallback => ({ path: 'C:\\Apps\\DF\\DeepSeek Harness.exe', source: 'test', rejected: [], fallback })
const table = {
  'probe-yes/real-node': persistentShellAllowed(true, resolution(false)),
  'probe-yes/fallback': persistentShellAllowed(true, resolution(true)),
  'probe-no/real-node': persistentShellAllowed(false, resolution(false)),
  'probe-yes/no-resolution': persistentShellAllowed(true, undefined),
}
say('persistent-shell', table)

// In this plain-node probe the host is not Electron; the real host's answer is covered by L3.
say('host-kind', { electron: isElectronHost(), execPathIsNode: process.execPath.toLowerCase().endsWith('node.exe') })