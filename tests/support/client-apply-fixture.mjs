import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8')
const flush = () => new Promise(resolve => setImmediate(resolve))

/**
 * Apply the shipped client entry over a headless runtime. Only the services the
 * preset flow reads are supplied; no React root or DOM mounting is involved.
 */
function mountClient(t, { channel = 'remote', presets = [], listError, outcome = 'absent' } = {}) {
  let plugin
  let timer
  const effects = []
  let dialog
  const selects = []
  const notes = []
  const summary = {
    blank: true,
    cwd: '\\\\wsl.localhost\\Ubuntu\\home\\alice\\project',
    retainedBy: { mainView: 1 },
    agentPreset: 'standard',
  }
  const state = { ids: ['session-1'], byId: { 'session-1': summary } }
  const services = {
    sessions: {
      list: {
        getSnapshot: () => state,
        subscribe: () => () => {},
      },
    },
    workspaces: { create: async () => ({ workspaceId: 'workspace-1' }) },
    slots: {
      inject: (_name, fn) => fn(),
      register: config => {
        if (config.name === 'sidebar.footer.action') dialog = config.inject()
        return () => {}
      },
    },
  }
  if (channel === 'legacy') {
    services.sessions.noteAgentPreset = (sessionId, presetId) => notes.push({ sessionId, presetId })
    services.connection = {
      api: {
        agentPresets: {
          list: async () => ({
            result: listError === undefined
              ? { ok: true, value: { presets } }
              : { ok: false, error: { message: listError } },
          }),
          select: async input => {
            selects.push({ channel, ...input })
            return { result: { ok: true } }
          },
        },
      },
    }
  } else if (channel === 'remote') {
    services['remote.agentPresets'] = {
      list: async () => listError === undefined
        ? { ok: true, value: { presets } }
        : { ok: false, error: { message: listError } },
      select: async (sessionId, presetId) => {
        selects.push({ channel, sessionId, presetId })
        return { ok: true }
      },
    }
  }
  const ctx = {
    get: key => services[key],
    effect: fn => {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
    },
    inject: () => {},
    locale: { register: () => () => {}, bind: () => key => key },
    slots: services.slots,
  }
  vm.runInNewContext(source, {
    window: {
      __ModuleLoader__: { load: mod => { plugin = mod.factory(() => ({})) } },
      setInterval: fn => { timer = fn; return 1 },
      clearInterval: () => { timer = undefined },
    },
    AbortSignal,
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => outcome === 'absent'
        ? { ok: false, error: 'unknown method "variantStatus"' }
        : { ok: true, value: outcome },
    }),
  })
  plugin.apply(ctx)
  t.after(() => effects.reverse().forEach(dispose => dispose()))
  return {
    dialog,
    selects,
    notes,
    get timer() { return timer },
  }
}

export { flush, mountClient }
