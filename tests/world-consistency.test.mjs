// #86 search missed drive paths. #49 the client missed translations.
// Drive every provider with the smoke suite's shapes and independently
// inventory source imports so a new decision point cannot go unnoticed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { workspaceStore } from './support/workspace-store.ts'
import { DRIVE_CWD, DRIVE_DISTRO, PROVIDERS, WORKSPACE_SHAPES as SHAPES, workspaceStoreEntries } from './replay/shapes.mjs'

// Seed the same registrations a session's environment contributor sees
// before importing any host code. No dependency on a local default distro.
const store = workspaceStore(test, workspaceStoreEntries())
const { resolveTarget } = await import('../src/host/wsl-search.ts')
const { buildSessionSpec, PROBE_CONFIG } = await import('../src/host/wsl-bash-tool.ts')
const { backendCwd } = await import('../src/host/wsl-terminal-tool.ts')
const { worktreeCommand } = await import('../src/host/wsl-worktree-context.ts')
const { WslSkillsProvider } = await import('../src/host/wsl-skills.ts')
const { fileAddressFor, isWslWorkspace, distroOfWorkspace, rewriteReferenceAddress } = await import('../src/client/references.ts')
const { joinUnc } = await import('../src/shared/paths.ts')

const refused = { kind: 'refused' }
const requested = '/tmp/g1/probe'
function searchOf(cwd, configured) {
  const target = resolveTarget(cwd, configured)
  return target == null ? refused : { kind: 'world', distro: target.distro, linuxCwd: target.linuxCwd }
}

// A distro alone says nothing about the session's directory.
function bashOf(cwd, distro = '') {
  const argv = buildSessionSpec({ ...PROBE_CONFIG, distro }, cwd)?.argv ?? []
  const at = flag => argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined
  const linuxCwd = at('--cd')
  return linuxCwd === undefined ? refused : { kind: 'world', distro: at('-d'), linuxCwd }
}

// The profile routes only WSL shares. Native drive repositories stay on the
// host even when a shell session has a configured distribution.
function worktreeOf(cwd) {
  if (cwd === undefined) return refused
  try {
    const args = worktreeCommand(cwd, ['git', 'status'], {})
    return { kind: 'world', distro: args[args.indexOf('-d') + 1], linuxCwd: args[args.indexOf('--cd') + 1] }
  } catch (error) {
    assert.match(error.message, /Missing WSL worktree coordinate/)
    return refused
  }
}

function terminalOf(cwd) {
  try {
    const path = backendCwd(requested, cwd)
    return path === undefined || path === cwd ? refused : { kind: 'world', path }
  } catch {
    return refused
  }
}

// An empty catalog looks the same whether or not the provider looked.
// Record every substrate call, including the actual spelling used for I/O.
async function skillsOf(cwd) {
  const paths = []
  const record = answer => async path => {
    paths.push(path)
    return answer()
  }
  const io = { readdir: record(() => []), readFile: record(() => ''), stat: record(() => ({ isDirectory: true })) }
  const controller = new AbortController()
  try {
    const provider = new WslSkillsProvider({ signal: controller.signal, invalidate() {} }, io)
    const candidates = await provider.list(cwd === undefined ? {} : { cwd })
    return paths.length ? { kind: 'world', reads: paths.length, paths, candidates } : { kind: 'quiet' }
  } finally {
    controller.abort()
  }
}

const probes = { worktree: worktreeOf, search: searchOf, bash: bashOf, terminal: terminalOf, skills: skillsOf }
async function isolated(run) {
  const saved = { ...process.env }
  try {
    return await run()
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
  }
}

