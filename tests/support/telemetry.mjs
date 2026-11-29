const REDACTED = '[redacted]'
const SENSITIVE_KEY = /^(?:authorization|cookie|token|access[-_]?token|refresh[-_]?token|api[-_]?key|password|secret|credential|credentials|private[-_]?key|env|environment|messages|prompt|content|body|input|arguments)$/i
const SENSITIVE_FLAG = /^(?:--?(?:password|passwd|token|access-token|api-key|secret)|(?:DSH|OPENAI|ANTHROPIC)_[A-Z0-9_]*(?:KEY|TOKEN|SECRET))$/i

function redactString (value) {
  return value
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`)
    .replace(/(\b(?:password|passwd|token|api[_-]?key|secret)=)[^\s&]+/gi, `$1${REDACTED}`)
    .replace(/(--?(?:password|passwd|token|access-token|api-key|secret)(?:=|\s+))(\S+)/gi, `$1${REDACTED}`)
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s]+:[^/@\s]+@/gi, `$1${REDACTED}@`)
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, REDACTED)
}

function redactArgv (argv) {
  const redacted = []
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]
    if (typeof item === 'string' && SENSITIVE_FLAG.test(item) && !item.includes('=')) {
      redacted.push(item, index + 1 < argv.length ? REDACTED : undefined)
      index += 1
    } else {
      redacted.push(typeof item === 'string' ? redactString(item) : item)
    }
  }
  return redacted
}

function redactValue (value, key = '', seen = new WeakSet()) {
  if (typeof value === 'string') return redactString(value)
  if (typeof value === 'bigint') return String(value)
  if (typeof value === 'function' || typeof value === 'symbol') return `[${typeof value}]`
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return '[circular]'
  seen.add(value)
  try {
    if (key === 'argv' && Array.isArray(value)) return redactArgv(value.map(item => redactValue(item, '', seen)))
    if (Array.isArray(value)) return value.map(item => redactValue(item, '', seen))
    const result = {}
    for (const [childKey, child] of Object.entries(value)) {
      result[childKey] = SENSITIVE_KEY.test(childKey) ? REDACTED : redactValue(child, childKey, seen)
    }
    return result
  } finally {
    seen.delete(value)
  }
}

/** In-memory telemetry with credential-redacted snapshots by default. */
export class Telemetry {
  constructor ({ arm = 'unknown', redact = true, argv = process.argv.slice(2) } = {}) {
    this.arm = arm
    this.redact = redact
    this.argv = Array.isArray(argv) ? argv : []
    this.records = []
  }

  record (event = {}) {
    const record = {
      type: 'event',
      arm: this.arm,
      sessionId: null,
      cwd: null,
      provider: null,
      realm: null,
      argv: this.argv,
      exitCode: null,
      sideEffects: [],
      modelRequests: [],
      ...event,
    }
    record.argv = Array.isArray(record.argv) ? record.argv : []
    record.sideEffects ??= []
    record.modelRequests ??= []
    const snapshot = this.redact ? redactValue(record) : structuredClone(record)
    this.records.push(snapshot)
    return snapshot
  }

  snapshot () {
    return this.redact ? redactValue(this.records) : structuredClone(this.records)
  }
}

export function createTelemetry (options) {
  return new Telemetry(options)
}
