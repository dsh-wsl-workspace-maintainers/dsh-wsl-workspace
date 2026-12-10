/**
 * Run every probe and judge it against `checks.mjs`.
 *
 * This is the regression lock: a probe that prints a reading fails the run when the reading stops
 * matching the contract it stands for. Exit code 1 means at least one lock is red.
 *
 * Usage:
 *   node probes/run-all.mjs                 run every probe
 *   node probes/run-all.mjs --only=chain2   run probes whose name contains the text
 *   node probes/run-all.mjs --from-files    judge the recorded `.out.txt` instead of re-running
 *   node probes/run-all.mjs --pure          only probes with no WSL/host precondition (CI)
 *   node probes/run-all.mjs --json          machine-readable summary
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { CHECKS } from './checks.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const NODE = process.execPath
const args = process.argv.slice(2)
const only = args.find(a => a.startsWith('--only='))?.slice('--only='.length)
const fromFiles = args.includes('--from-files')
const pure = args.includes('--pure')
const json = args.includes('--json')

/**
 * The CI subset: probes that resolve on a bare `npm ci` checkout (no WSL, no host, no host packages).
 * The chains import `@deepseek-ai/cordis`, which is a peer the CI profile does not install, so they
 * stay on the machine that has the host closure even though their own logic is hostless.
 */
const PURE_PROBES = new Set(['install-surface.mjs', 'relay-surface.mjs', 'skills-surface.mjs', 'client-surface.mjs'])

/** Probes the runner drives; a probe may be listed twice with different arguments. */
const RUNS = [
  ...Object.keys(CHECKS).filter(name => CHECKS[name].length > 0 && !name.includes(' ')).map(file => ({ file, args: [] })),
  { file: 'chain10-materialize.mjs', args: ['declaration'] },
  { file: 'chain10-materialize.mjs', args: ['directory'] },
]

const TIMEOUTS = {
  'L2-stdin-cleanup.mjs': 180_000,
  'integration.mjs': 180_000,
  'session-frame.mjs': 180_000,
  'state-accumulation.mjs': 300_000,
  default: 150_000,
}

/** What each probe assumes about the machine. A failed precondition skips, it does not fail. */
const REQUIRES = {
  'exec-boundary.mjs': 'P-WSL-UP',
  'session-frame.mjs': 'P-WSL-UP',
  'discovery-share.mjs': 'P-WSL-UP',
  'unc-names.mjs': 'P-WSL-UP',
  'gaps.mjs': 'P-WSL-UP',
  'session-internals.mjs': 'P-WSL-UP',
  'integration.mjs': 'P-WSL-UP',
  'chain3-9.mjs': 'P-WSL-UP',
  'chain7-10.mjs': 'P-WSL-UP',
  'L2-stdin-cleanup.mjs': 'P-WSL-UP',
  'L2-stdin-timeout.mjs': 'P-WSL-UP',
  'chain10-materialize.mjs declaration': null,
  'chain10-materialize.mjs directory': null,
  'chain2-jobs.mjs': null,
  'chain4-5.mjs': null,
  'chain8-dispatch.mjs': null,
  'L3-host.mjs': 'P-HOST-UP',
  'L3-tools.mjs': 'P-HOST-UP',
  'L3-session-tools.mjs': 'P-HOST-UP',
  'L2-extended.mjs': 'P-WSL-UP',
  'state-accumulation.mjs': 'P-WSL-UP',
  'preset-surface.mjs': 'P-HOST-UP',
  'domains.mjs': 'P-WSL-UP',
  'equivalence.mjs': 'P-WSL-UP',
  'pairwise.mjs': 'P-WSL-UP',
  'three-way.mjs': 'P-WSL-UP',
  'races.mjs': 'P-WSL-UP',
}

/** How one expectation reads an actual value. */
function matches(actual, expected) {
  if (expected === undefined) return actual === undefined
  if (expected !== null && typeof expected === 'object') {
    if (Array.isArray(expected)) {
      return Array.isArray(actual) && expected.length === actual.length && expected.every((value, index) => matches(actual[index], value))
    }
    if ('absent' in expected) return actual === undefined === expected.absent
    if ('match' in expected) return typeof actual === 'string' && new RegExp(expected.match).test(actual)
    if ('oneOf' in expected) return expected.oneOf.includes(actual)
    if (actual === null || typeof actual !== 'object') return false
    return Object.keys(expected).every(key => matches(actual[key], expected[key]))
  }
  return actual === expected
}

