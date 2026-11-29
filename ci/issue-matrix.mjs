/**
 * The 2-D inspection matrix: seam x failure mode.
 *
 *   A  the fake was kinder than the host (fidelity)
 *   B  the assertion could not fail (kill power)
 *   C  no apparatus on that surface (surface coverage)
 *   D  only a real machine reproduces it (environment fidelity)
 *
 * Every row is a unit from the replay corpus (a user report, or a defect the apparatus found). Every
 * cell says what evidence currently exists for
 * that seam and that failure mode. `--check` fails when an issue sits in a cell with no per-PR
 * evidence, when a B issue has no negative/control check, or when the committed document no longer
 * describes this tree (the statuses are derived, the file is a projection of them). This is a plan,
 * not a new test suite: it tells us which cell to attack next.
 *
 *   node ci/issue-matrix.mjs --out docs/issue-matrix-2026-11-29.md
 *   node ci/issue-matrix.mjs --check
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { UNITS, unitLabel } from '../tests/replay/defects.mjs'
import { PROBES, SEAMS, allClasses } from './risk-model.mjs'
import { probeRuns, runsFor, scanAnnotations } from './risk-map.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MODES = Object.freeze({
  A: 'fake kinder than host (fidelity)',
  B: 'assertion cannot fail (kill power)',
  C: 'no apparatus on that surface (surface coverage)',
  D: 'real machine only (environment fidelity)',
})
const FIDELITY = new Set([
  'host-materialize', 'host-declare', 'host-probe', 'host-profile-isolation',
  'path-real', 'search-real', 'skills-real', 'session-gate', 'protocol-measured',
  'bash-session-real',
])
const REAL = new Set([
  'bash-session-real', 'host-probe', 'compat-window', 'drift-radar',
  'path-real', 'search-real', 'skills-real', 'session-gate', 'protocol-measured',
  'host-profile-isolation', 'host-declare',
])
const PER_PR = /^per-PR/

/** Cells where the mode cannot produce a per-PR check at this layer, with the reason. */
const NOT_APPLICABLE = Object.freeze({
  'S-CLIENT': {
    A: 'the client is a browser UI; the committed bundle is tested against a fake host and the real pass is manual (TESTING.md)',
    D: 'no real-machine client test; the click pass is manual',
  },
  'S-WORKSPACE': {
    A: 'workspace registration is a host-registry surface; the fixture registry is the fake',
    D: 'no real-machine workspace test; the smoke pass is manual',
  },
  'S-APPARATUS': {
    A: 'the apparatus is the object under test',
    D: 'no product seam',
  },
})

function classMap () {
  return new Map(allClasses().map(entry => [entry.key, entry]))
}

function evidenceProbes (entry, wanted) {
  const names = [
    ...(entry.coverage === 'probe' && entry.probe !== undefined ? [entry.probe] : []),
    ...(entry.probes ?? []),
  ]
  return [...new Set(names)].map(name => ({ name, probe: PROBES[name] })).filter(item => item.probe !== undefined && wanted.has(item.name))
}

function probeText (items) {
  return items.map(item => `${item.name} (${probeRuns(item.probe)})`).join(', ')
}

function controlText (controls) {
  return controls.map(check => `${check.file} :: ${check.test}`).join('; ')
}

