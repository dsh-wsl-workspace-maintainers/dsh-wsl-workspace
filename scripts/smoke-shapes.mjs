// #86, #78: register, derive the session, list, close. The separate world
// table checks provider agreement and test:session owns the live PTY.
//   node scripts/smoke-shapes.mjs                    (offline, no spawn)
//   DSH_SMOKE_REAL=1 node scripts/smoke-shapes.mjs   (one ls per served shape)
// #36: a missing fixture may give a spoken refusal, never silent failure.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tempHome, write } from '../tests/support/plugin-host.mjs'
import { PROVIDERS, WORKSPACE_SHAPES, workspaceStoreEntries } from '../tests/replay/shapes.mjs'

// Register the same drive folders as the agreement table before loading the host.
const { home, cleanup } = tempHome('dsh-shapes-')
write(join(home, 'wsl-workspaces.json'), JSON.stringify(workspaceStoreEntries()))
const { resolveTarget } = await import('../src/host/wsl-search.ts')
const { buildSessionSpec, PROBE_CONFIG } = await import('../src/host/wsl-bash-tool.ts')
const { listDistros, wslExecutableCandidates } = await import('../src/shared/wsl.ts')

const real = process.env.DSH_SMOKE_REAL === '1'
const started = Date.now()
const failures = []
const notes = []

function listing(distro, linuxCwd) {
  for (const candidate of wslExecutableCandidates('wsl.exe')) {
    try {
      execFileSync(candidate, ['-d', distro, '--', 'ls', '-1', linuxCwd], { encoding: 'utf8', timeout: 8_000 })
      return { kind: 'listed' }
    } catch (error) {
      const text = `${error?.stdout ?? ''} ${error?.stderr ?? ''} ${error?.message ?? ''}`.trim()
      if (text) return { kind: 'sentence', why: text.split('\n')[0].slice(0, 90) }
    }
  }
  return { kind: 'silent', why: '' }
}

// A machine that refuses every listing must fail the positive control.
if (real) {
  const [first] = await listDistros()
  const control = first === undefined
    ? { kind: 'unverifiable', why: 'no distribution is reachable from this machine' }
    : listing(first, '/')
  if (control.kind !== 'listed') {
    const reason = control.why === undefined ? '' : ': ' + control.why
    failures.push(`the control listing (${first}:/) did not succeed — it answered ${control.kind}${reason}`)
  }
  notes.push(`control ${first ?? '-'}/: ${control.kind}`)
}

function probe({ cwd, configured, real: why, sessionEnv }) {
  Object.assign(process.env, sessionEnv)
  const spec = buildSessionSpec({ ...PROBE_CONFIG, distro: configured ?? '' }, cwd)
  const target = resolveTarget(cwd, configured)
  if (!target || !spec) return { kind: 'refused' }
  const at = spec.argv.indexOf('-d')
  const distro = (at < 0 ? undefined : spec.argv[at + 1]) ?? target.distro
  const answer = real ? listing(distro, target.linuxCwd) : { kind: why === undefined ? 'offline' : 'skip', why }
  return { ...answer, location: `${distro} ${target.linuxCwd}`.slice(0, 56) }
}

for (const shape of WORKSPACE_SHAPES) {
  const { kind, location = 'refused', why } = probe(shape)
  const refused = kind === 'refused'
  const action = real && !refused ? 'ls exited, no handle left' : 'nothing spawned'
  let verdict = kind === 'skip' ? 'SKIP' : 'ok  '
  if (refused && shape.expect[PROVIDERS[0]] === 'world') {
    failures.push(`${shape.id}: the table says this shape serves a world, the chain refused it`)
    verdict = 'FAIL'
  } else if (kind === 'silent') {
    failures.push(`${shape.id}: the listing failed without a sentence`)
    verdict = 'FAIL'
  }
  if (kind === 'skip') notes.push(`${shape.id}: real-machine-only (${why})`)
  console.log(`${verdict} ${shape.id.padEnd(22)} ${location.padEnd(57)} list=${kind.padEnd(8)} ${action}`)
}

cleanup()
const seconds = ((Date.now() - started) / 1000).toFixed(1)
console.log(`\nsmoke-shapes: ${WORKSPACE_SHAPES.length} shapes, ${seconds}s, ${real ? 'decision chain + real listing' : 'decision chain (offline)'}`)
for (const note of notes) console.log(`  ${note}`)
if (!real) console.log('  real listing NOT RUN: the shapes marked real-machine-only were not exercised. `DSH_SMOKE_REAL=1` runs them.')
for (const failure of failures) console.error(`smoke-shapes: ${failure}`)
if (failures.length) process.exitCode = 1
