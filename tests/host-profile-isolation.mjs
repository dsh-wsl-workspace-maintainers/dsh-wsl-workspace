// #47: a desktop profile may see neither the host's asar packages nor a
// compatible hoisted js-yaml. Copy the package and lib into each arm: a link
// would realpath the plugin back into this checkout and invalidate the test.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checks } from './support/checks.mjs'
import { already, boot, declarations, variantPath, waitFor, write } from './support/plugin-host.mjs'
import {
  compose, dataExport, dataPreset, fs, minimalPreset, pty, pwsh, skill, source, standardPersona, winDisabled,
} from './support/preset-source.ts'

const NAME = 'HOST PROFILE ISOLATION'
const isWin = process.platform === 'win32'
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const depsModules = join(repoRoot, 'ci', 'deps', 'node_modules')
const conflictModules = join(repoRoot, 'ci', 'deps-conflict', 'node_modules')
const report = checks(NAME)
const { check } = report
// A healthy Windows boot can report that no subprocess service was available.
const BOOT_DIAGNOSTIC = /^dsh-wsl-workspace: persistent shell: session probe skipped/
const failuresIn = (captured) => captured.filter(line => !BOOT_DIAGNOSTIC.test(line))
const STANDARD_SRC = compose(standardPersona, pwsh + winDisabled, fs, skill, dataExport + winDisabled)
const SOURCES = {
  standard: source('Standard mode', 1, STANDARD_SRC),
  minimal: source('极简模式', 3, minimalPreset(pty)),
  data: dataPreset,
}

// Static dependencies including Cordis proxy symbols (#142) and the terminal
// service base class must resolve before generation can even be exercised.
const HOST_PACKAGES = [
  'cordis', 'schemastery', 'dsh-shell', 'dsh-timeout', 'dsh-fs', 'dsh-fs-local',
  'dsh-sandbox', 'dsh-tools', 'dsh-tool-fs-search', 'dsh-terminal', 'dsh-terminal-bash',
]
const INCLUDE_NAME = 'cordis-plugin-include'

const versionOf = (dir) => {
  const manifest = join(dir, 'package.json')
  if (!existsSync(manifest)) return null
  return JSON.parse(readFileSync(manifest, 'utf8')).version
}

const YAML4_DIR = join(depsModules, 'js-yaml')
const YAML5_DIR = join(conflictModules, 'js-yaml')
const YAML4 = versionOf(YAML4_DIR)
const YAML5 = versionOf(YAML5_DIR)
if (YAML4 === null || YAML5 === null) {
  console.error(`${NAME} NOT VERIFIED — this file needs a 4.x copy under ci/deps AND the hostile copy under`
    + ` ci/deps-conflict (measured: ci/deps js-yaml=${YAML4 ?? 'MISSING'}, ci/deps-conflict js-yaml=${YAML5 ?? 'MISSING'})`)
  console.error('  repair direction: run `node ci/install-pinned.mjs`. It refuses rather than skipping, because an')
  console.error('  arm without the hostile major cannot answer the question that arm was built to ask.')
  process.exit(1)
}

// These are the caret ranges the plugin manifest uses. Refuse unknown shapes.
function satisfies(range, version) {
  const want = /^\^(\d+)\.(\d+)\.\d+$/.exec(range)
  if (want === null || version === null) return 'UNKNOWN'
  const [major, minor] = version.split('.').map(Number)
  if (major !== Number(want[1])) return false
  return major > 0 || minor >= Number(want[2])
}

const COPIES = { '4': YAML4_DIR, '5': YAML5_DIR }

