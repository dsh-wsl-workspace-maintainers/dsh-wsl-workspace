// Both harnesses load the shipped client. The VM owns its clock and service
// arrivals, while the rendered client owns real React roots and native events.
import { readFileSync } from 'node:fs'

export const source = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8')
export const standard = () => ({ id: 'standard', isDefault: true })
export const ok = value => ({ ok: true, value })
export const presets = roster => ok({ presets: roster })
export const healthy = (generation = 1, at = 1) =>
  ({ state: 'ok', produced: 6, sources: 6, failed: [], truncated: 0, generation, at })
export const partial = (generation, reason, at) => ({
  ...healthy(generation, at), state: 'partial', produced: 5,
  failed: [{ id: 'wsl-code', source: 'modes/code/agent-preset.yaml', reason }],
})

export function deferred(flush, wrap = value => value) {
  const { promise, resolve } = Promise.withResolvers()
  function release(value) {
    resolve(wrap(value))
    return flush()
  }
  return { promise, release }
}

export function observable(getSnapshot, flush) {
  const listeners = new Set()
  function subscribe(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  function notify() {
    for (const listener of [...listeners]) listener()
    return flush?.()
  }
  return { list: { getSnapshot, subscribe }, notify, subscribers: () => listeners.size }
}