function build () {
  const classes = classMap()
  const { checks } = scanAnnotations()
  const asserts = new Map()
  for (const check of checks) {
    if (!asserts.has(check.risk)) asserts.set(check.risk, [])
    asserts.get(check.risk).push(check)
  }
  const controlBySeam = new Map()
  for (const check of checks) {
    if (check.role === 'assert') continue
    const seam = check.risk.split('/')[0]
    if (!controlBySeam.has(seam)) controlBySeam.set(seam, [])
    controlBySeam.get(seam).push(check)
  }

  const issuesBySeam = new Map()
  for (const unit of UNITS) {
    if (unit.risk === undefined) continue
    const seam = unit.risk.split('/')[0]
    if (!issuesBySeam.has(seam)) issuesBySeam.set(seam, [])
    issuesBySeam.get(seam).push(unit)
  }

  const rows = []
  for (const seam of Object.keys(SEAMS)) {
    const model = SEAMS[seam]
    for (const mode of Object.keys(MODES)) {
      const issues = (issuesBySeam.get(seam) ?? []).filter(unit => unit.escape === mode)
      const classEntries = Object.entries(model.classes).map(([name, entry]) => ({ key: `${seam}/${name}`, entry }))
      const coveredClasses = []
      const fidelity = []
      const real = []
      for (const { key, entry } of classEntries) {
        const runs = runsFor(entry, asserts.get(key) ?? [], entry.probes ?? [])
        if ((entry.coverage === 'test' || entry.coverage === 'probe') && runs.some(run => PER_PR.test(run))) {
          coveredClasses.push(key)
        }
        fidelity.push(...evidenceProbes(entry, FIDELITY))
        real.push(...evidenceProbes(entry, REAL))
      }
      const controls = controlBySeam.get(seam) ?? []
      let evidence
      let kind
      if (mode === 'A') {
        kind = 'probe'
        evidence = probeText(fidelity)
      } else if (mode === 'B') {
        kind = 'control'
        evidence = controlText(controls)
      } else if (mode === 'C') {
        kind = 'class'
        // The consumer reading is deliberately NOT copied here. It used to be a literal ("5/45
        // executed") and had already drifted from the ledger's own ratchet on 2026-11-29 (43 of 56
        // uncovered, i.e. 13 executed); a copied number has no gate. The ledger is the one source and
        // `consumer-coverage.test.mjs` pins its ceiling.
        evidence = `${coveredClasses.length} class(es) per-PR${seam === 'S-HOST' ? '; consumer ledger: docs/CONSUMER-COVERAGE.md (ceiling pinned by test:node)' : ''}`
      } else {
        kind = 'probe'
        evidence = probeText(real)
      }
      const perPr = kind === 'class'
        ? coveredClasses.length > 0
        : mode === 'B'
          ? controls.some(check => runsFor({ coverage: 'test' }, [check], []).some(run => PER_PR.test(run)))
          : (mode === 'A' ? fidelity : real).some(item => PER_PR.test(probeRuns(item.probe)))
      const status = issues.length === 0
        ? (NOT_APPLICABLE[seam]?.[mode] !== undefined
          ? 'N/A'
          : perPr ? 'covered (no issue)' : 'not observed')
        : perPr ? 'covered' : 'gap'
      const reason = NOT_APPLICABLE[seam]?.[mode]
      rows.push({
        seam, mode, label: MODES[mode], issues,
        evidence: reason ?? (evidence || (issues.length === 0 ? (perPr ? 'no issue' : 'no issue; not observed') : 'none')),
        perPr, status, reason,
      })
    }
  }

  const issueRows = UNITS.map(unit => {
    const seam = unit.risk.split('/')[0]
    const mode = unit.escape
    const row = rows.find(candidate => candidate.seam === seam && candidate.mode === mode)
    const entry = classes.get(unit.risk)
    const classRuns = entry === undefined ? [] : runsFor(entry, asserts.get(unit.risk) ?? [], entry.probes ?? [])
    return {
      label: unitLabel(unit),
      issue: unit.issue, id: unit.id, risk: unit.risk, mode,
      symptom: unit.symptom,
      classRuns: classRuns.join('; ') || 'none',
      cellEvidence: row?.evidence ?? 'none',
      status: row?.status ?? 'gap',
    }
  })

  const gaps = rows.filter(row => row.status === 'gap')
  const counts = {
    issues: UNITS.length,
    byMode: Object.fromEntries(Object.keys(MODES).map(mode => [mode, UNITS.filter(unit => unit.escape === mode).length])),
    covered: rows.filter(row => row.status.startsWith('covered')).length,
    coveredIssue: rows.filter(row => row.status === 'covered').length,
    coveredNoIssue: rows.filter(row => row.status === 'covered (no issue)').length,
    noIssue: rows.filter(row => row.status === 'covered (no issue)').length,
    notObserved: rows.filter(row => row.status === 'not observed').length,
    na: rows.filter(row => row.status === 'N/A').length,
    gaps: gaps.length,
  }
  return { rows, issueRows, gaps, counts, controls: controlBySeam }
}

