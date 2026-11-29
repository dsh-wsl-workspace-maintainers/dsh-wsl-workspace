import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function evaluateMutationReport (report, { minimum = 0.85 } = {}) {
  const rows = Array.isArray(report?.rows) ? report.rows : []
  const total = rows.length
  const caught = rows.filter(row => row.verdict === 'caught').length
  const highRisk = rows.filter(row => row.canonical === true)
  const highRiskCaught = highRisk.filter(row => row.verdict === 'caught').length
  const invalid = rows.filter(row => row.verdict === 'INVALID' || row.verdict === 'ERROR').length
  const score = total === 0 ? 0 : caught / total
  return {
    ok: invalid === 0 && total > 0 && highRiskCaught === highRisk.length && score >= minimum,
    total,
    caught,
    score,
    minimum,
    highRiskTotal: highRisk.length,
    highRiskCaught,
    invalid,
  }
}

function main () {
  const result = spawnSync(process.execPath, ['tests/replay/run.mjs', '--json'], {
    cwd: repoRoot,
    stdio: 'inherit',
    windowsHide: true,
    timeout: 30 * 60 * 1000,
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
