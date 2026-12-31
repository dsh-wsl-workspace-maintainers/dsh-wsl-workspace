import { mkdtempSync, rmSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

// An async exit listener cannot wait for rm. Remove even failed tests' files before exit.
export function scratch(t: TestContext, prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// Advance one poll per turn. The asynchronous observer must settle between ticks.
export function pollClock(t: TestContext, timer: 'setInterval' | 'setTimeout', ms: number) {
  t.mock.timers.enable({ apis: ['Date', timer] })
  return async (count = 1) => {
    for (let i = 0; i < count; i++) {
      t.mock.timers.tick(ms)
      await setImmediate()
    }
  }
}

// Restore absent keys by deletion. Assigning undefined writes the string 'undefined'.
export function overrideEnv(key: string, value?: string) {
  const previous = process.env[key]
  function set(next?: string) {
    if (next === undefined) delete process.env[key]
    else process.env[key] = next
  }
  set(value)
  return () => set(previous)
}

export function testEnv(t: TestContext, values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) t.after(overrideEnv(key, value))
}
