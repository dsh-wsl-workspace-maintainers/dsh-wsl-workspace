import {
  DriverContractError,
  TestDriver,
  withDriverLimits,
} from '../driver-contract.mjs'
import { createTelemetry } from '../telemetry.mjs'

function errorInfo (error) {
  return {
    name: error?.name ?? 'Error',
    code: error?.code ?? null,
    message: String(error?.message ?? error),
  }
}

function wireParams (params = {}, arm) {
  const { signal: _signal, timeoutMs, ...rest } = params
  return {
    ...(arm === undefined ? {} : { arm }),
    ...rest,
    ...(timeoutMs === undefined ? {} : { signalMs: timeoutMs }),
  }
}

/**
 * HTTP transport for the same four-method contract. It does NOT send the caller's locally generated
 * `worldRows`/`profileRows`: the remote host boots its own installed preset, so this is a transport into
 * whatever world that host has. `carried` states that on the row, and the transport test checks the wire
 * instead of pretending two worlds are the same.
 */
export class BackroomDriver extends TestDriver {
  #baseUrl
  #key
  #fetch
  #telemetry
  #options

  constructor (options = {}) {
    super()
    const baseUrl = options.baseUrl ?? process.env.DSH_BACKROOM_BASE
    if (typeof baseUrl !== 'string' || baseUrl === '') {
      throw new DriverContractError('BRIDGE_BASE_MISSING', 'BackroomDriver requires baseUrl or DSH_BACKROOM_BASE')
    }
    this.#baseUrl = baseUrl.replace(/\/$/, '')
    this.#key = options.key ?? process.env.DSH_BACKROOM_SESSION_KEY ?? ''
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#telemetry = options.telemetry ?? createTelemetry({ arm: options.arm ?? 'backroom' })
    this.#options = options
    if (typeof this.#fetch !== 'function') {
      throw new DriverContractError('DRIVER_INVALID', 'BackroomDriver requires fetch')
    }
  }

  get telemetry () {
    return this.#telemetry
  }

  /** The remote host decides the world; only cwd/preset and the four operations cross the wire. */
  get carried () {
    return { presetSource: 'remote-installed', worldRows: false, profileRows: false }
  }

  async #request (op, params, { signal, timeoutMs, maxOutputBytes } = {}) {
    if (this.#key === '') {
      throw new DriverContractError('BRIDGE_KEY_MISSING', 'backroom bridge key is missing')
    }
    const url = `${this.#baseUrl}/dsh-backroom/bridge`
    const wire = wireParams(params, this.#options.arm)
    if (wire.signalMs === undefined && timeoutMs !== undefined) wire.signalMs = timeoutMs
    const body = JSON.stringify({ op, params: wire })
    const result = await withDriverLimits(async operationSignal => {
      const response = await this.#fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-backroom-key': this.#key,
        },
        body,
        signal: operationSignal,
      })
      const text = await response.text()
      let value
      try {
        value = text === '' ? undefined : JSON.parse(text)
      } catch (cause) {
        throw new DriverContractError('BRIDGE_RESPONSE_INVALID', 'backroom bridge returned non-JSON', { cause })
      }
      if (!response.ok) {
        throw new DriverContractError(
          typeof value?.error === 'string' ? value.error : 'BRIDGE_HTTP_ERROR',
          typeof value?.message === 'string' ? value.message : `backroom bridge HTTP ${response.status}`,
        )
      }
      if (value?.ok !== true) {
        throw new DriverContractError(
          typeof value?.error === 'string' ? value.error : 'BRIDGE_ERROR',
          typeof value?.message === 'string' ? value.message : 'backroom bridge rejected the operation',
        )
      }
      return value
    }, {
      signal,
      timeoutMs: timeoutMs ?? this.#options.timeoutMs,
      maxOutputBytes: maxOutputBytes ?? this.#options.maxOutputBytes,
      label: `backroom.${op}`,
    })
    const telemetry = result.telemetry ?? {}
    this.#record({ ...telemetry, type: `bridge/${op}`, op, params, result })
    return result
  }

  async createSession (params = {}) {
    const preset = this.#options.preset ?? params.preset
    return (await this.#request('createSession', { ...params, ...(preset === undefined ? {} : { preset }) }, {
      timeoutMs: params.timeoutMs ?? this.#options.createTimeoutMs,
      maxOutputBytes: null,
    })).value
  }

  async dispatchTool (params = {}) {
    return (await this.#request('dispatchTool', params, {
      signal: params.signal,
      timeoutMs: params.timeoutMs,
      maxOutputBytes: params.maxOutputBytes,
    })).value
  }

  async callService (params = {}) {
    return (await this.#request('callService', params, {
      signal: params.signal,
      timeoutMs: params.timeoutMs,
      maxOutputBytes: params.maxOutputBytes,
    })).value
  }

  async closeSession (params = {}) {
    return (await this.#request('closeSession', params, {
      timeoutMs: params.timeoutMs ?? this.#options.closeTimeoutMs,
      maxOutputBytes: null,
    })).value
  }

  #record (event) {
    try { this.#telemetry.record(event) } catch { /* telemetry must not change the operation result */ }
  }
}
