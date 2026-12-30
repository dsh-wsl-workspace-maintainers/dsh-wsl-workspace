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
import { CATALOG } from '../tests/replay/defects.mjs'

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const ROOT = process.env.DSH_DRILL_ROOT ?? REPO_ROOT
// Probes and reports always come from this suite's own checkout, never from the
// disposable product copy pointed to by DSH_DRILL_ROOT.
const PROBES = join(REPO_ROOT, 'acceptance', 'probes')
const RESULTS = join(REPO_ROOT, 'acceptance', 'results')
const ONLY = process.argv.find(a => a.startsWith('--only='))?.slice(7)?.split(',')
const ORIGINAL_HASHES = libHashes(ROOT)

let cachedDecoder = null
function resolveCopyFile(file) {
  if (file !== 'lib/@utf16-decoder') return file
  if (cachedDecoder === null) {
    // Hashed chunk names change on any shared-module edit; locate the decoder by content.
    const decoderName = readdirSync(join(ROOT, 'lib')).find(name =>
      /^wsl-[A-Za-z0-9_-]+\.js$/.test(name)
      && readFileSync(join(ROOT, 'lib', name), 'utf8').includes('function looksUtf16Le(buffer)'))
    if (!decoderName) throw new Error('decoder chunk not found in lib/')
    cachedDecoder = `lib/${decoderName}`
  }
  return cachedDecoder
}
// All acceptance calibration arms come from the single defect catalog. Each row still carries its
// historical D1..D8 id (`drillId`) so `run-drills.ps1`, release readings and `--only=D1` stay stable,
// plus `unitId`/`variantId` linking back to the catalog entry and variant it belongs to.
const DRILLS = CATALOG.flatMap(unit => unit.variants
  .filter(variant => variant.drill?.bucket === 'acceptance')
  .map(variant => {
    const spec = variant.drill
    const resolveList = list => (list ?? []).map(p => ({ ...p, file: resolveCopyFile(p.file) }))
    return {
      id: spec.drillId,
      unitId: unit.id,
      variantId: variant.id,
      mechanism: spec.mechanism,
      name: spec.name,
      probe: spec.probe,
      mode: spec.mode,
      patches: resolveList(spec.patches),
      ...(spec.defectPatches ? { defectPatches: resolveList(spec.defectPatches) } : {}),
    }
  }))
  .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
if (new Set(DRILLS.map(d => d.id)).size !== DRILLS.length) throw new Error('duplicate drillId in unified catalog')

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
  if (ONLY && !ONLY.includes(drill.id) && !ONLY.includes(drill.unitId)) continue
  const row = { id: drill.id, unitId: drill.unitId, variantId: drill.variantId, mechanism: drill.mechanism, name: drill.name, probe: drill.probe, verdict: 'SKIP', readings: {} }

  if (drill.mode === 'host') {
    const d8From = process.argv.find(a => a.startsWith('--d8-from='))?.slice('--d8-from='.length)
    if (d8From) {
      const arm = JSON.parse(readFileSync(d8From, 'utf8'))
      row.readings.baseline = arm.baseline ?? null
      row.readings.mutated = arm.mutated ?? null
      row.readings.restored = arm.restored ?? null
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
      }, 630_000)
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
    row.readings.restored = arm.json?.restored ?? null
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
