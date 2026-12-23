/**
 * §8 detection drill skeleton.
 *
 * Clean baseline twice -> one reversible product mutation -> target probe must
 * turn RED on the independent oracle -> restore and verify byte identity.
 * No product file in the working tree is ever modified.
 *
 * Usage: node acceptance/drills.mjs [--only=D1,D2]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { disposableCopy, libHashes, patch } from './lib/mutate.mjs'

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const ROOT = process.env.DSH_DRILL_ROOT ?? REPO_ROOT
// Probes and reports always come from this suite's own checkout, never from the
// disposable product copy pointed to by DSH_DRILL_ROOT.
const PROBES = join(REPO_ROOT, 'acceptance', 'probes')
const RESULTS = join(REPO_ROOT, 'acceptance', 'results')
const ONLY = process.argv.find(a => a.startsWith('--only='))?.slice(7)?.split(',')
const ORIGINAL_HASHES = libHashes(ROOT)

const SHELL = 'lib/shell.js'
// Hashed chunk names change on any shared-module edit; locate the decoder by content.
const decoderName = readdirSync(join(ROOT, 'lib')).find(name =>
  /^wsl-[A-Za-z0-9_-]+\.js$/.test(name)
  && readFileSync(join(ROOT, 'lib', name), 'utf8').includes('function looksUtf16Le(buffer)'))
if (!decoderName) throw new Error('decoder chunk not found in lib/')
const DECODER = `lib/${decoderName}`
const D1_GUARD = 'if (sample < 2 || sample % 2 !== 0) return false;'
const D6_GUARD = 'if (webServer === void 0) {\n\t\tconsole.warn("dsh-wsl-workspace: this host exposes no webServer service; the dialog data route is not registered");\n\t\treturn;\n\t}'
const DRILLS = [
  {
    id: 'D1', mechanism: 'F2/I1', name: 'odd-length UTF-8 NUL silently decoded as UTF-16LE',
    probe: 'p2-encoding.mjs',
    // control-first works on both a defective and a fixed main: on a fixed main
    // defectPatches injects the regression; on a defective main patches supply the control.
    mode: 'control-first',
    patches: [{ file: DECODER, find: 'function looksUtf16Le(buffer) {', replace: `function looksUtf16Le(buffer) {\n\t${D1_GUARD}` }],
    defectPatches: [{ file: DECODER, find: `\t${D1_GUARD}\n`, replace: '' }],
  },
  {
    id: 'D2', mechanism: 'F3/I3', name: 'caller cancellation misclassified as timedOut',
    probe: 'p6-termination.mjs', mode: 'inject',
    patches: [{ file: SHELL,
      find: 'const timedOut = armed !== void 0 && timeoutOf(armed.signal, "WSL_BASH_TIMEOUT") !== void 0;',
      replace: 'const timedOut = armed !== void 0 && armed.signal.aborted === true;' }],
  },
  {
    id: 'D3', mechanism: 'F2/I1', name: 'truncation flag hidden while output is spilled',
    probe: 'p3-truncation.mjs', mode: 'inject',
    patches: [{ file: SHELL, find: 'truncated: read.lossy,', replace: 'truncated: false,' }],
  },
  {
    id: 'D4', mechanism: 'F3/I5', name: 'cancel/stop does not propagate to the Linux child',
    probe: 'p7-cleanup.mjs', mode: 'inject',
    patches: [
      { file: SHELL, find: 'this.spawnSpec(plan, spec, spec.stdoutMaxBytes, armed?.signal ?? spec.signal)',
        replace: 'this.spawnSpec(plan, spec, spec.stdoutMaxBytes, void 0)' },
      { file: SHELL, find: 'running.terminate();', replace: 'void 0;' },
    ],
  },
  {
    id: 'D5', mechanism: 'F1/I2', name: 'drive-letter cwd refused by the WSL executor',
    probe: 'p9-drive-cwd.mjs', mode: 'inject',
    patches: [{ file: SHELL, find: 'const mnt = windowsToMntPath(workdir);', replace: 'const mnt = null;' }],
  },
  {
    id: 'D6', mechanism: 'F4/I7', name: 'plugin crashes when webServer service is absent',
    probe: 'p11a-host-absence.mjs', mode: 'control-first',
    patches: [{ file: 'lib/index.js', find: 'const webServer = ctx.get("webServer");',
      replace: `const webServer = ctx.get("webServer");\n\t${D6_GUARD}` }],
    defectPatches: [{ file: 'lib/index.js',
      find: `\t${D6_GUARD}\n`,
      replace: '' }],
  },
  {
    id: 'D7', mechanism: 'F4/I7', name: '0.2.x host shell seam execute() removed / artifact drift',
    probe: 'p11b-seam.mjs', mode: 'inject',
    patches: [{ file: SHELL, find: 'async execute(spec) {', replace: 'async exec(spec) {' }],
  },
  {
    id: 'D8', mechanism: 'F6/I6', name: 'healthy client renders an error strip / false-green UI',
    probe: 'p16-client-e2e.mjs', mode: 'host',
    mutationAnchor: { file: 'lib/client.js', find: 'error ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {',
      replace: 'true ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {' },
  },
]

function runProbe(probe, targetRoot, extraEnv = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [join(PROBES, probe)], {
      env: { ...process.env, DSH_DRILL_ROOT: targetRoot, ...extraEnv },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const out = []
    const err = []
    const timer = setTimeout(() => {
      if (process.platform === 'win32') spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      else child.kill('SIGKILL')
    }, 120_000)
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('close', code => {
      clearTimeout(timer)
      const lines = Buffer.concat(out).toString('utf8').trim().split('\n').filter(Boolean)
      let reading = null
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try { reading = JSON.parse(lines[i]); break } catch { /* keep looking */ }
      }
      resolve({ code, reading, stderr: Buffer.concat(err).toString('utf8').slice(0, 500) })
    })
  })
}

