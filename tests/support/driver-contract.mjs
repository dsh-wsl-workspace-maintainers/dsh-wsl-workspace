/**
 * The small driver seam shared by offline contract tests and future runners.
 * `calls` are model ToolCallBlock records; service `args` are a positional array.
 */
export const DRIVER_METHODS = Object.freeze([
  'createSession',
  'dispatchTool',
  'callService',
  'closeSession',
])

export const DEFAULT_DRIVER_TIMEOUT_MS = 60_000
export const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024

export class DriverContractError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.name = 'DriverContractError'
    this.code = code
  }
}

export function abortError (cause) {
  const error = new DriverContractError('ABORTED', 'driver operation aborted', { cause })
  error.name = 'AbortError'
  return error
}

export function timeoutError (label, timeoutMs) {
  const error = new DriverContractError('TIMEOUT', `${label} exceeded ${timeoutMs}ms`)
  error.name = 'TimeoutError'
  return error
}

/**
 * A driver owns sessions and exposes only the operations a test needs.
 * Implementations may add methods, but cannot weaken these four.
 */
export class TestDriver {
  async createSession () {
    throw new DriverContractError('DRIVER_NOT_IMPLEMENTED', 'createSession is not implemented')
  }

  async dispatchTool () {
    throw new DriverContractError('DRIVER_NOT_IMPLEMENTED', 'dispatchTool is not implemented')
  }

  async callService () {
    throw new DriverContractError('DRIVER_NOT_IMPLEMENTED', 'callService is not implemented')
  }

  async closeSession () {
    throw new DriverContractError('DRIVER_NOT_IMPLEMENTED', 'closeSession is not implemented')
  }
}

/** Fail closed when a fake or future driver does not implement the complete seam. */
export function assertTestDriver (driver) {
  if (driver === null || (typeof driver !== 'object' && typeof driver !== 'function')) {
    throw new DriverContractError('DRIVER_INVALID', 'driver must be an object')
  }
  for (const method of DRIVER_METHODS) {
    if (typeof driver[method] !== 'function') {
      throw new DriverContractError('DRIVER_METHOD_MISSING', `driver.${method} is not implemented`)
    }
  }
  return driver
}

/** Byte ceiling for the lossless JSON value crossing the driver boundary. */
export function enforceOutputLimit (value, maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES) {
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1) {
    throw new DriverContractError('OUTPUT_LIMIT_INVALID', 'maxOutputBytes must be a positive safe integer')
  }
  let text
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)
  } catch (cause) {
    throw new DriverContractError('OUTPUT_SERIALIZATION', 'driver result is not losslessly serializable', { cause })
  }
  if (Buffer.byteLength(text, 'utf8') > maxOutputBytes) {
    throw new DriverContractError('OUTPUT_LIMIT', `driver result exceeds ${maxOutputBytes} bytes`)
  }
  return value
}

/**
 * Apply cancellation, a wall-clock ceiling, and an output ceiling to one driver operation.
 * The signal passed to the implementation is aborted on caller cancellation and timeout.
 */
export async function withDriverLimits (operation, {
  signal,
  timeoutMs = DEFAULT_DRIVER_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  label = 'driver operation',
} = {}) {
  if (typeof operation !== 'function') {
    throw new DriverContractError('DRIVER_INVALID', 'operation must be a function')
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new DriverContractError('TIMEOUT_INVALID', 'timeoutMs must be a positive safe integer')
  }
  if (maxOutputBytes !== null) enforceOutputLimit('', maxOutputBytes)
  if (signal?.aborted) throw abortError(signal.reason)

  const controller = new AbortController()
  let timer
  let onAbort
  let rejectBoundary
  const boundary = new Promise((_, reject) => { rejectBoundary = reject })
  const rejectOnce = error => {
    controller.abort(error)
    rejectBoundary(error)
  }
  onAbort = () => rejectOnce(abortError(signal.reason))
  signal?.addEventListener('abort', onAbort, { once: true })
  timer = setTimeout(() => rejectOnce(timeoutError(label, timeoutMs)), timeoutMs)

  try {
    const work = Promise.resolve()
      .then(() => operation(controller.signal))
      .then(value => maxOutputBytes === null ? value : enforceOutputLimit(value, maxOutputBytes))
    return await Promise.race([work, boundary])
  } finally {
    clearTimeout(timer)
    if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort)
  }
}