function show(value) {
  const text = JSON.stringify(value)
  return text === undefined ? 'undefined' : text.length > 60 ? `${text.slice(0, 57)}…` : text
}

function parseReadings(text) {
  return text
    .split('\n')
    .filter(line => line.startsWith('{'))
    .map(line => {
      try { return JSON.parse(line) } catch { return undefined }
    })
    .filter(reading => reading !== undefined)
}

function readRecorded(file) {
  const path = join(HERE, file.replace(/\.mjs$/, '.out.txt'))
  if (!existsSync(path)) return undefined
  return readFileSync(path, 'utf8')
}

function runProbe(file, probeArgs) {
  return new Promise(resolve => {
    const started = Date.now()
    const child = spawn(NODE, [join(HERE, file), ...probeArgs], { cwd: join(HERE, '..'), windowsHide: true })
    const out = []
    const err = []
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUTS[file] ?? TIMEOUTS.default)
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('close', code => {
      clearTimeout(timer)
      resolve({ code, ms: Date.now() - started, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() })
    })
    child.on('error', error => {
      clearTimeout(timer)
      resolve({ code: null, ms: Date.now() - started, stdout: '', stderr: String(error) })
    })
  })
}

const results = []

// Preconditions first: they decide whether the rest is even meaningful on this machine.
let preconditionFailed = false
if (!fromFiles && !pure) {
  const outcome = await runProbe('preconditions.mjs', [])
  const readings = parseReadings(outcome.stdout)
  for (const reading of readings) {
    const ok = reading.ok === true
    if (!ok) preconditionFailed = true
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${reading.id}${ok ? '' : ' — precondition not met; dependent probes will be skipped'}`)
  }
  globalThis.__preconditions = Object.fromEntries(readings.map(reading => [reading.id, reading.ok === true]))
}
const preconditions = globalThis.__preconditions ?? {}

for (const run of RUNS) {
  if (only !== undefined && !run.file.includes(only)) continue
  const label0 = `${run.file} ${run.args.join(' ')}`
  const checks = CHECKS[label0] ?? CHECKS[run.file] ?? []
  const requirement = REQUIRES[label0] ?? REQUIRES[run.file] ?? null
  // `--pure` is the CI subset: a probe that needs WSL, a running host, or a host package is not
  // attempted at all, so the runner neither waits for a machine nor reports an environment failure
  // as a code failure.
  if (pure && !PURE_PROBES.has(run.file)) continue
  if (requirement !== null && preconditions[requirement] === false) {
    results.push({ label: label0, ok: true, skipped: true, reason: `skipped — ${requirement} not met` })
    continue
  }
  const label = run.args.length === 0 ? run.file : label0

  let text
  let note = ''
  if (fromFiles && run.args.length === 0) {
    const recorded = readRecorded(run.file)
    if (recorded === undefined) { results.push({ label, ok: false, reason: 'no recorded output' }); continue }
    text = recorded
    note = ' (recorded)'
  } else {
    const outcome = await runProbe(run.file, run.args)
    text = outcome.stdout
    if (outcome.code !== 0 && checks.length > 0) {
      // A probe that crashes is a failure unless its own checks say the crash is the contract.
      results.push({ label, ok: false, reason: `probe exited ${outcome.code}: ${outcome.stderr.split('\n').find(Boolean) ?? ''}`, ms: outcome.ms })
      continue
    }
    note = ` (${outcome.ms} ms)`
  }

  const readings = parseReadings(text)
  const skipped = readings.find(reading => reading.skipped === true)
  if (skipped !== undefined) {
    results.push({ label, ok: true, skipped: true, reason: `skipped — ${skipped.reason ?? 'no host'}` })
    continue
  }
  if (checks.length === 0) {
    results.push({ label, ok: true, reason: `no checks; ${readings.length} readings${note}` })
    continue
  }

  const failures = []
  for (const check of checks) {
    const candidates = readings.filter(reading => reading.id === check.id
      && (check.where === undefined || Object.keys(check.where).every(key => matches(reading[key], check.where[key]))))
    if (candidates.length === 0) {
      failures.push(`${check.id}${check.where === undefined ? '' : ` where ${show(check.where)}`}: no reading`)
      continue
    }
    for (const reading of candidates) {
      for (const [field, expected] of Object.entries(check.expect ?? {})) {
        if (!matches(reading[field], expected)) failures.push(`${check.id}.${field}: expected ${show(expected)}, got ${show(reading[field])}`)
      }
      for (const field of check.notNull ?? []) {
        if (reading[field] === undefined || reading[field] === null) failures.push(`${check.id}.${field}: expected a value, got ${show(reading[field])}`)
      }
      for (const needle of check.contains ?? []) {
        const haystack = JSON.stringify(reading)
        if (!haystack.includes(needle)) failures.push(`${check.id}: missing ${JSON.stringify(needle)}`)
      }
    }
  }

  results.push({ label, ok: failures.length === 0, reason: failures.length === 0 ? `${checks.length} checks${note}` : failures.join('; '), ms: undefined })
}

/** The contract this run was judged against: distribution version and runtime. */
async function contractNow() {
  const run = (file, args) => new Promise(resolve => {
    const child = spawn(file, args, { windowsHide: true })
    const out = []
    child.stdout.on('data', chunk => out.push(chunk))
    child.on('close', () => resolve(Buffer.concat(out).toString('utf16le').replace(/\u0000/g, '').trim()))
    child.on('error', () => resolve(''))
  })
  const version = await run('wsl.exe', ['--version'])
  const kernel = /内核版本[：:]\s*(\S+)|Kernel version:\s*(\S+)/.exec(version)
  return {
    at: new Date().toISOString(),
    wsl: version.split('\n')[0].replace(/\s+/g, ' ').trim(),
    kernel: kernel?.[1] ?? kernel?.[2] ?? 'unknown',
    node: process.version,
  }
}

const CONTRACT_PATH = join(HERE, 'contract.json')
const drift = []
if (pure) {
  // A contract stamped by the Windows/WSL machine says nothing on a CI runner without wsl.exe.
  console.log('contract: not checked in --pure mode')
} else try {
  const before = JSON.parse(readFileSync(CONTRACT_PATH, 'utf8'))
  const now = await contractNow()
  if (before.wsl !== now.wsl) drift.push(`wsl: ${before.wsl} -> ${now.wsl}`)
  if (before.kernel !== now.kernel) drift.push(`kernel: ${before.kernel} -> ${now.kernel}`)
  if (drift.length === 0) {
    console.log(`contract: unchanged (${now.wsl})`)
  } else {
    console.log(`WARN contract drift since ${before.at}: ${drift.join('; ')} — every cell measured under the old contract must be re-read`)
  }
  writeFileSync(CONTRACT_PATH, `${JSON.stringify(now, null, 2)}\n`, 'utf8')
} catch {
  const now = await contractNow()
  writeFileSync(CONTRACT_PATH, `${JSON.stringify(now, null, 2)}\n`, 'utf8')
  console.log(`contract: recorded (${now.wsl})`)
}
const failed = results.filter(result => !result.ok)
if (json) {
  console.log(JSON.stringify({ ok: failed.length === 0, results }, null, 2))
} else {
  for (const result of results) {
    console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.label}${result.reason === undefined ? '' : ` — ${result.reason}`}`)
  }
  console.log(`\n${results.length - failed.length}/${results.length} probes green`)
}
// Three answers, not two: 0 all green, 1 one of our locks is red, 2 the machine/contract moved.
const environmentTrouble = preconditionFailed || drift.length > 0
if (environmentTrouble) {
  console.log('classification: environment/contract — not a code failure; re-read the cells measured under the old state')
} else if (failed.length > 0) {
  console.log('classification: our code — a lock that held before no longer holds')
}
process.exit(environmentTrouble ? 2 : failed.length === 0 ? 0 : 1)