function markdown (report) {
  const md = []
  md.push('# 2-D inspection matrix — seam × failure mode')
  md.push('')
  const found = UNITS.filter(unit => unit.issue == null).length
  const corpus = found === 0
    ? `${UNITS.length} user-reported issues`
    : `${UNITS.length} units: ${UNITS.length - found} reported, ${found} found`
  md.push(`Generated from \`tests/replay/defects.mjs\` (${corpus}), \`ci/risk-model.mjs\` (seams/classes/probes) and the \`@risk\` checks. A row is a seam; a column is one of the four ways an inspection can miss a seam bug. \`--check\` fails when an issue sits in a cell with no per-PR evidence, or when a B issue has no negative/control check. \`not observed\` is a cell the corpus does not report and no evidence currently covers; it is a blind cell, not a pass.`)
  md.push('')
  md.push('| mode | meaning | issues |')
  md.push('| --- | --- | --- |')
  for (const [mode, label] of Object.entries(MODES)) {
    md.push(`| \`${mode}\` | ${label} | ${report.counts.byMode[mode]} |`)
  }
  md.push('')
  md.push(`Cells: **${report.rows.length}** — issue-covered **${report.counts.coveredIssue}**, covered with no issue **${report.counts.coveredNoIssue}**, N/A **${report.counts.na}**, gap **${report.counts.gaps}**, not observed **${report.counts.notObserved}**.`)
  md.push('')
  md.push('## Matrix')
  md.push('')
  md.push('| Seam | Mode | Issues | Current evidence | Status |')
  md.push('| --- | --- | --- | --- | --- |')
  for (const row of report.rows) {
    const issues = row.issues.map(unit => `${unitLabel(unit)} ${unit.id}`).join(', ') || '—'
    md.push(`| \`${row.seam}\` | \`${row.mode}\` ${row.label} | ${issues} | ${row.evidence} | **${row.status}** |`)
  }
  md.push('')
  md.push('## Issue rows')
  md.push('')
  md.push('| Issue | Id | Seam/class | Mode | Class runs | Cell evidence | Status |')
  md.push('| --- | --- | --- | --- | --- | --- | --- |')
  for (const row of report.issueRows) {
    md.push(`| ${row.label} | \`${row.id}\` | \`${row.risk}\` | \`${row.mode}\` | ${row.classRuns} | ${row.cellEvidence} | **${row.status}** |`)
  }
  md.push('')
  md.push('## Gaps')
  md.push('')
  if (report.gaps.length === 0) {
    md.push('No gap: every issue sits in a cell with per-PR evidence (or a B control).')
  } else {
    for (const gap of report.gaps) {
      md.push(`- **${gap.seam} × ${gap.mode}**: ${gap.issues.map(unit => unitLabel(unit)).join(', ')} — ${gap.evidence}`)
    }
  }
  md.push('')
  md.push(`What a covered cell still does not claim: it is one representative of the cell, not every input in it. \`not observed\` means the ${UNITS.length}-unit corpus has no unit there *and* no evidence currently covers it; it is the list to fill, not a safe blank. \`N/A\` is a declared non-applicability with the reason in the evidence cell.`)
  return `${md.join('\n')}\n`
}

/** The markdown this tree would write, as one string. */
export function matrixMarkdown () {
  return markdown(build())
}

/**
 * The newest committed matrix document, or `undefined` when none is committed.
 *
 * Newest by name: the file carries its date, and older dated files are snapshots kept for the record
 * — comparing those would red every later change for a reason that is not drift.
 * @param root - repository root.
 * @returns the absolute path, or undefined.
 */
export function latestMatrixDoc (root) {
  const dir = join(root, 'docs')
  if (!existsSync(dir)) return undefined
  const names = readdirSync(dir).filter(name => /^issue-matrix-.+\.md$/.test(name)).sort()
  return names.length === 0 ? undefined : join(dir, names.at(-1))
}

/**
 * What makes the committed matrix document not describe this tree.
 *
 * The statuses `--check` reads are derived from the live model, so the gate can be green while the
 * file a person reads drifts (it did: at 3b02270 the 2026-11-29 file still said 9 class(es) per-PR
 * for S-SKILLS, while the model said 12). The document is a projection, so staleness is a failure.
 * @param root - repository root.
 * @param expected - the document this tree would write; defaults to the live projection.
 * @returns the problems, empty when the newest committed document is current.
 */
export function matrixDocProblems (root, expected = matrixMarkdown()) {
  const path = latestMatrixDoc(root)
  if (path === undefined) return ['no docs/issue-matrix-*.md is committed — run `npm run issue-matrix`']
  if (readFileSync(path, 'utf8') === expected) return []
  return [`${relative(root, path)} does not describe this tree — run \`npm run issue-matrix\``]
}

function main () {
  const outIndex = process.argv.indexOf('--out')
  const json = process.argv.includes('--json')
  const check = process.argv.includes('--check')
  const report = build()
  if (outIndex !== -1) {
    const path = resolve(process.argv[outIndex + 1])
    writeFileSync(path, markdown(report), 'utf8')
    console.log(`issue-matrix: wrote ${path}`)
  }
  if (json) console.log(JSON.stringify(report, null, 2))
  if (check) {
    const problems = []
    for (const gap of report.gaps) problems.push(`GAP ${gap.seam} × ${gap.mode}: ${gap.evidence}`)
    for (const row of report.rows.filter(candidate => candidate.status === 'not observed')) {
      problems.push(`UNOBSERVED ${row.seam} × ${row.mode}`)
    }
    // `--out` has just written the file, so it is current by construction; only a plain check
    // compares the committed document, which is the shape the unit bucket runs.
    if (outIndex === -1) problems.push(...matrixDocProblems(repoRoot, markdown(report)))
    if (problems.length > 0) {
      for (const problem of problems) console.error(`issue-matrix: ${problem}`)
      process.exitCode = 1
    } else {
      console.log(`issue-matrix: every issue cell has per-PR evidence; ${report.counts.na} N/A cell(s) declared; document current`)
    }
  }
  if (outIndex === -1 && !json && !check) console.log(`issue-matrix: cells=${report.rows.length} gaps=${report.gaps.length}`)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()