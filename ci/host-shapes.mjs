// One host probe, both shapes, at the same time.
//
// `tests/host-materialize.mjs` (and `tests/host-declare.mjs`) boots the plugin twice: the session tier
// and, with `--pty`, the host PTY tier. The two boots share nothing but the committed `lib/` — each
// process sets its own DSH_HOME to its own temp tree — so running them one after the other spent
// ~7.8 s + ~7.9 s of wall clock where the machine was idle. This runs the pair concurrently and keeps
// every line of both outputs, grouped, so a failure still names its shape.
//
//   node ci/host-shapes.mjs tests/host-materialize.mjs
//   node ci/host-shapes.mjs tests/host-declare.mjs
//
// The probe path stays in the argv (rather than a group name) so the probe registry can see that the
// bucket still runs the file it claims.
import { spawn } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PROBES = ['tests/host-materialize.mjs', 'tests/host-declare.mjs']

function run (argv) {
  return new Promise(resolveRun => {
    const child = spawn(process.execPath, argv, {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 300_000,
    })
    let output = ''
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { output += chunk })
    child.on('error', error => resolveRun({ argv, code: 1, output: `${output}${error.message}` }))
    child.on('close', (code, signal) => resolveRun({ argv, code: code ?? 1, signal, output }))
  })
}

const probe = process.argv[2]
if (!PROBES.includes(probe)) {
  console.error(`host-shapes: expected one of ${PROBES.join(' or ')}, got ${JSON.stringify(probe)}`)
  process.exitCode = 2
} else {
  const results = await Promise.all([run([probe]), run([probe, '--pty'])])
  for (const result of results) {
    console.log(`::group::${result.argv.join(' ')}`)
    process.stdout.write(result.output.endsWith('\n') ? result.output : `${result.output}\n`)
    console.log('::endgroup::')
    if (result.code !== 0) {
      console.error(`host-shapes: ${result.argv.join(' ')} exited ${result.code}${result.signal === undefined ? '' : ` (${result.signal})`}`)
      process.exitCode = 1
    }
  }
  if (process.exitCode === undefined) console.log(`host-shapes (${probe}): both shapes passed`)
}