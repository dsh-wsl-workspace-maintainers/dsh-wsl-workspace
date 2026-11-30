// The unit bucket: one test runner plus four static gate scripts, started together.
//
// The gates all read the tree and none writes it, so running them after the test files spent ~0.4 s of
// wall clock on readers that could not affect the tests. Both halves are named in the plan's argv (the
// test files after `--test`, the gates after `--gates`) so the reachability registry still sees every
// file this bucket runs.
//
//   node ci/unit-bucket.mjs --gates scripts/check-doc-paths.mjs … \
//     -- node --experimental-strip-types --test-concurrency=18 --test tests/… tests/…
import { spawn } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const GATE_FLAGS = new Map([
  ['scripts/check-doc-paths.mjs', []],
  ['scripts/check-discoverability.mjs', []],
  ['scripts/risk-map.mjs', ['--check']],
  ['ci/issue-matrix.mjs', ['--check']],
])

function run (label, argv) {
  return new Promise(resolveRun => {
    const child = spawn(process.execPath, argv, {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 900_000,
    })
    let output = ''
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { output += chunk })
    child.on('error', error => resolveRun({ label, code: 1, output: `${output}${error.message}` }))
    child.on('close', (code, signal) => resolveRun({ label, code: code ?? 1, signal, output }))
  })
}

const separator = process.argv.indexOf('--')
const head = separator === -1 ? process.argv.slice(2) : process.argv.slice(2, separator)
const tail = separator === -1 ? [] : process.argv.slice(separator + 1)
const gates = head[0] === '--gates' ? head.slice(1) : []
const unknown = gates.filter(script => !GATE_FLAGS.has(script))

if (tail[0] !== 'node' || gates.length === 0 || unknown.length > 0) {
  console.error(`unit-bucket: expected --gates <${[...GATE_FLAGS.keys()].join('|')}> -- node <test argv>; got ${JSON.stringify(process.argv.slice(2))}`)
  process.exitCode = 2
} else {
  const results = await Promise.all([
    run('tests', tail.slice(1)),
    ...gates.map(script => run(script, [script, ...GATE_FLAGS.get(script)])),
  ])
  for (const result of results) {
    console.log(`::group::${result.label}`)
    process.stdout.write(result.output.endsWith('\n') ? result.output : `${result.output}\n`)
    console.log('::endgroup::')
    if (result.code !== 0) {
      console.error(`unit-bucket: ${result.label} exited ${result.code}${result.signal === undefined ? '' : ` (${result.signal})`}`)
      process.exitCode = 1
    }
  }
  if (process.exitCode === undefined) console.log('unit-bucket: tests and gates passed')
}