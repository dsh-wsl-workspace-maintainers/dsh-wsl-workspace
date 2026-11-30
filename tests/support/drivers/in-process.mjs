import { isAbsolute } from 'node:path'
import {
  DriverContractError,
  TestDriver,
  withDriverLimits,
} from '../driver-contract.mjs'
import { createTelemetry } from '../telemetry.mjs'
import {
  bootProfile,
  createAgentRecord,
  createProfileHome,
  createSessionRecord,
  loadHostModules,
  productionProfileRows,
  restoreProfileHome,
  shutdownProfile,
} from '../profile-factory.mjs'

export const SERVICE_METHODS = Object.freeze([
  'workingDirectory.ensure',
  'workingDirectory.get',
  'workingDirectory.set',
  'workspaceChanges.summary',
  'workspaceChanges.diff',
  'worktrees.create',
  'worktrees.restore',
  'worktrees.cleanupOf',
  'forgePanel.branches',
])

const MUTATING_TOOLS = new Set(['bash', 'pwsh', 'write', 'edit', 'delete', 'apply_patch', 'terminal', 'terminal_write'])
let nextSession = 0

function errorInfo (error) {
  return {
    name: error?.name ?? 'Error',
    code: error?.code ?? null,
    message: String(error?.message ?? error),
  }
}

function parseArguments (call) {
  try {
    return call.arguments === '' ? {} : JSON.parse(call.arguments)
  } catch {
    return {}
  }
}

function callSideEffects (calls) {
  return calls.filter(call => MUTATING_TOOLS.has(call.name)).map(call => {
    const args = parseArguments(call)
    const effect = { name: call.name }
    if (typeof args.file_path === 'string') effect.path = args.file_path
    if (typeof args.path === 'string') effect.path = args.path
    if (typeof args.command === 'string') effect.command = args.command
    return effect
  })
}

function firstExitCode (result) {
  const value = result?.results?.[0]?.result?.value
  return Number.isInteger(value?.exitCode) ? value.exitCode : null
}

function assertCalls (calls) {
  if (!Array.isArray(calls)) throw new DriverContractError('CALLS_INVALID', 'calls must be an array')
  for (const call of calls) {
    if (call === null || typeof call !== 'object' || typeof call.id !== 'string' || call.id === ''
      || typeof call.name !== 'string' || call.name === '' || typeof call.arguments !== 'string') {
      throw new DriverContractError('CALLS_INVALID', 'each call needs string id, name, and arguments')
    }
  }
}

function assertServiceMethod (service, method) {
  if (typeof service !== 'string' || typeof method !== 'string' || !SERVICE_METHODS.includes(`${service}.${method}`)) {
    throw new DriverContractError('SERVICE_METHOD_DENIED', `service method is not allowlisted: ${String(service)}.${String(method)}`)
  }
}

/** Fixed adapters: no dynamic property lookup or arbitrary reflection. */
function invokeService (implementation, key, state, args, signal) {
  switch (key) {
    case 'workingDirectory.ensure':
      return implementation.ensure(state.agent, signal)
    case 'workingDirectory.get':
      return implementation.get(state.session)
    case 'workingDirectory.set':
      return implementation.set(state.agent, args[0], signal)
    case 'workspaceChanges.summary':
      return implementation.summary(state.id, args[0] ?? 0)
    case 'workspaceChanges.diff':
      return implementation.diff(state.id, args[0], args[1], signal)
    case 'worktrees.create':
      return implementation.create(state.agent, args[0] ?? {}, signal)
    case 'worktrees.restore':
      return implementation.restore(state.agent, args[0], signal)
    case 'worktrees.cleanupOf':
      return implementation.cleanupOf(state.session, args[0])
    case 'forgePanel.branches':
      return implementation.branches(state.session, signal)
    default:
      throw new DriverContractError('SERVICE_METHOD_DENIED', 'service method is not allowlisted')
  }
}

function serviceValue (state, name) {
  const service = state.ctx.get(name, false)
  if (service === undefined) throw new DriverContractError('SERVICE_MISSING', `service is not mounted: ${name}`)
  return service
}

/**
 * One real host profile per driver process. DSH_HOME is process-global, so a second concurrent session is
 * rejected rather than allowing one arm to boot against another arm's home.
 */
export class InProcessDriver extends TestDriver {
  #active
  #telemetry
  #options

  constructor (options = {}) {
    super()
    this.#options = options
    this.#telemetry = options.telemetry ?? createTelemetry({ arm: options.arm ?? 'in-process' })
  }

  get telemetry () {
    return this.#telemetry
  }

  /** What this transport actually delivers: it boots the profile it was handed, rows included. */
  get carried () {
    return { presetSource: 'local-declared', worldRows: true, profileRows: true }
  }

  async createSession ({ cwd, preset = 'driver' } = {}) {
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) {
      throw new DriverContractError('CWD_INVALID', 'cwd must be an absolute path')
    }
    if (typeof preset !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(preset)) {
      throw new DriverContractError('PRESET_INVALID', 'preset must be a profile name')
    }
    if (this.#active !== undefined) {
      throw new DriverContractError('SESSION_ACTIVE', 'InProcessDriver supports one active session per process')
    }

