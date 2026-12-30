import { fakeContext, toolRegistry } from './fake-context.ts'

// Both planes start with the same explicit limits. Tests for absent
// configuration pass undefined directly to their own apply function.
export const searchConfig = {
  grepMaxMatches: 250, grepMaxLineBytes: 2000, globMaxResults: 100, sampleOverCapGlobResults: false,
  searchMetaMaxBytes: 65536, rawOutputMaxBytes: 20_000_000, timeoutMs: 30_000, wslPath: 'wsl.exe',
}

export function searchRegistry<T extends { name: string }>(spillStore?: unknown, hooks?: object) {
  const { registered, tools, get } = toolRegistry<T>()
  const ctx = fakeContext({ tools, spillStore }, hooks)
  return { ctx, registered, get }
}
