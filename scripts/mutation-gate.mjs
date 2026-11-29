import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { allClasses } from '../ci/risk-model.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DECLARED = new Set(allClasses().map(entry => entry.key))

export function evaluateMutationReport (report, { minimum = 0.85 } = {}) {
  const rows = Array.isArray(report?.rows) ? report.rows : []
  const total = rows.length
  const caught = rows.filter(row => row.verdict === 'caught').length
  const highRisk = rows.filter(row => row.canonical === true)
  const highRiskCaught = highRisk.filter(row => row.verdict === 'caught').length
  const unmapped = highRisk.filter(row => typeof row.risk !== 'string' || !DECLARED.has(row.risk))
  const invalid = rows.filter(row => row.verdict === 'INVALID' || row.verdict === 'ERROR').length
  const score = total === 0 ? 0 : caught / total
  const byRisk = {}
  for (const row of highRisk) {
    const key = typeof row.risk === 'string' ? row.risk : '(unmapped)'
    byRisk[key] ??= { total: 0, caught: 0 }
    byRisk[key].total += 1
    if (row.verdict === 'caught') byRisk[key].caught += 1
  }
  return {
    // A report with no canonical row is the shape that passed while measuring nothing: every
    // historical defect could be dropped from the table and the gate would still read green.
    ok: invalid === 0 && total > 0 && highRisk.length > 0
      && highRiskCaught === highRisk.length && unmapped.length === 0 && score >= minimum,
    total,
    caught,
    score,
    minimum,
    highRiskTotal: highRisk.length,
    highRiskCaught,
    unmappedHighRisk: unmapped.length,
    byRisk,
    invalid,
  }
}

function main () {
  const result = spawnSync(process.execPath, ['tests/replay/run.mjs', '--json'], {
    cwd: repoRoot,
    stdio: 'inherit',
    windowsHide: true,
    timeout: 30 * 60 * 1000,
    env: { ...process.env },
  })
  if (result.error !== undefined || result.status !== 0) {
    console.error(`mutation-gate: replay failed: ${result.error?.message ?? `exit ${result.status}`}`)
    process.exit(1)
  }
  const report = JSON.parse(readFileSync(join(repoRoot, 'tests', 'replay', 'last-run.json'), 'utf8'))
  const verdict = evaluateMutationReport(report)
  console.log(JSON.stringify(verdict, null, 2))
  process.exitCode = verdict.ok ? 0 : 1
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
