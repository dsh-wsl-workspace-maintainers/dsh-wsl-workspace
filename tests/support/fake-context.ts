// These entry points use only ctx.get and selected lifecycle hooks. Keep
// the cast here so each test can explicitly omit unavailable services.
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'

export function fakeContext(services: Record<string, unknown>, hooks: object = {}): Context {
  return { ...hooks, get: (name: string) => services[name] } as unknown as Context
}

// A fresh registration per mount. Single-tool probes keep the last registration,
// including its actual name, while multi-tool probes inspect the entire roster.
export function singleTool<T>(mount: (tools: { register(tool: T): void }) => void) {
  let tool!: T
  mount({ register(value) { tool = value } })
  return tool
}

export function toolRegistry<T extends { name: string }>() {
  const registered = new Map<string, T>()
  const tools = { register: (tool: T) => registered.set(tool.name, tool) }
  function get(name: string, reason = name + ' was not registered') {
    const tool = registered.get(name)
    assert.ok(tool !== undefined, reason)
    return tool
  }
  return { registered, tools, get }
}
