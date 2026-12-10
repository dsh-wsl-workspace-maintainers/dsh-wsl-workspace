/**
 * The install face: what a profile gets when this package is mounted, and what an upgrade can lose.
 *
 * Pure: it reads the committed package manifest, the bundle patch, and the export map, then proves
 * the profile-resolution shape with a junction in a temp directory. No host, no npm, no network.
 *
 * Usage: node probes/install-surface.mjs
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

// 1. The published `files` list must carry everything a profile runs, and nothing it cannot load.
// #83/#95 class: a release that drops one lib entry (the image tool, the shell) still "has lib/".
const required = ['lib/index.js', 'lib/client.js', 'lib/wsl-image-tool.js', 'lib/shell.js', 'cordis.patch.yml']
const files = Array.isArray(manifest.files) ? manifest.files : []
// `files` may name a directory (`lib`) instead of each member; that covers every path under it.
const covered = entry => files.some(item => entry === item || entry.startsWith(`${item}/`))
const missing = required.filter(entry => !covered(entry))
const absentOnDisk = required.filter(entry => !existsSync(join(ROOT, entry)))
say('packed-files', { ok: missing.length === 0 && absentOnDisk.length === 0, missing, absentOnDisk })

// 2. The bundle patch is what inserts the host row. Exactly one row, with the id the profile expects.
const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
const rows = [...patch.matchAll(/^\s*-\s*id:\s*(\S+)\s*$/gm)].map(match => match[1])
say('bundle-mount', { ok: rows.length === 1 && rows[0] === 'wsl-workspace', rows })

// 3. Every export a consumer (or the client registry) names must exist on disk.
const exportTargets = Object.entries(manifest.exports ?? {}).map(([key, value]) => [key, typeof value === 'string' ? value : value?.default])
const missingExports = exportTargets.filter(([, target]) => typeof target === 'string' && !existsSync(join(ROOT, target))).map(([key]) => key)
say('exports', { ok: missingExports.length === 0 && existsSync(join(ROOT, manifest.main ?? '')), missingExports })

// 4. The profile shape: a junction in `node_modules` is how this machine (and a pnpm link profile)
//    resolves the package. `require.resolve` through it must land back on this tree.
const scratch = mkdtempSync(join(tmpdir(), 'dsh-install-probe-'))
let junction = { ok: false }
try {
  const profile = join(scratch, 'profile')
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  symlinkSync(ROOT, join(profile, 'node_modules', 'dsh-wsl-workspace'), 'junction')
  const require = createRequire(join(profile, 'index.js'))
  const resolved = require.resolve('dsh-wsl-workspace/package.json')
  const resolvedManifest = JSON.parse(readFileSync(resolved, 'utf8'))
  junction = {
    ok: resolvedManifest.name === manifest.name && resolvedManifest.version === manifest.version,
    version: resolvedManifest.version,
    sameTree: realpathSync(join(ROOT, 'package.json')) === realpathSync(resolved),
  }
} catch (error) {
  junction = { ok: false, reason: String(error.message).slice(0, 120) }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
say('profile-junction', junction)

// 5. #95: the committed bundle must carry the source's decision constants, not yesterday's. This is
//    not a rebuild (CI owns that); it is the cheap check that a hand-edited `lib/` or a stale build
//    cannot ship a different persona/gate/catalog budget than the source it claims to be.
const sourceText = file => readFileSync(join(ROOT, 'src', 'host', file), 'utf8')
const libText = readFileSync(join(ROOT, 'lib', 'index.js'), 'utf8')
const personaAppend = /const PERSONA_APPEND = '([^']*)'/.exec(sourceText('variants.ts'))?.[1] ?? ''
const gateRelease = /export const SUBAGENT_GATE_RELEASE = '([^']*)'/.exec(sourceText('variants.ts'))?.[1] ?? ''
const visitedCap = /const MAX_VISITED_DIRECTORIES = (\d+)/.exec(sourceText('wsl-skills.ts'))?.[1] ?? ''
const truncationWarn = /console\.warn\(`(dsh-wsl-workspace: WSL skill catalog truncated[^`$]*)/.exec(sourceText('wsl-skills.ts'))?.[1] ?? ''
const syncPairs = {
  'persona-append': personaAppend !== '' && libText.includes(personaAppend),
  'gate-release': gateRelease !== '' && libText.includes(gateRelease),
  'visited-cap': visitedCap !== '' && libText.includes(`MAX_VISITED_DIRECTORIES = ${visitedCap}`),
  'truncation-warn': truncationWarn !== '' && libText.includes(truncationWarn),
  'archive-fs': libText.includes('archiveFs'),
}
say('lib-source-sync', { pairs: syncPairs, ok: Object.values(syncPairs).every(Boolean) })