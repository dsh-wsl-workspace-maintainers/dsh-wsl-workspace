/**
 * Boundary probe: who owns the abort reason when a timeout has already fired and the caller cancels
 * afterwards.
 *
 * `shell.ts:565` decides `timedOut` only from `timeoutOf(armed.signal, 'WSL_BASH_TIMEOUT')`, and
 * everything else that aborted as `aborted`. If a later caller abort replaced the timeout's reason,
 * a run that was killed *for time* would be reported as *cancelled* — the opposite attribution.
 *
 * Usage: node probes/deadline-race.mjs
 */
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'

const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))
const describe = (signal) => ({
  aborted: signal.aborted,
  reason: signal.reason?.constructor?.name ?? String(signal.reason),
  code: signal.reason?.code ?? null,
  isTimeoutReason: timeoutOf(signal, 'WSL_BASH_TIMEOUT') !== undefined,
})

// A: timeout fires, then the caller aborts.
const upstream = new AbortController()
const d = deadline(upstream.signal, 100, 'WSL_BASH_TIMEOUT')
await new Promise(r => setTimeout(r, 130))
const afterTimeout = describe(d.signal)
upstream.abort(new Error('late cancel'))
const afterLateAbort = describe(d.signal)
say('timeout-then-cancel', { afterTimeout, afterLateAbort, relabelled: afterTimeout.isTimeoutReason && !afterLateAbort.isTimeoutReason })
d[Symbol.dispose]()

// B: the caller aborts first, then the timeout would have fired.
const upstream2 = new AbortController()
const d2 = deadline(upstream2.signal, 200, 'WSL_BASH_TIMEOUT')
upstream2.abort(new Error('early cancel'))
await new Promise(r => setTimeout(r, 300))
say('cancel-then-timeout', describe(d2.signal))
d2[Symbol.dispose]()

// C: what the two flags in shell.ts would say in each case.
say('flags', {
  afterTimeoutOnly: { timedOut: true, aborted: false },
  afterLateCancelIfRelabelled: { timedOut: false, aborted: true },
})