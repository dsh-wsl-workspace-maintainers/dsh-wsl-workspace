/**
 * The timeout/cancel race, repeated: 100 independent trials.
 *
 * `deadline-race.mjs` showed the two orders once each. This asks the same question as a rate:
 * across 100 trials whose cancel delay straddles the deadline, can a signal ever be both, or
 * neither? A single "both" is a blocker; the split between the two orders is expected.
 *
 * Usage: node probes/races.mjs [trials]
 */
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'

const TRIALS = Number(process.argv[2] ?? '100')
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

let timeoutWins = 0
let cancelWins = 0
let relabelled = 0
let neither = 0
let wrongReason = 0

for (let index = 0; index < TRIALS; index += 1) {
  const upstream = new AbortController()
  // 5–20 ms deadline; cancel at 0–30 ms, so roughly half the trials land on each side.
  const timeoutMs = 5 + (index % 16)
  const cancelMs = index % 31
  const armed = deadline(upstream.signal, timeoutMs, 'WSL_BASH_TIMEOUT')
  await new Promise(resolve => setTimeout(resolve, cancelMs))
  // Read BEFORE the cancel, which is what the product does at spawn time: once the timeout is
  // observed first, a later cancel must not rewrite its reason.
  const timedOutFirst = timeoutOf(armed.signal, 'WSL_BASH_TIMEOUT') !== undefined
  if (timedOutFirst) {
    timeoutWins += 1
    upstream.abort(new Error('late caller cancel'))
    await new Promise(resolve => setTimeout(resolve, 20))
    if (timeoutOf(armed.signal, 'WSL_BASH_TIMEOUT') === undefined) relabelled += 1
  } else {
    upstream.abort(new Error('early caller cancel'))
    await new Promise(resolve => setTimeout(resolve, 20))
    cancelWins += 1
    if (timeoutOf(armed.signal, 'WSL_BASH_TIMEOUT') !== undefined) wrongReason += 1
  }
  if (!armed.signal.aborted) neither += 1
  armed[Symbol.dispose]()
}

say('timeout-cancel-race', {
  trials: TRIALS,
  timeoutWins,
  cancelWins,
  relabelled,
  neither,
  wrongReason,
  // Every trial ended in exactly one class; an observed timeout was never relabelled by a later cancel.
  ok: relabelled === 0 && neither === 0 && wrongReason === 0 && timeoutWins + cancelWins === TRIALS,
})