    const modules = this.#options.modules ?? await loadHostModules()
    const id = `session-${process.pid}-${++nextSession}`
    let profile
    let handle
    let previousHome
    try {
      const rows = this.#options.profileRows && this.#options.worldRows
        ? { profileRows: this.#options.profileRows, worldRows: this.#options.worldRows }
        : productionProfileRows(modules, cwd, {
          mode: this.#options.mode ?? 'session',
          sandboxMode: this.#options.sandboxMode ?? 'danger-full-access',
        })
      profile = createProfileHome({
        preset,
        rows: rows.profileRows,
        worldRows: rows.worldRows,
        homeRoot: this.#options.homeRoot,
      })
      const booted = await bootProfile({ modules, home: profile.home, preset, overlay: profile.overlay, timeoutMs: this.#options.createTimeoutMs })
      handle = booted.handle
      previousHome = booted.previousHome
      const session = createSessionRecord(modules, { id, cwd })
      const agent = createAgentRecord(session, id)
      this.#active = { id, cwd, preset, home: profile.home, cleanup: profile.cleanup, previousHome, handle, ctx: handle.ctx, session, agent }
      this.#record({
        type: 'session/create', sessionId: id, cwd, provider: 'runProfile', realm: 'root', preset,
      })
      return Object.freeze({ sessionId: id, cwd, preset })
    } catch (error) {
      if (handle?.shutdown !== undefined) {
        try { await shutdownProfile(handle) } catch { /* preserve the boot failure */ }
      }
      restoreProfileHome(previousHome, profile?.home)
      profile?.cleanup()
      this.#record({ type: 'session/create-error', sessionId: id, cwd, error: errorInfo(error) })
      throw error
    }
  }

  async dispatchTool ({ sessionId, calls, signal } = {}) {
    const state = this.#requireSession(sessionId)
    assertCalls(calls)
    const tools = state.ctx.get('tools', false)
    if (tools === undefined || typeof tools.execute !== 'function') {
      throw new DriverContractError('TOOLS_MISSING', 'booted profile has no tools service')
    }
    try {
      const result = await withDriverLimits(operationSignal => tools.execute({
        calls,
        signal: operationSignal,
        agent: state.agent,
      }), {
        signal,
        timeoutMs: this.#options.timeoutMs,
        maxOutputBytes: this.#options.maxOutputBytes,
        label: 'dispatchTool',
      })
      this.#record({
        type: 'tool/dispatch',
        sessionId: state.id,
        cwd: state.cwd,
        provider: 'tools',
        realm: 'root',
        calls: calls.map(call => ({ id: call.id, name: call.name })),
        exitCode: firstExitCode(result),
        sideEffects: callSideEffects(calls),
        modelRequests: [],
      })
      return result
    } catch (error) {
      this.#record({
        type: 'tool/dispatch-error', sessionId: state.id, cwd: state.cwd, provider: 'tools', realm: 'root',
        calls: calls.map(call => ({ id: call.id, name: call.name })), error: errorInfo(error),
      })
      throw error
    }
  }

  async callService ({ sessionId, service, method, args = [], signal } = {}) {
    assertServiceMethod(service, method)
    const state = this.#requireSession(sessionId)
    if (!Array.isArray(args)) throw new DriverContractError('ARGS_INVALID', 'args must be an array')
    try {
      const result = await withDriverLimits(operationSignal => invokeService(
        serviceValue(state, service), `${service}.${method}`, state, args, operationSignal,
      ), {
        signal,
        timeoutMs: this.#options.timeoutMs,
        maxOutputBytes: this.#options.maxOutputBytes,
        label: `${service}.${method}`,
      })
      const sideEffects = ['workingDirectory.set', 'worktrees.create', 'worktrees.restore', 'worktrees.cleanupOf'].includes(`${service}.${method}`)
        ? [{ service, method, args }]
        : []
      this.#record({
        type: 'service/call',
        sessionId: state.id,
        cwd: state.cwd,
        provider: state.ctx.get(service, false)?.constructor?.name ?? service,
        realm: 'root',
        service,
        method,
        exitCode: null,
        sideEffects,
        modelRequests: [],
      })
      return result
    } catch (error) {
      this.#record({
        type: 'service/call-error', sessionId: state.id, cwd: state.cwd, service, method, error: errorInfo(error),
      })
      throw error
    }
  }

  async closeSession ({ sessionId } = {}) {
    const state = this.#requireSession(sessionId)
    this.#active = undefined
    try {
      await withDriverLimits(() => shutdownProfile(state.handle), {
        timeoutMs: this.#options.closeTimeoutMs ?? 20_000,
        maxOutputBytes: null,
        label: 'profile shutdown',
      })
      this.#record({ type: 'session/close', sessionId: state.id, cwd: state.cwd, provider: 'runProfile', realm: 'root' })
    } catch (error) {
      this.#record({ type: 'session/close-error', sessionId: state.id, cwd: state.cwd, error: errorInfo(error) })
      throw error
    } finally {
      restoreProfileHome(state.previousHome, state.home)
      state.cleanup()
    }
  }

  #requireSession (sessionId) {
    if (this.#active === undefined || this.#active.id !== sessionId) {
      throw new DriverContractError('SESSION_NOT_FOUND', `no active session: ${String(sessionId)}`)
    }
    return this.#active
  }

  #record (event) {
    try { this.#telemetry.record(event) } catch { /* telemetry must not change the operation result */ }
  }
}