// Both drive gaps closed in #101. A declared gap must still be failing,
// and may only be registered against a cell that should serve the shape.
const REGISTERED_GAPS = new Map()
function judge(shape, provider, reading, gaps = REGISTERED_GAPS) {
  const expected = shape.expect[provider]
  const key = `${provider}/${shape.id}`
  if (gaps.has(key)) {
    if (expected !== 'world') {
      return [`${key}: registered, but the table expects '${expected}' — a gap can only be recorded against a cell that should work`]
    }
    return reading.kind === 'world'
      ? [`${key}: the registered gap now answers correctly — delete the entry from REGISTERED_GAPS`] : []
  }
  const cell = `${shape.id}/${provider}`
  if (expected !== reading.kind) return [`${cell}: expected ${expected}, got ${reading.kind}`]
  if (expected !== 'world' || provider === 'skills') return []
  const target = provider === 'terminal' ? { path: joinUnc(shape.world.distro, requested) } : shape.world
  return Object.entries(target).filter(([field, value]) => reading[field] !== value)
    .map(([field, value]) => `${cell}: ${field} ${JSON.stringify(reading[field])} ≠ ${JSON.stringify(value)}`)
}

test('every provider derives the same world for the same cwd, or refuses out loud', async () => {
  const disagreements = []
  for (const shape of SHAPES) {
    for (const provider of PROVIDERS) {
      const reading = await isolated(() => {
        Object.assign(process.env, shape.sessionEnv)
        return probes[provider](shape.cwd, shape.configured)
      })
      disagreements.push(...judge(shape, provider, reading))
    }
  }
  assert.deepEqual(disagreements, [], `world decisions disagree:\n  ${disagreements.join('\n  ')}`)
})

test('the registry arithmetic bites in both directions', () => {
  const shape = SHAPES.find(entry => entry.id === 'drive-workspace')
  assert.ok(shape !== undefined, 'the drive-workspace cell must exist')
  const probeGaps = new Map([['skills/drive-workspace', 'control: a registered cell']])

  const closed = judge(shape, 'skills', { kind: 'world', reads: 3 }, probeGaps)
  assert.equal(closed.length, 1, 'a paid debt must redden, not pass')
  assert.match(closed[0], /delete the entry from REGISTERED_GAPS/)

  const stillOpen = judge(shape, 'skills', { kind: 'quiet' }, probeGaps)
  assert.deepEqual(stillOpen, [], 'an open, declared gap is the one state that may pass')

  const relative = SHAPES.find(entry => entry.id === 'relative')
  assert.ok(relative !== undefined)
  assert.deepEqual(judge(relative, 'terminal', { kind: 'refused' }), [],
    'a cell the table expects to refuse passes when it refuses')
  const misRegistered = judge({ ...shape, expect: { ...shape.expect, skills: 'quiet' } }, 'skills', { kind: 'quiet' }, probeGaps)
  assert.equal(misRegistered.length, 1, 'a gap recorded against a cell the table does not expect to work must redden')
  assert.match(misRegistered[0], /a gap can only be recorded/)

  const drift = judge(shape, 'search', { kind: 'world', distro: DRIVE_DISTRO, linuxCwd: '/mnt/f/WRONG' })
  assert.equal(drift.length, 1, 'a provider answering a different Linux directory must redden')
  assert.match(drift[0], /linuxCwd/)
})

test('bash and search honor UNC, then tool config, then drive registration', () => {
  for (const [cwd, config, distro, linuxCwd] of [
    ['\\\\wsl.localhost\\Debian\\repo', 'Configured', 'Debian', '/repo'],
    ['//wsl$/Debian/repo', 'Configured', 'Debian', '/repo'],
    [DRIVE_CWD, 'Configured', 'Configured', '/mnt/f/TechEnergy/Code/Scanner'],
    [DRIVE_CWD, '   ', DRIVE_DISTRO, '/mnt/f/TechEnergy/Code/Scanner'],
    ['/repo', 'Configured', 'Configured', '/repo'],
  ]) {
    for (const resolve of [bashOf, searchOf]) {
      assert.deepEqual(resolve(cwd, config), { kind: 'world', distro, linuxCwd }, resolve.name + ' ' + cwd)
    }
  }
})

