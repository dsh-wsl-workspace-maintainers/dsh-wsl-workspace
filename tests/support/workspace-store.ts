import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

/** Exercise the real store without reading a developer's registrations, even on failure. */
export function workspaceStore(t: TestContext, entries?: Record<string, { distro?: string; username?: string }>): string {
  const previous = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), 'dsh-store-'))
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  process.env.DSH_HOME = home
  const file = join(home, 'wsl-workspaces.json')
  if (entries) writeFileSync(file, JSON.stringify(entries))
  return file
}
