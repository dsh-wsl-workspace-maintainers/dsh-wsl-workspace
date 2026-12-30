// A fresh host per boot. Only the services supplied by the test exist.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const sessionTier = !process.argv.includes('--pty')
export const already = { id: 'wsl-already', name: 'WSL already', order: 9 }
export const findRow = (rows, id) => rows.find(row => row.id === id)
export const variantPath = (home, id, ...parts) => join(home, '.agent-presets', id, ...parts)
export function write(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
}

// The plugin can read DSH_HOME and the tier at module load. Keep the profile arms'
// independent imports and the forced-win32 probe's load order under their own control.
export function loadPlugin(session = sessionTier) {
  if (session) delete process.env.DSH_WSL_PTY_SHELL
  else process.env.DSH_WSL_PTY_SHELL = '1'
  return createRequire(import.meta.url)('../../lib/index.js')
}

// Profile boots set DSH_HOME per arm. They only need the directory and the exit cleanup.
export function tempHome(prefix, { activate = true } = {}) {
  const previous = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), prefix))
  if (activate) process.env.DSH_HOME = home
  const cleanup = () => {
    if (activate) {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    }
    rmSync(home, { recursive: true, force: true })
    process.off('exit', cleanup)
  }
  process.once('exit', cleanup)
  return { home, cleanup }
}

// The host owns effect cleanup. Keep ordering (and any async disposal) with the caller.
export function captureEffects(register) {
  return start => {
    const dispose = start()
    if (typeof dispose === 'function') register(dispose)
    return () => {}
  }
}

export function boot(apply, services = {}, route = '/wsl-workspace/api') {
  const registrations = [], disposers = []
  const webServer = { register(entry) { registrations.push(entry); return () => {} } }
  const effect = captureEffects(dispose => disposers.push(dispose))
  const context = { get: key => key === 'webServer' ? webServer : services[key], effect }
  apply(context, { route })
  return { registrations, disposers }
}

// From v0.1.7-rc.1 on, the roster has documents and registrations but no directory.
export function declarations(sources, extra = [], failFor) {
  const registered = [], disposed = []
  const agentPresets = {
    list: async () => [
      ...Object.entries(sources).map(([id, { name, order }]) => ({ id, name, order })), ...extra,
    ],
    async readDocument(id) {
      if (id === failFor) throw new Error(`the roster cannot read "${id}"`)
      return { agentPreset: id, content: sources[id].text, name: sources[id].name }
    },
    async register(definition) {
      registered.push(definition)
      return async () => { disposed.push(definition.id) }
    },
  }
  return { registered, disposed, agentPresets }
}

// Each boot probes the platform before publishing. Let the caller assert the final
// state on timeout so that a slow boot reports the actual missing declaration.
export async function waitFor(ready, interval = 50, budget = 15_000) {
  const deadline = Date.now() + budget
  while (!await ready()) {
    if (Date.now() >= deadline) return false
    await delay(interval)
  }
  return true
}
