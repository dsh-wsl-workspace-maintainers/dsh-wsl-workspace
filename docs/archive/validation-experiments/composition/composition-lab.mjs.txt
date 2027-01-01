// Composition mutants: every edit is locally reasonable, only the combination is wrong.
//
// This is not the replay corpus (historical defects) and not the mutation sweep (operators on the
// product). It is a small lab for the hardest fault class: each side satisfies its own contract, and
// the wrongness lives in the assumption between them. A gate that catches these is measuring the seam,
// not the symbol table.
//
//   node ci/composition-lab.mjs            # report
//   node ci/composition-lab.mjs --strict   # exit 1 when a mutant survives
//
// Needs a clean tree (it plants and reverts, like the mutation engine) and the same local setup as the
// other ci runners: Windows + WSL are NOT needed here — the gates are the src-reading ones.
import { assertCleanTree, plant, revert, runGate } from '../scripts/mutation-engine.mjs'

/** The gates consulted per mutant, in order. All read `src/` through --experimental-strip-types. */
const GATES = ['unit', 'capabilities', 'node']

const MUTANTS = [
  {
    id: 'body-char-count',
    seam: 'S-HOST/request-body × UTF-8 transport',
    why: 'the route reader counts the body it parsed (a character count) while the ceiling is documented in bytes',
    // Locally right: JSON is text, so counting its characters is a defensible reader. Wrong across the
    // seam: the transport's allowance is bytes, and a CJK body under 1 MiB characters is over 1 MiB bytes.
    file: 'src/shared/route-body.ts',
    find: '    size += buffer.length\n',
    replace: "    size += buffer.toString('utf8').length\n",
    expect: "the 1 MiB test builds an ASCII body, where length == bytes; a multi-byte body over the byte cap is accepted",
  },
  {
    id: 'stdin-mime-wrap',
    seam: 'S-PROTOCOL/stdin-frame × base64 formatting',
    why: 'the encoder wraps base64 at 76 characters (RFC 2045 formatting) while the frame contract is one line',
    // Locally right: 76-column base64 is the standard MIME spelling. Wrong across the seam: this frame is
    // a single line piped to `bash`, so a wrapped stdin payload splits the record and the next line runs.
    file: 'src/host/wsl-bash-protocol.ts',
    find: '  const stdinPayload = stdin === undefined ? undefined : encodePayload(stdin)\n',
    replace: "  const stdinPayload = stdin === undefined ? undefined : encodePayload(stdin).replace(/(.{76})/g, '$1\\n')\n",
    expect: 'the stdin tests feed 6-11 bytes (no wrap); a 58+ byte stdin is where the line splits',
  },
  {
    id: 'grep-line-framing',
    seam: 'S-SEARCH/parse-nul × newline-safe paths',
    why: 'the parser reads the producer output line by line (the usual text framing) while the producer frames by NUL',
    // Locally right: a records-per-line reader is the default way to read command output. Wrong across
    // the seam: the producer chose NUL framing precisely so a path containing a newline survives.
    file: 'src/host/wsl-search.ts',
    find: "  const segments = stdout.toString('utf8').split('\\u0000')\n",
    replace: "  const segments = stdout.toString('utf8').split('\\n')\n",
    expect: 'a framing test pins a path with a newline, so the node gate should redden',
  },
]

function tail (output, lines = 2) {
  return String(output ?? '').trimEnd().split(/\r?\n/).slice(-lines).join(' | ').slice(0, 180)
}

assertCleanTree('composition-lab')
const rows = []
for (const mutant of MUTANTS) {
  let applied = 0
  try {
    applied = plant(mutant)
  } catch (error) {
    rows.push({ ...mutant, verdict: 'HARNESS-ERROR', caughtBy: null, evidence: String(error?.message ?? error) })
    continue
  }
  if (applied !== 1) {
    rows.push({ ...mutant, verdict: 'STALE/AMBIGUOUS', caughtBy: null, evidence: `plant matched ${applied} spot(s)` })
    continue
  }
  let caughtBy = null
  let evidence = ''
  try {
    for (const gate of GATES) {
      const run = runGate(gate)
      if (!run.ok) {
        caughtBy = gate
        evidence = tail(run.output)
        break
      }
    }
  } finally {
    revert(mutant.file)
  }
  rows.push({
    ...mutant,
    verdict: caughtBy === null ? 'MISS' : 'CAUGHT',
    caughtBy,
    evidence: caughtBy === null ? mutant.expect : evidence,
  })
}

const width = rows.reduce((max, row) => Math.max(max, row.id.length), 8)
console.log(`${'MUTANT'.padEnd(width)} ${'SEAM'.padEnd(44)} VERDICT  GATE`)
for (const row of rows) {
  console.log(`${row.id.padEnd(width)} ${row.seam.padEnd(44)} ${row.verdict.padEnd(8)} ${row.caughtBy ?? '—'}`)
  console.log(`  why it is locally right: ${row.why}`)
  console.log(`  ${row.verdict === 'MISS' ? 'why it survived: ' : 'reddened: '}${row.evidence}`)
}
const missed = rows.filter(row => row.verdict === 'MISS')
const caught = rows.filter(row => row.verdict === 'CAUGHT')
console.log(`\ncomposition-lab: ${caught.length} caught, ${missed.length} survived (${rows.length} mutants)`)
if (missed.length > 0) {
  console.log('composition-lab: survivors name assertions the apparatus does not have yet — a MISS is a finding about the instrument, not a pass')
}
if (process.argv.includes('--json')) {
  const { writeFileSync, mkdirSync } = await import('node:fs')
  const { resolve, dirname } = await import('node:path')
  const target = resolve(process.argv[process.argv.indexOf('--json') + 1] ?? 'composition-lab.json')
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, `${JSON.stringify({ rows }, null, 2)}\n`, 'utf8')
  console.log(`composition-lab: wrote ${target}`)
}
if (process.argv.includes('--strict') && missed.length > 0) process.exitCode = 1