/**
 * L0 artifact identity gate (non-behavioural): working-tree lib == rebuild == tarball,
 * plus a clean install of that tarball. Packaging runs inside a disposable copy so a
 * prepack `clean` can never disturb parallel readers or the maintainer's worktree.
 * In CI, `node scripts/verify-lib-sync.mjs --check-only` additionally proves lib == HEAD.
 * Usage: node acceptance/run-l0.mjs
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SUITE_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = process.env.DSH_DRILL_ROOT ?? dirname(SUITE_DIR)

function libHashes(root) {
  const dir = join(root, 'lib')
  const out = {}
  for (const name of readdirSync(dir).filter(n => n.endsWith('.js') || n.endsWith('.js.map')).sort()) {
    out[name] = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')
  }
  return out
}

function run(id, argv, cwd) {
  const started = Date.now()
  const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: 'utf8', windowsHide: true, timeout: 600_000 })
  const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim()
  const row = { id, ok: r.status === 0, status: r.status, ms: Date.now() - started, tail: output.split('\n').slice(-4).join(' | ') }
  console.log(`${row.ok ? 'GREEN' : 'RED  '} | ${id} | ${row.ms}ms | ${row.tail}`)
  return row
}

const before = JSON.stringify(libHashes(ROOT))
const scratch = mkdtempSync(join(tmpdir(), 'dsh-l0-tree-'))
const copy = join(scratch, 'repo')
const results = []
try {
  const skip = new Set(['.git', 'node_modules', '.agents', 'results'])
  cpSync(ROOT, copy, {
    recursive: true,
    filter: src => !skip.has(src.slice(ROOT.length + 1).split(/[\\/]/)[0]),
  })
  symlinkSync(join(ROOT, 'node_modules'), join(copy, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  results.push(run('L0-LIB-CONTRACT', [process.execPath, 'scripts/verify-lib.mjs'], copy))
  results.push(run('L0-THREE-WAY-PACK-HASH', [process.execPath, 'scripts/verify-artifact-identity.mjs'], copy))
  results.push(run('L0-CLEAN-INSTALL', [process.execPath, 'scripts/verify-install.mjs'], copy))
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
const unchanged = JSON.stringify(libHashes(ROOT)) === before
results.push({ id: 'L0-WORKTREE-UNTOUCHED', ok: unchanged, status: unchanged ? 0 : 1, ms: 0, tail: `worktree lib byte identity = ${unchanged}` })
console.log(`${unchanged ? 'GREEN' : 'RED  '} | L0-WORKTREE-UNTOUCHED`)

const outdir = join(SUITE_DIR, 'results')
mkdirSync(outdir, { recursive: true })
const report = join(outdir, `l0-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
writeFileSync(report, JSON.stringify({ at: new Date().toISOString(), layer: 'L0', results }, null, 2))
const green = results.filter(r => r.ok).length
console.log(`L0: ${green}/${results.length} green; report: ${report}`)
process.exit(green === results.length ? 0 : 1)
