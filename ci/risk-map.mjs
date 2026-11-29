/**
 * The check half of the seam map: scan `@risk` pragmas, join them with the replay units, and gate
 * the properties the map claims.
 *
 *   node scripts/risk-map.mjs --report          # what the tree says now (never red)
 *   node scripts/risk-map.mjs --check           # address, model, coverage, duplicate, orphan, docs
 *   node scripts/risk-map.mjs --write-docs      # regenerate the three catalogue sections
 *
 * The pragma is one line beside the check it belongs to:
 *
 *   // @risk S-PROTOCOL/stdin-cap rep=at:32768 role=assert
 *   test('an input over the frame ceiling is refused by name, never truncated', …)
 *
 * `role=assert` is the evidence for a class. `control` and `negative` are apparatus, not coverage.
 * A second `assert` on the same (class, representative) is a duplicate — the shape this map exists
 * to make visible: two tests, one branch.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BOUNDARIES, BOUNDARY_SCAN, CONTRACTS, LEGACY, PROBES, REPRESENTATIVE_KINDS, SEAMS, allClasses,
} from './risk-model.mjs'
import { UNITS, unitLabel } from '../tests/replay/defects.mjs'
import { TEST_PLAN } from './test-plan.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Every test file a planned bucket runs, and the gate that bucket carries. */
const FILE_BUCKETS = (() => {
  const map = new Map()
  for (const [id, bucket] of Object.entries(TEST_PLAN.buckets)) {
    for (const step of bucket.steps ?? []) {
      for (const arg of step.argv ?? []) {
        const token = String(arg).replaceAll('\\', '/')
        const index = token.indexOf('tests/')
        if (index === -1) continue
        const rel = token.slice(index)
        if (!/\.test\.(?:mjs|ts|js|mts|cts)$/.test(rel)) continue
        if (!map.has(rel)) map.set(rel, [])
        if (!map.get(rel).includes(id)) map.get(rel).push(id)
      }
    }
  }
  // The seams bucket runs its suites through `scripts/run-seams.mjs`, where each suite is an argv
  // array: a check inside one of those files runs per PR but appears in no plan step's argv, so it
  // would be labelled `manual`. Only that runner is parsed — `checkProbes` already requires every
  // seams-bucket probe's file to be listed there, so a file named in it really is run by the bucket.
  const runner = join(repoRoot, 'scripts', 'run-seams.mjs')
  if (existsSync(runner)) {
    for (const match of readFileSync(runner, 'utf8').matchAll(/['"](tests\/[^'"]+?\.test\.(?:mjs|ts|js))['"]/g)) {
      const rel = match[1]
      const ids = map.get(rel) ?? []
      if (!ids.includes('seams')) ids.push('seams')
      map.set(rel, ids)
    }
  }
  return map
})()

function gateRuns (gate) {
  if (gate === 'required') return 'per-PR'
  if (String(gate).includes('ledger')) return 'per-PR (ledger)'
  if (gate === 'scheduled') return 'scheduled'
  if (gate === 'manual') return 'manual'
  return 'unregistered'
}

export function probeRuns (probe) {
  if (probe === undefined) return 'unregistered'
  if (probe.runs !== undefined) return probe.runs
  if (probe.bucket === null || probe.bucket === undefined) return 'manual'
  const bucket = TEST_PLAN.buckets[probe.bucket]
  return bucket === undefined ? 'unregistered' : gateRuns(bucket.gate)
}