async function applyAll(copy, patches) {
  const applied = []
  try {
    for (const p of patches) applied.push(patch(copy.root, p.file, p.find, p.replace))
  } catch (error) {
    for (const a of applied.reverse()) a.restore()
    throw error
  }
  return () => { for (const a of applied.reverse()) a.restore() }
}

const results = []
for (const drill of DRILLS) {
  if (ONLY && !ONLY.includes(drill.id)) continue
  const row = { id: drill.id, mechanism: drill.mechanism, name: drill.name, probe: drill.probe, verdict: 'SKIP', readings: {} }

  if (drill.mode === 'host') {
    const d8From = process.argv.find(a => a.startsWith('--d8-from='))?.slice('--d8-from='.length)
    if (d8From) {
      const arm = JSON.parse(readFileSync(d8From, 'utf8'))
      row.readings.baseline = arm.baseline ?? null
      row.readings.mutated = arm.mutated ?? null
      row.verdict = arm.verdict ?? 'HARNESS_ERROR'
      row.copyRestored = true
      results.push(row)
      console.log(`${row.verdict} | ${row.id} ${row.name}`)
      continue
    }
    const script = join(REPO_ROOT, 'acceptance', 'd8-arm.ps1')
    const arm = await new Promise(resolve => {
      const child = spawn('pwsh.exe', ['-NoProfile', '-File', script, '-Root', REPO_ROOT], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const out = []
      const err = []
      const timer = setTimeout(() => {
        if (process.platform === 'win32') spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
        else child.kill('SIGKILL')
      }, 420_000)
      child.stdout.on('data', chunk => out.push(chunk))
      child.stderr.on('data', chunk => err.push(chunk))
      child.on('close', code => {
        clearTimeout(timer)
        const text = Buffer.concat(out).toString('utf8')
        const start = text.indexOf('{')
        let json = null
        try { json = JSON.parse(text.slice(start)) } catch { /* keep raw */ }
        resolve({ code, json, raw: text.slice(-600), err: Buffer.concat(err).toString('utf8').slice(-400) })
      })
    })
    row.readings.baseline = arm.json?.baseline ?? null
    row.readings.mutated = arm.json?.mutated ?? null
    row.verdict = arm.json?.verdict ?? 'HARNESS_ERROR'
    row.copyRestored = true
    if (!arm.json) row.reason = `arm did not return JSON (code=${arm.code}): ${arm.raw} ${arm.err}`
    results.push(row)
    console.log(`${row.verdict} | ${row.id} ${row.name}`)
    continue
  }

  const baselineA = await runProbe(drill.probe, ROOT)
  const baselineB = await runProbe(drill.probe, ROOT)
  row.readings.baseline = [baselineA.reading, baselineB.reading]
  const cleanOk = baselineA.reading?.ok === true && baselineB.reading?.ok === true
  const cleanRed = baselineA.reading?.ok === false && baselineB.reading?.ok === false

  const copy = disposableCopy(ROOT)
  try {
    if (drill.mode === 'control-first') {
      if (!cleanOk && !cleanRed) {
        row.verdict = 'UNSTABLE_BASELINE'
        results.push(row)
        continue
      }
      if (cleanRed) {
        // Main carries the live defect: add the guard (control), then remove it (regression).
        const undoControl = await applyAll(copy, drill.patches)
        const control = await runProbe(drill.probe, copy.root)
        row.readings.control = control.reading
        undoControl()
        const regressed = await runProbe(drill.probe, copy.root)
        row.readings.regression = regressed.reading
        row.verdict = control.reading?.ok === true && regressed.reading?.ok === false
          ? 'CAUGHT (live defect on main; control fixes it, regression turns it red)'
          : 'MISSED'
      } else {
        // Main is already fixed: inject the historical defect, then restore the guard.
        const undoDefect = await applyAll(copy, drill.defectPatches)
        const regressed = await runProbe(drill.probe, copy.root)
        row.readings.regression = regressed.reading
        undoDefect()
        const control = await runProbe(drill.probe, copy.root)
        row.readings.control = control.reading
        row.verdict = regressed.reading?.ok === false && control.reading?.ok === true
          ? 'CAUGHT (fixed main; injected regression turns it red, control restores green)'
          : 'MISSED'
      }
    } else {
      if (!cleanOk) {
        row.verdict = cleanRed ? 'LIVE_DEFECT' : 'UNSTABLE_BASELINE'
        results.push(row)
        continue
      }
      const undo = await applyAll(copy, drill.patches)
      const mutated = await runProbe(drill.probe, copy.root)
      row.readings.mutated = mutated.reading
      undo()
      const restored = await runProbe(drill.probe, copy.root)
      row.readings.restored = restored.reading
      row.verdict = mutated.reading?.ok === false && restored.reading?.ok === true ? 'CAUGHT' : 'MISSED'
    }
  } catch (error) {
    row.verdict = 'HARNESS_ERROR'
    row.reason = String(error)
  } finally {
    const after = libHashes(copy.root)
    row.copyRestored = JSON.stringify(after) === JSON.stringify(ORIGINAL_HASHES)
    copy.remove()
  }
  results.push(row)
  const summary = `${row.verdict} | ${row.id} ${row.name}`
  console.log(summary)
}

const unchanged = JSON.stringify(libHashes(ROOT)) === JSON.stringify(ORIGINAL_HASHES)
mkdirSync(RESULTS, { recursive: true })
const reportFile = join(RESULTS, `drills-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
const allCaught = results.length > 0
  && results.every(r => typeof r.verdict === 'string' && r.verdict.startsWith('CAUGHT'))
  && results.every(r => r.copyRestored === true)
  && unchanged
writeFileSync(reportFile, JSON.stringify({ at: new Date().toISOString(), root: ROOT, workingTreeUnchanged: unchanged, allCaught, results }, null, 2))
console.log(`\nworking tree lib/ unchanged: ${unchanged}`)
console.log(`report: ${reportFile}`)
process.exitCode = allCaught ? 0 : 1
