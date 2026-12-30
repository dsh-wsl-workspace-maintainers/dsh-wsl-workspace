// Load shared/wsl in a fresh Node process after the Desktop-style execFile
// wrapper is armed. The registry scenario calls both readers in that same child.
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { defaultDistro, defaultDistroSync, listDistros } from '../../src/shared/wsl.ts'

type Mode = 'registry' | 'registry-async' | 'listing'
type Report = Record<string, unknown>
export function discover(mode: Mode, calls: unknown[]): Report {
  const { childProbe } = createRequire(import.meta.url)('./child-probe.mjs') as {
    childProbe(entry: string, work: string, label: string, script: unknown, mode: Mode, timeout: number): Report
  }
  const work = mkdtempSync(join(tmpdir(), 'dsh-wsl-discovery-'))
  try {
    const script = mode === 'listing' ? { calls } : { calls, default: 'error' }
    return childProbe('./discovery.ts', work, mode, script, mode, 60_000)
  } finally { rmSync(work, { recursive: true, force: true }) }
}

if (import.meta.main) {
  const mode = JSON.parse(process.argv[2]!)
  const report: Report = {}
  if (mode === 'registry-async') {
    // The transport control supplies only the two queries for one reader.
    report.distro = await defaultDistro() ?? null
  } else if (mode === 'registry') {
    report.async = await defaultDistro() ?? null
    report.sync = defaultDistroSync() ?? null
  } else {
    // #35 A plain windowsHide wrapper loses util.promisify.custom. Verify that premise.
    report.promisifyMetadata = typeof Reflect.get(execFile, promisify.custom)
    report.distros = null
    report.error = null
    try { report.distros = await listDistros() }
    catch (error) { report.error = String(error instanceof Error && error.message ? error.message : error) }
  }
  console.log('PROBE:' + JSON.stringify(report))
}
