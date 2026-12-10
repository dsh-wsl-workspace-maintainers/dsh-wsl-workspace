/**
 * Post-deployment check for #144: after the host restarts on the rebuilt `lib/`, the variant
 * materializer must name the packaged host and keep the copied delegation row.
 *
 * This is deliberately NOT part of `run-all`: before the restart it is red (the running host still
 * has the old `lib/` in memory), and a suite cannot carry a known-red cell. It is the proof that the
 * deployment actually changed the running bytes.
 *
 * Usage: node probes/verify-144.mjs [--port=3586]
 * Exit 0 = deployed behaviour observed; 1 = still the pre-fix shape; 2 = no host.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PORT = process.argv.find(value => value.startsWith('--port='))?.split('=')[1] ?? '3586'
const BASE = `http://127.0.0.1:${PORT}`
const HERE = import.meta.dirname
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

const worktreeVersion = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8')).version

async function json(path) {
  const response = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(20_000) })
  const text = await response.text()
  try {
    return { status: response.status, body: JSON.parse(text) }
  } catch {
    return { status: response.status, body: text.slice(0, 200) }
  }
}

let probe
try {
  probe = await json('/dsh-backroom/probe')
} catch (error) {
  say('host', { skipped: true, reason: `no host at ${BASE}: ${String(error.message).slice(0, 60)}` })
  process.exit(2)
}
const appliedAt = probe.body?.plugin?.appliedAt ?? null

const describe = await fetch(`${BASE}/wsl-workspace/api`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ method: 'describe', params: {} }),
  signal: AbortSignal.timeout(20_000),
}).then(response => response.json())
const deployedVersion = describe?.value?.version ?? null

const declarations = await json('/dsh-backroom/declarations')
const rows = Array.isArray(declarations.body?.declarations) ? declarations.body.declarations : []
const byId = new Map(rows.map(row => [row.id, row]))
const wslIds = ['wsl-standard', 'wsl-ptc', 'wsl-minimal', 'wsl-cordis']
const delegationRows = Object.fromEntries(wslIds.map(id => {
  const row = byId.get(id)
  return [id, Array.isArray(row?.rows)
    ? row.rows.filter(entry => String(entry.moduleName ?? '').includes('dsh-tool-subagent')).length
    : -1]
}))

const logs = await json('/dsh-backroom/logs?limit=4000&contains=delegation')
const lines = (Array.isArray(logs.body?.lines) ? logs.body.lines : []).map(line => String(line.text ?? line))
const verdictLine = lines.at(-1) ?? ''

const namedHost = /host 0\.2\.2-(?:alpha|rc)\.\d+|host 0\.2\.2\b/.test(verdictLine) && !/unidentified host/.test(verdictLine)
const kept = /keep their copied delegation row/.test(verdictLine)
// The expected count is the source preset's own: `minimal` carries no delegation rows, the other
// three carry the subagent / fork / control trio. "3 everywhere" would be wrong for wsl-minimal.
const countDelegation = id => {
  const row = byId.get(id)
  return Array.isArray(row?.rows)
    ? row.rows.filter(entry => String(entry.moduleName ?? '').includes('dsh-tool-subagent')).length
    : -1
}
const expectedDelegation = Object.fromEntries(wslIds.map(id => [id, countDelegation(id.slice('wsl-'.length))]))
const delegationMatchesSource = Object.fromEntries(wslIds.map(id => [id, delegationRows[id] === expectedDelegation[id]]))
const allMatch = Object.values(delegationMatchesSource).every(Boolean)

const proof = {
  at: new Date().toISOString(),
  port: PORT,
  appliedAt,
  worktreeVersion,
  deployedVersion,
  describeMatchesWorktree: deployedVersion === worktreeVersion,
  verdictLine,
  namedHost,
  kept,
  delegationRows,
  expectedDelegation,
  delegationMatchesSource,
  allMatch,
  ok: deployedVersion === worktreeVersion && namedHost && kept && allMatch,
}
writeFileSync(join(HERE, '.l3-144-proof.json'), `${JSON.stringify(proof, null, 2)}\n`, 'utf8')
say('deployment-144', proof)
process.exit(proof.ok ? 0 : 1)