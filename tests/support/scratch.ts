import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

// An async exit listener cannot wait for rm. Remove even failed tests' files before exit.
export function scratch(t: TestContext, prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// Restore absent keys by deletion. Assigning undefined writes the string 'undefined'.
export function testEnv(t: TestContext, values: Record<string, string | undefined>) {
  function set(key: string, value?: string) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key]
    t.after(() => set(key, previous))
    set(key, value)
  }
}