test('a drive username travels only with its own distribution, even without session env', () => isolated(() => {
  delete process.env.DSH_WSL_DISTRO
  delete process.env.DSH_WSL_USER
  const spec = buildSessionSpec(PROBE_CONFIG, DRIVE_CWD)
  assert.deepEqual(spec.argv.slice(0, 5), ['wsl.exe', '-d', DRIVE_DISTRO, '-u', 'g1user'])
  assert.equal(spec.env.DSH_WSL_DISTRO, DRIVE_DISTRO)
  assert.equal(spec.env.DSH_WSL_USER, 'g1user')
  process.env.DSH_WSL_DISTRO = DRIVE_DISTRO
  process.env.DSH_WSL_USER = 'ambient'
  const override = buildSessionSpec({ ...PROBE_CONFIG, distro: 'Configured' }, DRIVE_CWD)
  assert.equal(override.argv.includes('-u'), false)
  assert.equal(override.env.DSH_WSL_USER, undefined)
  assert.equal(resolveTarget(DRIVE_CWD, 'Configured').username, undefined)
  assert.equal(resolveTarget(DRIVE_CWD, DRIVE_DISTRO).username, 'g1user')
}))

// Check canonical keys against the stored bytes, independently of sessionEnv.
test('the drive registration the session env reads is the one the store holds', () => {
  const stored = JSON.parse(readFileSync(store, 'utf8'))
  const driveRows = SHAPES.filter(shape => typeof shape.cwd === 'string' && /^[A-Za-z]:[\\]/.test(shape.cwd))
  assert.deepEqual(Object.keys(stored).sort(), driveRows.map(shape => shape.cwd.toLowerCase()).sort())
  for (const row of driveRows) {
    assert.equal(stored[row.cwd.toLowerCase()].distro, row.sessionEnv.DSH_WSL_DISTRO)
  }
})

// In-project references become relative. Only a known distro can supply
// the UNC share used to serve references outside the mount.
test('the client half agrees with the tool half about the same session', () => {
  const driveDistros = new Map([['f:\\techenergy\\code\\scanner', DRIVE_DISTRO]])
  assert.equal(isWslWorkspace(DRIVE_CWD, new Set(['f:\\techenergy\\code\\scanner'])), true)
  assert.equal(distroOfWorkspace(DRIVE_CWD, driveDistros), DRIVE_DISTRO)
  assert.equal(distroOfWorkspace('\\\\wsl.localhost\\Ubuntu-24.04\\home\\u', driveDistros), 'Ubuntu-24.04')

  const session = { cwd: DRIVE_CWD, distro: DRIVE_DISTRO }
  const sessionOf = id => (id === 's1' ? session : undefined)
  const address = path => fileAddressFor('s1', DRIVE_CWD, path)

  assert.equal(
    rewriteReferenceAddress(address('/mnt/f/TechEnergy/Code/Scanner/pkg/a.json'), sessionOf),
    'dsh-resource://file/session/s1/F:/TechEnergy/Code/Scanner/pkg/a.json',
  )
  assert.equal(
    rewriteReferenceAddress(address('/etc/hosts'), sessionOf),
    `dsh-resource://file/session/s1///wsl.localhost/${DRIVE_DISTRO}/etc/hosts`,
  )
  assert.equal(
    rewriteReferenceAddress(address('/etc/hosts'), () => ({ cwd: DRIVE_CWD, distro: undefined })),
    address('/etc/hosts'),
  )
})

// Other importers need an explicit reason and a place to exercise them.
const WORLD_REGISTRY = [
  { file: 'src/host/wsl-search.ts', probed: 'search' },
  { file: 'src/host/wsl-bash-tool.ts', probed: 'bash' },
  { file: 'src/host/wsl-terminal-tool.ts', probed: 'terminal' },
  { file: 'src/host/wsl-terminal-backend.ts', why: 'The PTY backend needs a registered live Agent. tests/wsl-terminal-service.test.ts checks simultaneous owners, explicit directories and cross-distribution rejection.' },
  { file: 'src/host/wsl-skills.ts', probed: 'skills' },
  { file: 'src/host/wsl-worktree-context.ts', probed: 'worktree' },
  {
    file: 'src/host/wsl-preview.ts',
    why: 'Desktop supplies a resolved FsTarget rather than an agent cwd. tests/fs-execution-context.test.ts checks both native and UNC watches and cancellation.',
  },
  {
    file: 'src/host/wsl-skill-watches.ts',
    why: 'The preset supplies resolved project roots. tests/fs-execution-context.test.ts checks the Cordis registration, local roots and reload.',
  },
  { file: 'src/client/references.ts', probed: 'client' },
  { file: 'src/fs.ts', why: 'Host LocalFileSystem is covered by smoke.ts and real WSL fs probes.' },
  { file: 'src/shell.ts', why: 'shell.test.ts checks spawn, env and fallback. smoke.ts runs the executor.' },
  { file: 'src/host/wsl-relay.ts', why: 'Spawns WSL at import. relay-real.mjs covers the PTY launch.' },
  { file: 'src/host/pty-readiness.ts', why: 'Uses parseWslUnc only for the startup diagnostic.' },
  { file: 'src/host/wsl-subprocess.ts', why: 'wsl-subprocess.test.ts covers argv, env and tails. Live spawn needs WSL.' },
  { file: 'src/index.ts', why: 'host-declare, host-materialize and the G5 probe cover mount and session env.' },
  { file: 'src/client/index.ts', why: 'client-lifecycle and client-dom cover dialog registration and rendering.' },
]

