import { writeFileSync } from 'node:fs'
import { scratch, testEnv } from './scratch.ts'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

/** Exercise the real store without reading a developer's registrations, even on failure. */
export function workspaceStore(t: TestContext, entries?: Record<string, { distro?: string; username?: string }>): string {
  const home = scratch(t, 'dsh-store-')
  testEnv(t, { DSH_HOME: home })
  const file = join(home, 'wsl-workspaces.json')
  if (entries) writeFileSync(file, JSON.stringify(entries))
  return file
}
