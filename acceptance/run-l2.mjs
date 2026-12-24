/**
 * L2 gate (real WSL boundary, no host): P1–P8.
 * Independent oracle per probe; a RED reading is a real defect, never silently skipped.
 * Usage: node acceptance/run-l2.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SUITE_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = process.env.DSH_DRILL_ROOT ?? dirname(SUITE_DIR)
const PROBES = [
  ['P1-ARGV-EXIT', 'p1-argv-exit.mjs'],
  ['P2-ENCODING', 'p2-encoding.mjs'],
  ['P2B-UTF8-ENV', 'p2b-utf8-env.mjs'],
  ['P3-TRUNCATION', 'p3-truncation.mjs'],
  ['P4-STDIN', 'p4-stdin.mjs'],
  ['P5-CWD', 'p5-cwd.mjs'],
  ['P6-TERMINATION', 'p6-termination.mjs'],
  ['P7-CLEANUP', 'p7-cleanup.mjs'],
  ['P8-ISOLATION', 'p8-isolation.mjs'],
  ['P17-PTY-RELAY', 'p17-pty-relay.mjs'],
]

function run(id, file) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [join(SUITE_DIR, 'probes', file)], {
      env: { ...process.env, DSH_DRILL_ROOT: ROOT },
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const out = []; const err = []
    const timer = setTimeout(() => {
      if (process.platform === 'win32') spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      else child.kill('SIGKILL')
    }, 120_000)
    child.stdout.on('data', c => out.push(c))
    child.stderr.on('data', c => err.push(c))
    child.on('close', code => {
      clearTimeout(timer)
      const lines = Buffer.concat(out).toString('utf8').trim().split('\n').filter(Boolean)
      let reading = null
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try { reading = JSON.parse(lines[i]); break } catch { /* scan */ }
      }
      resolve({ id, file, code, ok: reading?.ok === true && reading?.skipped !== true && code === 0, reading, stderr: Buffer.concat(err).toString('utf8').slice(0, 300) })
    })
  })
}

const results = []
for (const [id, file] of PROBES) {
  const r = await run(id, file)
  results.push(r)
  console.log(`${r.ok ? 'GREEN' : 'RED  '} | ${id} | ${r.ok ? JSON.stringify(r.reading.reading) : (r.reading?.error ?? r.stderr)}`)
}
const outdir = join(SUITE_DIR, 'results')
mkdirSync(outdir, { recursive: true })
const report = join(outdir, `l2-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
writeFileSync(report, JSON.stringify({ at: new Date().toISOString(), layer: 'L2', results }, null, 2))
const green = results.filter(r => r.ok).length
console.log(`\nL2: ${green}/${results.length} green; report: ${report}`)
process.exit(green === results.length ? 0 : 1)