// Always unlink each tracked junction before removing a scratch tree. A walk
// through the target would remove the real installed package.
function removeTreeBare(dir) {
  for (const dst of createdLinks.get(dir) ?? []) {
    try { unlinkSync(dst) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  createdLinks.delete(dir)
  rmSync(dir, { recursive: true, force: true })
}

const createdLinks = new Map()
const scratch = []
function temp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  scratch.push(dir)
  return dir
}

function buildArm(spec) {
  const arm = temp(`dsh-wsl-arm${spec.n}-`)
  const links = []
  createdLinks.set(arm, links)
  function link(src, dst) {
    mkdirSync(dirname(dst), { recursive: true })
    symlinkSync(src, dst, isWin ? 'junction' : 'dir')
    links.push(dst)
  }
  const nm = join(arm, 'node_modules')
  const pkgDir = join(nm, 'dsh-wsl-workspace')
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(join(arm, 'package.json'), JSON.stringify({ name: `profile-arm-${spec.n}`, private: true, version: '0.0.0' }, null, 2) + '\n')
  cpSync(join(repoRoot, 'package.json'), join(pkgDir, 'package.json'))
  cpSync(join(repoRoot, 'lib'), join(pkgDir, 'lib'), { recursive: true })

  for (const name of HOST_PACKAGES) link(join(depsModules, '@deepseek-ai', name), join(nm, '@deepseek-ai', name))
  if (spec.include) link(join(depsModules, '@deepseek-ai', INCLUDE_NAME), join(nm, '@deepseek-ai', INCLUDE_NAME))
  link(COPIES[spec.hoisted], join(nm, 'js-yaml'))

  // Play installer for the plugin's OWN declared dependencies, reading the copied
  // manifest rather than this file's intentions.
  const copied = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
  for (const [name, range] of Object.entries(copied.dependencies ?? {})) {
    const forced = spec.nested === '5' && name === 'js-yaml' ? YAML5_DIR : null
    const pick = forced ?? Object.values(COPIES).find(dir => satisfies(range, versionOf(dir)) === true)
    if (pick === undefined) {
      console.error(`${NAME} NOT VERIFIED — the manifest declares ${name}@${range} and no local copy satisfies it`
        + ` (4.x=${YAML4}, hostile=${YAML5})`)
      process.exit(1)
    }
    link(pick, join(pkgDir, 'node_modules', name))
  }

  const home = temp(`dsh-wsl-home${spec.n}-`)
  // This sweep runs after generation. A surviving ghost exposes an aborted loop.
  write(variantPath(home, 'wsl-ghost', 'agent.cordis.yml'), '# stale\n')

  return { arm, nm, pkgDir, home, entry: join(pkgDir, 'lib', 'index.js') }
}

// Normalize 8.3 names and compare at path boundaries.
function inside(child, parent) {
  try {
    const root = realpathSync(parent), file = realpathSync(child)
    return file === root || file.startsWith(root + sep)
  } catch { return false }
}

async function runArm(arm, { failFor } = {}) {
  const { apply } = await import(pathToFileURL(arm.entry).href)
  process.env.DSH_HOME = arm.home
  const { registered, agentPresets } = declarations(SOURCES, [already], failFor)
  const captured = []
  const sink = { error: console.error, warn: console.warn }
  console.warn = console.error = (...args) => captured.push(args.map(String).join(' '))
  const started = Date.now()
  let disposers = [], settled
  try {
    const frame = boot(apply, { agentPresets })
    disposers = frame.disposers
    // A failed generation may publish no rows. Wait for 800 ms of quiet
    // after activity on either channel, even if the first event is a warning.
    let seen = -1, quietSince
    settled = await waitFor(() => {
      const total = registered.length + captured.length
      if (total !== seen) {
        seen = total
        quietSince = Date.now()
      }
      return total > 0 && Date.now() - quietSince > 800
    }, 50, 30_000)
  } finally {
    Object.assign(console, sink)
    for (const dispose of disposers) {
      try { await dispose() } catch { /* isolate generation diagnostics */ }
    }
  }
  return {
    registered, captured, timedOut: !settled, elapsed: Date.now() - started,
    staleGone: !existsSync(variantPath(arm.home, 'wsl-ghost')),
  }
}

// Follow Node's ancestor walk as well as import.meta.resolve: the latter
// realpaths junctions and cannot tell which arm supplied the dependency.
function nearestModule(startDir, specifier) {
  let dir = startDir
  const trail = []
  for (;;) {
    const candidate = join(dir, 'node_modules', ...specifier.split('/'))
    trail.push(candidate)
    if (existsSync(join(candidate, 'package.json'))) return { found: candidate, trail }
    const parent = dirname(dir)
    if (parent === dir) return { found: null, trail }
    dir = parent
  }
}

async function esmProbe(arm) {
  const file = join(dirname(arm.entry), 'peer-probe.mjs')
  writeFileSync(file, `
function attempt(specifier) {
  try { return { url: import.meta.resolve(specifier) } }
  catch (error) { return { code: error.code } }
}
export const yaml = attempt('js-yaml')
export const include = attempt('@deepseek-ai/cordis-plugin-include')
`)
  return import(pathToFileURL(file).href)
}

// The pinned Host schema, for the equivalence control. Resolved out of ci/deps by
// absolute path: it is the reference the arms are compared against, never a subject.
const includeManifest = JSON.parse(readFileSync(join(depsModules, '@deepseek-ai', INCLUDE_NAME, 'package.json'), 'utf8'))
const includeEntry = join(depsModules, '@deepseek-ai', INCLUDE_NAME, includeManifest.main ?? 'lib/index.js')
if (!existsSync(includeEntry)) {
  console.error(`${NAME} NOT VERIFIED — the pinned Host schema is not where its own manifest says it is (${includeEntry})`)
  process.exit(1)
}
const hostIncludeModule = await import(pathToFileURL(includeEntry).href)
const hostEntryListSchema = hostIncludeModule.entryListSchema ?? hostIncludeModule.default?.entryListSchema
const hostParseEntryYaml = hostIncludeModule.parseEntryYaml ?? hostIncludeModule.default?.parseEntryYaml
const yaml4Entry = existsSync(join(YAML4_DIR, 'dist', 'js-yaml.mjs'))
  ? join(YAML4_DIR, 'dist', 'js-yaml.mjs')
  : join(YAML4_DIR, 'index.js')
const yaml4 = await import(pathToFileURL(yaml4Entry).href)

// ── the arms ───────────────────────────────────────────────────────────────
const ARMS = [
  { n: 0, include: true, hoisted: '4', title: 'control: the tree today\'s CI links' },
  { n: 1, include: false, hoisted: '4', title: 'defect #1 alone: the Host include package is not on the profile tree' },
  { n: 2, include: true, hoisted: '5', title: 'defect #2 alone: the profile hoists a js-yaml major whose 4.x schema API is gone' },
  { n: 3, include: false, hoisted: '5', title: 'sentinel: the Host include package is absent AND the profile hoists the wrong major' },
  { n: 4, include: true, hoisted: '4', title: 'fault tolerance: one unreadable source must not take the others down' },
  { n: 5, include: true, hoisted: '4', nested: '5', title: 'diagnostic: the plugin\'s own copy is the wrong major — the failure must name it' },
]

const EXPECTED_IDS = 'wsl-data,wsl-minimal,wsl-standard'
// Arm 4 poisons the FIRST source on purpose: with the last one poisoned an aborted
// loop still leaves the earlier registrations behind, and "all or nothing" would
// measure green on the very shape it is supposed to reproduce.
const ARM4_IDS = 'wsl-data,wsl-minimal'

for (const spec of ARMS) {
  const arm = buildArm(spec)
  const armFailuresAt = report.failures
  console.log(`\n=== arm ${spec.n} — ${spec.title} ===`)
  let outcome
  try {
    outcome = await runArm(arm, spec.n === 4 ? { failFor: 'standard' } : {})
  } catch (error) {
    check(false, `arm ${spec.n}: the harness itself ran (measured: ${error.message})`)
    continue
  }

  // ── premise lines: a red here means the fixture broke, not the product
  const realEntry = realpathSync(arm.entry)
  check(inside(realEntry, arm.arm), `P1 arm ${spec.n}: the plugin copy is a real file inside the arm (measured: ${realEntry})`)
  const probed = await esmProbe(arm)
  check(!inside(arm.arm, repoRoot),
    `P2 arm ${spec.n}: the tree is not under the repository, so no walk-up can borrow the CI-linked tree (arm: ${arm.arm})`)
  const yamlWalk = nearestModule(dirname(arm.entry), 'js-yaml')
  check(yamlWalk.found !== null && yamlWalk.found.startsWith(join(arm.nm, '')),
    `P2b arm ${spec.n}: the first js-yaml the ancestor walk meets is inside the arm (measured: ${yamlWalk.found ?? `nothing before the root, trail ${yamlWalk.trail.length}`})`)
  check(typeof probed.yaml.url === 'string' && yamlWalk.found !== null
    && realpathSync(fileURLToPath(probed.yaml.url)).startsWith(realpathSync(yamlWalk.found)),
    `P2c arm ${spec.n}: the ESM loader and this walk agree on which js-yaml the copy stands on (loader answered: ${probed.yaml.url ?? probed.yaml.code})`)
  check(nearestModule(dirname(arm.entry), '@deepseek-ai/schemastery').found !== null,
    `P3 arm ${spec.n}: schemastery resolves from the copy, so a red here is generation and not plugin load`)
  const usedVersion = yamlWalk.found === null ? null : versionOf(yamlWalk.found)
  check(usedVersion === YAML4 || usedVersion === YAML5,
    `P4 arm ${spec.n}: that js-yaml is a real installed release, not a stub (measured: ${usedVersion} at ${yamlWalk.found})`)

  if (!spec.include) {
    check(probed.include.code === 'ERR_MODULE_NOT_FOUND',
      `P5 arm ${spec.n}: the ESM loader really cannot reach the Host include package from the copy (measured: ${probed.include.code ?? probed.include.url})`)
  }
  const declared = Object.keys(JSON.parse(readFileSync(join(arm.pkgDir, 'package.json'), 'utf8')).dependencies ?? {})
  const hasNested = existsSync(join(arm.pkgDir, 'node_modules', 'js-yaml', 'package.json'))
  check(declared.includes('js-yaml') === hasNested,
    `P6 arm ${spec.n}: a nested copy exists exactly when the copied manifest declares one (declared=${declared.includes('js-yaml')}, nested=${hasNested})`)
  check(!outcome.timedOut, `P7 arm ${spec.n}: the frame settled inside the deadline (${outcome.elapsed} ms) — a timeout here is the harness, not the product`)

  // ── outcome lines
  const ids = outcome.registered.map(d => d.id).sort().join(',')
  if (spec.n === 4) {
    check(ids === ARM4_IDS, `A6 one unreadable source does not remove the other variants (registered: ${ids || 'none'})`)
    check(outcome.staleGone, 'A7 …and it does not skip the stale-directory sweep that lives after the loop')
    check(failuresIn(outcome.captured).length === 1, `A6b the failing source is reported once, not once per later source (captured: ${failuresIn(outcome.captured).length} failure line(s) of ${outcome.captured.length})`)
  } else if (spec.n === 5) {
    const joined = outcome.captured.join(' | ')
    check(outcome.registered.length === 0, `arm 5: a hostile own copy registers nothing (registered: ${outcome.registered.length})`)
    check(joined.includes('js-yaml') && joined.includes(YAML5) && joined.includes('node_modules'),
      `A8 the failure names the copy it stands on — package, version and path (measured: ${joined.slice(0, 240) || 'nothing captured'})`)
    check(outcome.staleGone, 'A7 …and an impossible generation still sweeps the stale directories')
  } else {
    check(ids === EXPECTED_IDS, `A${spec.n} variants are generated for every healthy source (${spec.title}) — registered: ${ids || 'none'}`)
    if (spec.n === 3) {
      check(yamlWalk.found !== null && yamlWalk.found.startsWith(join(arm.pkgDir, '')),
        `A3b the only js-yaml this arm could stand on is the plugin's own copy (measured: ${yamlWalk.found ?? 'none'})`)
    }
  }

  if (spec.n === 0) {
    // ── A4: the inlined dialect has to be the Host's dialect, not a self-consistent
    // paraphrase of it. Compare the rows the pinned Host schema produces for the same
    // source document against the rows the product published, for every id both carry.
    const hostRows = typeof hostParseEntryYaml === 'function'
      ? hostParseEntryYaml(STANDARD_SRC)
      : yaml4.load(STANDARD_SRC, { schema: hostEntryListSchema })
    const standard = outcome.registered.find(d => d.id === 'wsl-standard')
    const productRows = standard?.plugins ?? []
    const pairs = hostRows.filter(host => productRows.some(p => p.id === host.id))
    check(pairs.length > 0, `A4 some source row survives the transform, so the dialect comparison is not vacuous (pairs: ${pairs.length})`)
    const mismatched = pairs.filter(host => {
      const product = productRows.find(p => p.id === host.id)
      return JSON.stringify(product.disabled ?? null) !== JSON.stringify(host.disabled ?? null)
    })
    check(mismatched.length === 0,
      `A4 the pinned Host schema and the product emit the same nodes for the same rows (differing: ${mismatched.map(r => r.id).join(',') || 'none'})`)

    // ── A5: the failure must not be allowed to move one step later. Every provider row
    // a declaration names by file: URL is imported the way the registry would import it.
    const fileRows = []
    const walk = (rows) => {
      for (const row of rows ?? []) {
        if (typeof row.name === 'string' && row.name.startsWith('file://')) fileRows.push(row)
        if (Array.isArray(row.config)) walk(row.config)
      }
    }
    for (const definition of outcome.registered) walk(definition.plugins)
    const unimportable = []
    for (const row of fileRows) {
      try {
        await import(row.name)
      } catch (error) {
        unimportable.push(`${row.id}: ${error.code ?? error.message}`)
      }
    }
    check(fileRows.length > 0 && unimportable.length === 0,
      `A5 every file: provider row the declarations name imports from inside the arm (${fileRows.length} row(s)${unimportable.length ? `; failed: ${unimportable.join(' | ')}` : ''})`)
    check(outcome.staleGone, 'A0 the control arm sweeps the stale directory')
    check(failuresIn(outcome.captured).length === 0, `A0c the control arm says nothing on a healthy frame (failure lines: ${failuresIn(outcome.captured).length}, diagnostics: ${outcome.captured.length - failuresIn(outcome.captured).length})`)
  }

  // A red has to carry its own reason: what the product wrote is the measurement, and
  // without it a red line only says "a count was short".
  if (report.failures > armFailuresAt) {
    console.log(outcome.captured.length > 0
      ? `# arm ${spec.n}: the product said —\n#${outcome.captured.join('\n#')}`
      : `# arm ${spec.n}: the product said nothing at all`)
  }
}

// ── the sink is not decoration ─────────────────────────────────────────────
// Every "nothing was captured" above only means something if the sink demonstrably
// records a line when the product writes one. This arm makes the product write one.
{
  const probe = buildArm({ n: 9, include: true, hoisted: '4' })
  const outcome = await runArm(probe, { failFor: 'standard' })
  check(outcome.captured.length > 0,
    `positive control: the capture sink records a line the product wrote (${outcome.captured.length} captured)`)
}

for (const dir of scratch) removeTreeBare(dir)
check(scratch.every(dir => !existsSync(dir)), 'every scratch tree this file made is gone again')
report.finish()
process.exit(process.exitCode)