function worldImporters(root = join(import.meta.dirname, '..', 'src')) {
  const primitive = /hostDirectory|linuxDirectory|parseWslUnc|windowsToMntPath|mntToWindowsPath|isWslUnc|uncToLinux|joinUnc/
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory() && /\.tsx?$/.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name).slice(root.length + 1).replaceAll('\\', '/'))
    .filter(file => {
      if (file.startsWith('shared/')) return false
      const source = readFileSync(join(root, file), 'utf8')
      return /from\s+'[^']*shared\/paths(\.ts)?'/.test(source) && primitive.test(source)
    }).sort()
}

test('every module that decides the world is registered here', () => {
  const actual = worldImporters().map(file => `src/${file}`)
  const registered = WORLD_REGISTRY.map(entry => entry.file).sort()
  assert.deepEqual(actual, registered,
    'a module imports a world primitive without a row here: add it to WORLD_REGISTRY with either a '
    + '`probed` seam (and a cell that drives it) or the reason this bucket cannot — the derived list is '
    + 'what makes the #86 class unrepeatable')
  const probed = WORLD_REGISTRY.filter(entry => entry.probed !== undefined).map(entry => entry.probed)
  for (const seam of probed) {
    assert.ok(seam === 'client' || PROVIDERS.includes(seam),
      `WORLD_REGISTRY claims a probe for '${seam}', but PROVIDERS drives only ${PROVIDERS.join(', ')}`)
  }
  assert.ok(probed.includes('client'), 'the client half must stay probed: #49 lived there')
})

test('the derivation reddens on a provider that was never registered', t => {
  const tree = mkdtempSync(join(tmpdir(), 'dsh-world-tree-'))
  t.after(() => rmSync(tree, { recursive: true, force: true }))
  writeFileSync(join(tree, 'new-provider.ts'), `import { parseWslUnc } from '../shared/paths.ts'
export const where = cwd => parseWslUnc(cwd)
`)
  writeFileSync(join(tree, 'not-a-provider.ts'), `import { join } from 'node:path'
export const where = cwd => join(cwd, 'x')
`)
  assert.deepEqual(worldImporters(tree), ['new-provider.ts'])
  for (const entry of WORLD_REGISTRY) {
    assert.ok(entry.probed !== undefined || typeof entry.why === 'string',
      `${entry.file}: a registry row must name a probe seam or the reason it cannot have one`)
  }
})

// drvfs cannot be read via a 9P share. Check all paths, even if the
// provider also made a successful read through the drive spelling.
const normalisePath = path => path.replaceAll('\\', '/').toLowerCase()
test('a drive workspace is read through the drive spelling, never the 9P share', async () => {
  const reading = await skillsOf(DRIVE_CWD)
  assert.equal(reading.kind, 'world', 'a drive workspace must be served at all')
  const reads = reading.paths
  assert.ok(reads.some(path => normalisePath(path).startsWith('f:/techenergy/code/scanner')),
    `not one read used the drive spelling: ${JSON.stringify(reads)}`)
  const shared = reads.filter(path => normalisePath(path).includes('wsl.localhost') && normalisePath(path).includes('/mnt/'))
  assert.deepEqual(shared, [],
    `a /mnt path was read through the share, which drvfs cannot serve: ${JSON.stringify(shared)}`)
})
