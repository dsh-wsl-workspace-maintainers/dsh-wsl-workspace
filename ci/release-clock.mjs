// A local, append-only timeline. It describes elapsed time and never grants a release.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const sha = /^[0-9a-f]{40}$/
const run = /^[1-9]\d{0,18}(?:\.[1-9]\d{0,3})?$/
const mode = /^(live|drill)$/
const stages = /^(measure|checks|preflight|S1|S7|D8|pack|publish|other)$/
const schema = {
  start: [mode], estimate: [mode], pause: [], resume: [],
  candidate: [sha], fix: [sha], measured: [run], blocked: [run, stages], diagnose: [run],
  ready: [], phase: [/^(reuse|fallback|manual)$/], published: [], preview: [], finish: [],
  run: [run, /^(measure|checks|preflight|second|nightly|control)$/, /^(success|failure|cancelled|timed_out)$/],
}
const bjt = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 19) + '+08:00'
function time(value) {
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || bjt(ms) !== value) throw Error('Expected YYYY-MM-DDTHH:mm:ss+08:00')
  return ms
}
function requireEvent(ok) {
  if (!ok) throw Error('Invalid release event, arguments or order')
}

export function unionSeconds(ranges, from, to) {
  let end = from, ms = 0
  for (const [a, b] of [...ranges].sort(([a], [b]) => a - b)) {
    ms += Math.max(0, Math.min(to, b) - Math.max(a, end))
    end = Math.max(end, b)
  }
  return ms / 1000
}

export function summarize(rows) {
  const first = rows[0]
  requireEvent(first && ['start', 'estimate'].includes(first[0]))
  const start = time(first[1]), live = first[2] === 'live'
  const pauses = [], runs = new Map(), failures = new Map(), delays = new Map(), candidates = []
  let last = start, paused, candidate, ready, phase, success, finish
  for (const [i, [event, stamp, ...args]] of rows.entries()) {
    const at = time(stamp)
    const specs = Object.hasOwn(schema, event) && schema[event]
    const end = event === 'run' ? time(args.pop()) : undefined
    requireEvent(specs && specs.length === args.length && specs.every((re, n) => re.test(args[n])))
    const [id] = args
    // Completed run intervals may be supplied after the event, in any order.
    if (event === 'run') {
      requireEvent(!runs.has(id) && at <= end && end >= start)
      runs.set(id, [at, end])
      continue
    }
    requireEvent(at >= last && finish === undefined)
    last = at
    if (i === 0) continue
    requireEvent(!['start', 'estimate'].includes(event))
    if (event === 'finish') {
      requireEvent(success !== undefined)
      finish = at
      continue
    }
    requireEvent(success === undefined)
    switch (event) {
      case 'pause':
        requireEvent(paused === undefined)
        paused = at
        break
      case 'resume':
        requireEvent(paused !== undefined)
        pauses.push([paused, at])
        paused = undefined
        break
      case 'candidate':
        candidates.push(at)
        candidate = at
        ready = phase = undefined
        break
      case 'blocked':
        requireEvent(!failures.has(id))
        failures.set(id, at)
        break
      case 'diagnose':
        requireEvent(failures.has(id) && !delays.has(id))
        delays.set(id, (at - failures.get(id)) / 1000)
        break
      case 'ready':
        requireEvent(candidate !== undefined && ready === undefined)
        ready = at
        break
      case 'phase':
        requireEvent(ready !== undefined)
        phase = at
        break
      case 'published':
      case 'preview':
        requireEvent((event === 'published') === live && paused === undefined)
        success = at
    }
  }
  const span = (a, b) => a == null || b == null ? null : (b - a) / 1000
  const total = span(start, success)
  const pause = total === null ? null : unionSeconds(pauses, start, success)
  const firstFailure = [...failures.keys()][0]
  return {
    mode: first[2], estimated: first[0] === 'estimate', start: first[1], success: success == null ? null : bjt(success),
    total, paused: pause, excludingPauses: pause ? total - pause : null,
    candidates: candidates.length, beforeFirstCandidate: span(start, candidates[0]),
    betweenCandidatePushes: span(candidates[0], candidate), beforeFinalCandidate: span(start, candidate),
    candidateToReady: span(candidate, ready),
    betweenStages: span(ready, phase), secondStage: span(phase, success), afterSuccess: span(success, finish),
    blockedRuns: failures.size, firstBlocked: firstFailure ? bjt(failures.get(firstFailure)) : null,
    firstDiagnosticDelay: delays.get(firstFailure) ?? null,
    recordedCloud: total !== null && runs.size ? unionSeconds([...runs.values()], start, success) : null,
  }
}

if (import.meta.main) {
  try {
    const [id, event, ...args] = process.argv.slice(2)
    requireEvent(/^\d{8}-\d{1,4}$/.test(id))
    const git = execFileSync('git', ['rev-parse', '--absolute-git-dir'], { encoding: 'utf8', stdio: 'pipe' }).trim()
    const dir = join(git, 'release-clock'), file = join(dir, id + '.jsonl')
    const rows = existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line)) : []
    if (event === 'report') {
      requireEvent(!args.length)
      const seconds = summarize(rows)
      console.log(JSON.stringify({ seconds, events: rows }, null, 2))
    } else {
      const at = event === 'run' ? args.splice(3, 1)[0] : args.at(-1)?.includes('T') ? args.pop() : bjt(Date.now())
      const row = [event, at, ...args]
      const seconds = summarize([...rows, row])
      mkdirSync(dir, { recursive: true })
      appendFileSync(file, JSON.stringify(row) + '\n', { flag: rows.length ? 'a' : 'wx' })
      console.log(JSON.stringify({ recorded: row, seconds }))
    }
  } catch {
    console.error('Release clock rejected the entry. Check the ID, fields and event order in docs/runbook.zh.md.')
    process.exitCode = 1
  }
}
