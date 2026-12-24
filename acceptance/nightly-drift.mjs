/**
 * Contract & capability drift gate. Machine fingerprints (kernel build, WSL binary
 * version, extra distros such as docker-desktop) are REPORTED, never equality-locked;
 * contracts (pinned host, declared dsh window, required tools, WSL1/2 generation) fail red.
 * Usage: node acceptance/nightly-drift.mjs [--record]
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { emit } from './lib/oracle.mjs'
import { ROOT } from './lib/probe.mjs'

const BASELINE = join(ROOT, 'acceptance', 'contract-baseline.json')
const record = process.argv.includes('--record')
const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

function runWsl(args, utf16) {
  const r = spawnSync('wsl.exe', args, { windowsHide: true, encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 })
  const buf = r.stdout ?? Buffer.alloc(0)
  return { code: r.status, text: (utf16 ? buf.toString('utf16le') : buf.toString('utf8')).replace(/\0/g, '').trim() }
}

const pinned = JSON.parse(readFileSync(join(ROOT, 'ci', 'pinned-deps.json'), 'utf8')).deps
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const installedPath = join(ROOT, 'ci', 'deps', 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
const installed = existsSync(installedPath) ? JSON.parse(readFileSync(installedPath, 'utf8')).version : 'absent'
const listRaw = runWsl(['-l', '-q'], true).text
const distros = listRaw.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
const verbose = runWsl(['-l', '-v'], true).text
const distroLine = verbose.split(/\r?\n/).find(line => line.includes(DISTRO)) ?? ''
const wslMode = Number(/([12])\s*$/.exec(distroLine)?.[1] ?? 0)
const linux = runWsl(['-d', DISTRO, '-e', 'bash', '-c', 'uname -r'], false).text

const contract = {
  pinnedHostVersion: pinned['@deepseek-ai/dsh'],
  declaredDshReleases: Object.keys(pkg.dsh?.compatibility?.dshReleases ?? {}),
  requiredWslTools: ['bash', 'grep', 'find', 'sha256sum', 'setsid', 'od'],
}
const facts = {
  distro: DISTRO,
  wslMode,
  wslVersion: /(\d+\.\d+\.\d+\.\d+)/.exec(runWsl(['--version'], true).text)?.[1] ?? 'unknown',
  kernel: linux,
  machineDistros: distros,
  installedHostVersion: installed,
}

if (record) {
  writeFileSync(BASELINE, `${JSON.stringify({ note: 'Contracts/capabilities only. Kernel, WSL binary version, distro list and plugin version are report facts, not cross-machine baselines.', ...contract }, null, 2)}\n`)
  emit('NIGHTLY-DRIFT', { ok: true, reading: { recorded: true, ...contract, facts } })
  process.exit(0)
}

if (!existsSync(BASELINE)) {
  emit('NIGHTLY-DRIFT', { ok: false, error: 'no contract-baseline.json; run --record once after a reviewed contract change' })
  process.exit(1)
}
const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'))
const problems = []
for (const key of Object.keys(contract)) {
  if (JSON.stringify(contract[key]) !== JSON.stringify(baseline[key])) problems.push(`${key} changed vs reviewed contract baseline`)
}
if (installed !== pinned['@deepseek-ai/dsh']) problems.push(`installed host ${installed} != pinned ${pinned['@deepseek-ai/dsh']}`)
if (!distros.includes(DISTRO)) problems.push(`required distro ${DISTRO} absent from wsl -l -q`)
const expectedMode = Number(process.env.DSH_EXPECT_WSL_VERSION ?? 0)
if (expectedMode && wslMode !== expectedMode) problems.push(`${DISTRO} runs WSL${wslMode || 'unknown'}, expected WSL${expectedMode}`)

const toolCheck = runWsl(['-d', DISTRO, '-e', 'bash', '-c',
  `${contract.requiredWslTools.map(t => `command -v ${t} >/dev/null || echo MISSING_${t}`).join('; ')}; echo TOOL_CHECK_DONE`], false)
const missingTools = [...toolCheck.text.matchAll(/MISSING_([A-Za-z0-9_-]+)/g)].map(m => m[1])
if (missingTools.length > 0 || toolCheck.code !== 0) problems.push(`missing WSL tools: ${missingTools.join(', ') || 'tool probe failed'}`)

const contractRun = spawnSync(process.execPath, ['scripts/check-host-contract.mjs', '--check'], {
  cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 120_000,
})
if (contractRun.status !== 0) problems.push(`host interface contract gate red (exit ${contractRun.status})`)

const ok = problems.length === 0
emit('NIGHTLY-DRIFT', {
  ok,
  reading: { contract: contract.pinnedHostVersion, declaredWindow: contract.declaredDshReleases.length, ...facts, problems },
  error: ok ? undefined : problems.join('; '),
})
process.exit(ok ? 0 : 1)
