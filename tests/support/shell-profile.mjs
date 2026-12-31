// The two #51 manual probes deliberately exercise package-name resolution.
// Install below ci/deps so the loader sees the pinned tree. The local spawner
// provides subprocess itself. Mounting the abstract package too would collide.
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import { repoRoot } from './host-closure.mjs'
import { overlay, profileDir, snapshot } from './profile-fixture.mjs'

export const DISTRO = process.env.DSH_WSL_DISTRO ?? 'Ubuntu'

function shellProfile(profile, prefix, extra = []) {
  const home = mkdtempSync(join(repoRoot, 'ci', 'deps', prefix))
  process.once('exit', () => {
    try { rmSync(home, { recursive: true, force: true }) } catch { /* retain the reported verdict */ }
  })
  profileDir(home, profile)
  const packages = [['subprocess-local', '@deepseek-ai/dsh-subprocess-local'], ...extra]
  const patch = overlay(home, packages.flatMap(([id, name]) => [
    '    - id: ' + id, '      name: "' + name + '"',
  ]))
  const environment = snapshot(home, createLaunchEnvironmentSnapshot)
  return runProfile({ environment, profile, patchFiles: [patch], args: [] })
}

// Keep a boot failure distinct from a measured red, and always shut the
// profile down before reporting so a stuck service cannot fake completion.
export async function probeShell(profile, prefix, packages, measure) {
  try {
    const { ctx, shutdown } = await shellProfile(profile, prefix, packages)
    const rows = []
    let summary
    try { summary = await measure(ctx, rows) }
    finally { if (typeof shutdown === 'function') await shutdown() }
    if (!summary.verdict) {
      console.log(JSON.stringify({ verdict: 'NOT-MEASURED', reason: summary.reason }))
      process.exit(2)
    }
    const { verdict, ...counts } = summary
    console.log(JSON.stringify({ verdict, distro: DISTRO, ...counts, rows }, null, 2))
    process.exit(rows.every(row => row.ok === true) ? 0 : 1)
  } catch (error) {
    console.log(JSON.stringify({ verdict: 'NOT-MEASURED', message: String(error?.stack ?? error).slice(0, 900) }))
    process.exit(2)
  }
}