export function runsFor (entry, asserts, probes) {
  const runs = new Set()
  for (const check of asserts) {
    for (const id of FILE_BUCKETS.get(check.file) ?? []) runs.add(gateRuns(TEST_PLAN.buckets[id].gate))
  }
  if (entry.coverage === 'probe') runs.add(probeRuns(PROBES[entry.probe]))
  for (const name of probes) runs.add(probeRuns(PROBES[name]))
  if (runs.size === 0) {
    runs.add(entry.coverage === 'replay' ? 'historical' : entry.coverage === 'residual' ? 'none' : 'manual')
  }
  const order = ['per-PR', 'per-PR (ledger)', 'scheduled', 'weekly', 'manual', 'historical', 'unregistered', 'none']
  return [...runs].sort((left, right) => order.indexOf(left) - order.indexOf(right))
}
const RISK_PRAGMA = /^\s*\/\/\s*@risk\s+(\S+)\s+rep=(\S+)\s+role=(assert|control|negative)\s*$/
const CHECK_LINE = /^\s*(?:test|it)(?:\.(?:skip|only|todo|failing))?\s*\(/
const CHECK_NAME = /^\s*(?:test|it)(?:\.(?:skip|only|todo|failing))?\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/
const CONSTANT = /^\s*(?:export\s+)?const\s+([A-Z][A-Z0-9_]+)\s*=\s*([0-9][0-9_*\s]*)\s*$/

function unescapeName (raw) {
  return raw.replace(/\\(['"`\\])/g, '$1')
}

/** A test name is one string literal on the `test(`/`it(` line; a name spanning lines is a red here. */
export function parseSource (text, file) {
  const lines = text.split(/\r?\n/)
  const tests = []
  const checks = []
  const errors = []
  let pending = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const pragma = line.match(RISK_PRAGMA)
    if (pragma !== null) {
      pending.push({ file, line: index + 1, risk: pragma[1], rep: pragma[2], role: pragma[3] })
      continue
    }
    if (CHECK_LINE.test(line)) {
      const name = line.match(CHECK_NAME)?.[2]
      if (name === undefined) {
        if (pending.length > 0) errors.push(`${file}:${pending[0].line}: @risk is attached to a dynamic test name`)
        // A generated test name (for (const claim of CLAIMS) test(claim.id, …)) is still a test for
        // the orphan count; it simply cannot carry an address.
        tests.push({ file, name: `(dynamic@${index + 1})`, line: index + 1 })
        pending = []
        continue
      }
      const test = unescapeName(name)
      const skipped = /\.(?:skip|todo)\s*\(/.test(line)
      tests.push({ file, name: test, line: index + 1, skipped })
      for (const entry of pending) checks.push({ ...entry, test, skipped })
      pending = []
      continue
    }
    if (line.trim() === '' || /^\s*(?:\/\/|\/\*|\*|\*\/)/.test(line)) continue
    if (pending.length > 0) {
      errors.push(`${file}:${pending[0].line}: @risk is not attached to a test/it`)
      pending = []
    }
  }
  if (pending.length > 0) errors.push(`${file}:${pending[0].line}: @risk at end of file`)
  return { file, tests, checks, errors }
}

function testFiles (root) {
  const found = []
  const walk = directory => {
    for (const entry of readdirSync(directory)) {
      if (entry === 'node_modules' || entry.startsWith('.')) continue
      const path = join(directory, entry)
      const info = statSync(path)
      if (info.isDirectory()) walk(path)
      else if (/\.test\.(?:mjs|ts|js|mts|cts)$/.test(entry)) found.push(path)
    }
  }
  walk(join(root, 'tests'))
  return found.sort()
}

export function scanAnnotations (root = repoRoot) {
  const files = []
  const checks = []
  const tests = []
  const errors = []
  for (const path of testFiles(root)) {
    const rel = relative(root, path).replaceAll('\\', '/')
    const parsed = parseSource(readFileSync(path, 'utf8'), rel)
    files.push(rel)
    checks.push(...parsed.checks)
    tests.push(...parsed.tests)
    errors.push(...parsed.errors)
  }
  return { files, checks, tests, errors }
}

function classMap () {
  return new Map(allClasses().map(entry => [entry.key, entry]))
}

/** The model must be internally true before any scan: contracts, classes, representatives, coverage kinds. */
export function checkModel ({ seams = SEAMS, contracts = CONTRACTS } = {}) {
  const errors = []
  const classes = classMap()
  const seen = new Set()
  for (const [seam, model] of Object.entries(seams)) {
    if (seen.has(seam)) errors.push(`duplicate seam ${seam}`)
    seen.add(seam)
    if (!['P0', 'P1', 'P2'].includes(model.tier)) errors.push(`${seam}: unknown tier ${model.tier}`)
    if (model.joins?.length !== 2 || model.joins.some(join => typeof join !== 'string' || join === '')) {
      errors.push(`${seam}: joins must name exactly two sides`)
    }
    if (typeof model.assumption !== 'string' || model.assumption.length < 20) {
      errors.push(`${seam}: no assumption`)
    }
    for (const id of model.contracts) {
      if (contracts[id] === undefined) errors.push(`${seam}: unknown contract ${id}`)
    }
    for (const [name, entry] of Object.entries(model.classes)) {
      if (typeof entry.rep !== 'string' || !entry.rep.includes(':') || !REPRESENTATIVE_KINDS.includes(entry.rep.split(':')[0])) {
        errors.push(`${seam}/${name}: representative ${entry.rep} has no allowed kind`)
      }
      if (typeof entry.expect !== 'string' || entry.expect.length < 20) errors.push(`${seam}/${name}: no expectation`)
      if (!['test', 'probe', 'replay', 'manual', 'residual'].includes(entry.coverage)) {
        errors.push(`${seam}/${name}: unknown coverage ${entry.coverage}`)
      }
      if (entry.coverage === 'probe' && PROBES[entry.probe] === undefined) {
        errors.push(`${seam}/${name}: coverage=probe without a declared probe`)
      }
      for (const probe of entry.probes ?? []) {
        if (PROBES[probe] === undefined) errors.push(`${seam}/${name}: unknown probe ${probe}`)
      }
      if (entry.note !== undefined && typeof entry.note !== 'string') errors.push(`${seam}/${name}: note is not a string`)
      if (entry.coverage === 'manual' && (typeof entry.evidence !== 'string' || entry.evidence === '')) {
        errors.push(`${seam}/${name}: manual coverage without evidence`)
      }
      if (entry.coverage === 'residual' && (typeof entry.reason !== 'string' || entry.reason.length < 20)) {
        errors.push(`${seam}/${name}: residual coverage without a reason`)
      }
    }
  }
  for (const [id] of Object.entries(contracts)) {
    if (!Object.values(seams).some(model => model.contracts.includes(id))) {
      errors.push(`contract ${id} is not attached to a seam`)
    }
  }
  for (const key of classes.keys()) {
    if (!classes.get(key)) errors.push(`unreachable class ${key}`)
  }
  return { errors, classes }
}

export function checkAddresses (checks, classes) {
  const errors = []
  for (const check of checks) {
    if (!classes.has(check.risk)) {
      errors.push(`${check.file}:${check.line}: unknown risk ${check.risk}`)
      continue
    }
    if (check.role === 'assert' && check.skipped === true) {
      errors.push(`${check.file}:${check.line}: a skipped test cannot be role=assert — it would be coverage that never runs`)
    }
    const kind = check.rep.split(':')[0]
    if (!REPRESENTATIVE_KINDS.includes(kind)) {
      errors.push(`${check.file}:${check.line}: representative ${check.rep} has no allowed kind`)
    }
  }
  return errors
}

export function checkProbes (root = repoRoot, probes = PROBES, plan = TEST_PLAN) {
  const errors = []
  const runner = readFileSync(join(root, 'scripts/run-seams.mjs'), 'utf8')
  for (const [id, probe] of Object.entries(probes)) {
    if (!existsSync(join(root, probe.file))) {
      errors.push(`${id}: probe file is missing (${probe.file})`)
      continue
    }
    if (probe.bucket === null || probe.bucket === undefined) {
      if (typeof probe.runs !== 'string' || probe.runs === '') errors.push(`${id}: no bucket and no runs cadence`)
      continue
    }
    const bucket = plan.buckets[probe.bucket]
    if (bucket === undefined) {
      errors.push(`${id}: unknown bucket ${probe.bucket}`)
      continue
    }
    if (probe.bucket === 'seams') {
      if (!runner.includes(probe.file)) errors.push(`${id}: ${probe.file} is not listed by scripts/run-seams.mjs`)
      continue
    }
    const found = (bucket.steps ?? []).some(step =>
      (step.argv ?? []).some(arg => String(arg).replaceAll('\\', '/').endsWith(probe.file)))
    if (!found) errors.push(`${id}: ${probe.file} is not a step of bucket ${probe.bucket}`)
  }
  return errors
}

export function checkCoverage (checks, units, classes, seams = SEAMS) {
  const errors = []
  const asserts = new Map()
  for (const check of checks) {
    if (check.role !== 'assert' || check.skipped === true) continue
    if (!asserts.has(check.risk)) asserts.set(check.risk, [])
    asserts.get(check.risk).push(check)
  }
  for (const [key, entry] of classes) {
    if (entry.coverage === 'test' && !asserts.has(key)) errors.push(`${key}: no role=assert check`)
    if (entry.coverage === 'probe' && PROBES[entry.probe] === undefined) {
      errors.push(`${key}: coverage=probe but ${String(entry.probe)} is not a declared probe`)
    }
    if (entry.coverage === 'replay' && !units.some(unit => unit.risk === key)) {
      errors.push(`${key}: coverage=replay but no replay unit names it`)
    }
    if (entry.coverage === 'manual' && !entry.evidence) errors.push(`${key}: manual without evidence`)
    if (entry.coverage === 'residual' && !entry.reason) errors.push(`${key}: residual without reason`)
  }
  for (const [key] of asserts) if (!classes.has(key)) errors.push(`${key}: assert for an undeclared class`)
  return errors
}

export function checkDuplicates (checks) {
  const errors = []
  const seen = new Map()
  for (const check of checks) {
    if (check.role !== 'assert') continue
    const key = `${check.risk}@${check.rep}`
    if (seen.has(key)) {
      const first = seen.get(key)
      errors.push(`${key}: duplicate assert in ${first.file}:${first.line} and ${check.file}:${check.line} — one branch, two tests`)
    } else {
      seen.set(key, check)
    }
  }
  return errors
}

export function checkOrphans (tests, checks, legacy = LEGACY) {
  const errors = []
  const annotated = new Set(checks.map(check => `${check.file}\0${check.test}`))
  for (const [file, baseline] of Object.entries(legacy)) {
    const all = tests.filter(test => test.file === file)
    const missing = all.filter(test => !annotated.has(`${test.file}\0${test.name}`))
    if (missing.length > baseline) {
      errors.push(`${file}: ${missing.length} unannotated test(s), ratchet allows ${baseline}`)
    }
  }
  return errors
}

export function boundaryConstants (root = repoRoot, scan = BOUNDARY_SCAN) {
  const found = []
  for (const file of scan) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(CONSTANT)
      if (match === null) continue
      found.push({ file, name: match[1], value: match[2].replace(/\s+/g, '') })
    }
  }
  return found
}

export function checkBoundaries (found, boundaries = BOUNDARIES, classes = classMap()) {
  const errors = []
  for (const constant of found) {
    const key = `${constant.file}#${constant.name}`
    const target = boundaries[key]
    if (target === undefined) {
      errors.push(`${key}: numeric constant with no class or waiver — is this the next 65,535?`)
      continue
    }
    if (target.startsWith('waived:')) continue
    if (!classes.has(target)) errors.push(`${key}: names unknown class ${target}`)
  }
  return errors
}

function cells (values) {
  return `| ${values.map(value => `\`${String(value).replaceAll('|', '\\|').replaceAll('`', "'")}\``).join(' | ')} |`
}

function pattern (name) {
  return new RegExp(`<!-- ${name}:START -->([\\s\\S]*?)<!-- ${name}:END -->`)
}

export function seamRows (seams = SEAMS) {
  return Object.entries(seams).map(([seam, model]) =>
    cells([seam, model.tier, model.joins.join(' ↔ '), model.contracts.join(','), model.assumption]))
}

export function classRows (checks, units, seams = SEAMS) {
  const rows = []
  for (const [seam, model] of Object.entries(seams)) {
    for (const [name, entry] of Object.entries(model.classes)) {
      const key = `${seam}/${name}`
      const asserts = checks.filter(check => check.risk === key && check.role === 'assert' && check.skipped !== true)
      const replay = units.filter(unit => unit.risk === key)
      const probeNames = [...(entry.coverage === 'probe' && entry.probe !== undefined ? [entry.probe] : []), ...(entry.probes ?? [])]
      const runs = runsFor(entry, asserts, entry.probes ?? [])
      const evidence = []
      for (const check of asserts) evidence.push(`${basename(check.file)} :: ${check.test}`)
      for (const probeName of probeNames) {
        const probe = PROBES[probeName]
        if (probe !== undefined) evidence.push(`probe ${probeName} :: ${probe.file}`)
      }
      for (const unit of replay) evidence.push(`replay ${unitLabel(unit)} (${unit.id})`)
      if (entry.coverage === 'manual') evidence.push(`manual :: ${entry.evidence}`)
      if (entry.coverage === 'residual') evidence.push(`residual :: ${entry.reason}`)
      if (entry.note !== undefined) evidence.push(`note :: ${entry.note}`)
      rows.push(cells([key, entry.rep, entry.expect, entry.coverage, runs.join('; ') || '—', evidence.join('; ') || '—']))
    }
  }
  return rows
}

export function probeRows (probes = PROBES) {
  return Object.entries(probes).map(([id, probe]) =>
    cells([id, probe.seam, probe.bucket ?? '—', probeRuns(probe), probe.observes]))
}

export function gapRows (seams = SEAMS) {
  const rows = allClasses(seams)
    .filter(entry => entry.coverage === 'residual')
    .map(entry => cells([entry.key, entry.reason]))
  if (rows.length > 0) return rows
  // Zero residual classes is a reading, not a silence. The table is generated from the model, so an
  // empty one would read as "nobody filled it in" — and `docs-debt.test.mjs` refuses an empty map
  // precisely because that shape once meant the list had been deleted. The declaration row keeps the
  // place and says what the next find owes, so the catalogue still states where coverage stands.
  return [cells(['—', 'no residual class: every class has a per-PR test or probe (or a declared manual/N/A); the next find must enter the model and the replay corpus before it ships'])]
}

function rowsOf (text, marker) {
  const section = text.match(pattern(marker))?.[1]
  if (section === undefined) return undefined
  return section.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('| `'))
}

export function checkDocs (root, checks, units, seams = SEAMS) {
  const errors = []
  const path = join(root, 'docs', 'CHECK-CATALOG.md')
  const text = readFileSync(path, 'utf8')
  const expected = {
    'TEST-RISK-MAP': seamRows(seams),
    'TEST-PROBE-MAP': probeRows(),
    'TEST-CLASS-MAP': classRows(checks, units, seams),
    'TEST-RISK-GAPS': gapRows(seams),
  }
  for (const [marker, rows] of Object.entries(expected)) {
    const actual = rowsOf(text, marker)
    if (actual === undefined) {
      errors.push(`docs/CHECK-CATALOG.md: missing ${marker} section`)
      continue
    }
    if (JSON.stringify(actual) !== JSON.stringify(rows)) {
      errors.push(`docs/CHECK-CATALOG.md: ${marker} is stale — run npm run risk-map:write-docs`)
    }
  }
  return errors
}

export function writeDocs (root, checks, units, seams = SEAMS) {
  const path = join(root, 'docs', 'CHECK-CATALOG.md')
  const text = readFileSync(path, 'utf8')
  const header = names => [
    `| ${names.join(' | ')} |`,
    `| ${names.map(() => '---').join(' | ')} |`,
  ].join('\n')
  const blocks = {
    'TEST-RISK-MAP': `${header(['Seam', 'Tier', 'Joins', 'Contracts', 'Assumption'])}\n${seamRows(seams).join('\n')}`,
    'TEST-PROBE-MAP': `${header(['Probe', 'Seam', 'Bucket', 'Runs', 'Observes'])}\n${probeRows().join('\n')}`,
    'TEST-CLASS-MAP': `${header(['Seam/Class', 'Representative', 'Expected', 'Coverage', 'Runs', 'Evidence'])}\n${classRows(checks, units, seams).join('\n')}`,
    'TEST-RISK-GAPS': `${header(['Seam/Class', 'Why uncovered'])}\n${gapRows(seams).join('\n')}`,
  }
  let next = text
  for (const [marker, block] of Object.entries(blocks)) {
    const regex = pattern(marker)
    if (!regex.test(next)) throw new Error(`docs/CHECK-CATALOG.md has no ${marker} section`)
    next = next.replace(regex, `<!-- ${marker}:START -->\n${block}\n<!-- ${marker}:END -->`)
  }
  return next
}

async function replayUnits () {
  return UNITS.map(unit => ({ id: unit.id, issue: unit.issue, canonical: unit.canonical === true, risk: unit.risk }))
}

function modelReport (tests, checks, units, classes, seams = SEAMS) {
  const counts = { total: 0, test: 0, probe: 0, replay: 0, manual: 0, residual: 0 }
  for (const entry of classes.values()) {
    counts.total += 1
    counts[entry.coverage] += 1
  }
  const annotated = new Set(checks.map(check => `${check.file}\0${check.test}`))
  const legacy = Object.entries(LEGACY).map(([file, baseline]) => {
    const all = tests.filter(test => test.file === file)
    const missing = all.filter(test => !annotated.has(`${test.file}\0${test.name}`)).length
    return { file, baseline, tests: all.length, missing }
  })
  return {
    seams: Object.keys(seams).length,
    classes: counts,
    checks: checks.length,
    asserts: checks.filter(check => check.role === 'assert').length,
    controls: checks.filter(check => check.role !== 'assert').length,
    replayUnits: units.length,
    replayMapped: units.filter(unit => unit.risk !== undefined && classes.has(unit.risk)).length,
    legacy,
  }
}

export async function main (argv) {
  const report = argv.includes('--report')
  const check = argv.includes('--check')
  const write = argv.includes('--write-docs')
  const json = argv.includes('--json')
  const scanned = scanAnnotations(repoRoot)
  const { errors: modelErrors, classes } = checkModel()
  const units = await replayUnits()
  const errors = [
    ...scanned.errors,
    ...modelErrors,
    ...checkAddresses(scanned.checks, classes),
    ...checkCoverage(scanned.checks, units, classes),
    ...checkDuplicates(scanned.checks),
    ...checkOrphans(scanned.tests, scanned.checks),
    ...checkProbes(),
    ...checkBoundaries(boundaryConstants(repoRoot), BOUNDARIES, classes),
    ...units.filter(unit => unit.risk === undefined || !classes.has(unit.risk))
      .map(unit => `${unit.id}: replay unit names unknown or missing risk ${String(unit.risk)}`),
  ]
  if (write) {
    const next = writeDocs(repoRoot, scanned.checks, units)
    const path = join(repoRoot, 'docs', 'CHECK-CATALOG.md')
    if (next !== readFileSync(path, 'utf8')) {
      // Write only through fs so the caller can see the same path the check reads.
      const { writeFileSync } = await import('node:fs')
      writeFileSync(path, next)
      if (!json) console.log('docs/CHECK-CATALOG.md: seam map regenerated')
    } else if (!json) {
      console.log('docs/CHECK-CATALOG.md: already current')
    }
    return 0
  }
  if (check || !report) {
    errors.push(...checkDocs(repoRoot, scanned.checks, units))
  }
  const summary = modelReport(scanned.tests, scanned.checks, units, classes)
  if (json) {
    console.log(JSON.stringify({ ok: errors.length === 0, errors, summary }, null, 2))
  } else {
    console.log(`seams=${summary.seams} classes=${summary.classes.total} ` +
      `(test=${summary.classes.test} probe=${summary.classes.probe} replay=${summary.classes.replay} manual=${summary.classes.manual} residual=${summary.classes.residual}) ` +
      `checks=${summary.checks} replay=${summary.replayMapped}/${summary.replayUnits}`)
    for (const entry of summary.legacy) {
      if (entry.missing > entry.baseline) console.error(`RED ${entry.file}: ${entry.missing} unannotated > ratchet ${entry.baseline}`)
    }
    if (errors.length > 0) for (const error of errors) console.error(`RED ${error}`)
    else console.log('risk-map: every class, address, representative and projection holds')
  }
  // --report is the migration view: it must never fail the unit bucket while the ratchet is open.
  return check && errors.length > 0 ? 1 : 0
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code }).catch(error => {
    console.error(`risk-map: ${error?.stack ?? error}`)
    process.exitCode = 2
  })
}