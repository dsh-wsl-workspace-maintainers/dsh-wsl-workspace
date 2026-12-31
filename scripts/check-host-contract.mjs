// Static names only. Behaviour belongs to realm-probe and g5-session-probe.
// --closure DIR selects the installed host. --update records the observed worlds,
// --check reports drift. An unknown collision or a stale exception fails the gate.
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fail, files, flag, json, option, read, root } from './gate-files.mjs'

const closure = resolve(root, option('--closure', 'ci/deps/node_modules'))
const scope = join(closure, '@deepseek-ai')
const presets = join(scope, 'dsh-web-app', 'presets')
const contractPath = join(root, 'ci/host-contract.json')
if (!existsSync(scope)) {
  fail(`host-contract: no @deepseek-ai tree at ${closure} — run \`node ci/install-pinned.mjs\` first`, 2)
}
const { transformPresetForWsl } = await import('../src/host/variants.ts')
const REGISTERED_GAPS = []
const NAME_UNITS = {
  read_image: '#105 duplicate registration, #54 the world’s own answer',
  agentPresets: '#20 the roster service',
  'remote.agentPresets': '#20 the roster service',
  fs: '#54 the isolated realm',
  shell: '#50 the seam the host calls',
  jobs: '#56 the pull-sources the registry pumps',
  workingDirectory: '#50 the hand the 0.2.x shell grew',
}

function hostVersion() {
  for (const name of ['dsh', 'dsh-web-app', 'dsh-tool-fs']) {
    try { return `${name}@${json(join(scope, name, 'package.json')).version}` } catch { /* try next package */ }
  }
  return 'unknown'
}

function requireScan(condition, message) {
  if (!condition) throw new Error(`host-contract: ${message}`)
}

const matches = (text, pattern) => Array.from(text.matchAll(pattern), match => match[1])
const unique = names => [...new Set(names)].sort()

// Derive both the string services TypeScript cannot check and our provider
// names from the same files. A generic name: in a non-provider is not a tool.
function pluginNames() {
  const services = new Set()
  const own = new Map()
  const paths = ['index.ts', 'fs.ts', 'shell.ts']
  for (const dir of ['host', 'client', 'shared']) {
    for (const file of readdirSync(join(root, 'src', dir))) {
      if (/\.tsx?$/.test(file)) paths.push(`${dir}/${file}`)
    }
  }
  for (const path of paths) {
    const text = read(`src/${path}`)
    for (const id of matches(text, /(?:ctx\.get\(|super\(\s*ctx\s*,)\s*'([a-zA-Z0-9._-]+)'/g)) services.add(id)
    for (const list of matches(text, /ctx\.inject\(\[([^\]]*)\]/g)) {
      for (const id of matches(list, /(?:^|,)\s*'([a-zA-Z0-9._-]+)'/g)) services.add(id)
    }
    if (!/^host\/.*\.ts$/.test(path) || !text.includes('defineTool')) continue
    const names = unique(matches(text, /(?:TOOL_NAME\s*=|\n\s*name:)\s*'([a-z_][a-z0-9_]*)'/g))
    if (names.length) own.set(`lib/${path.slice(5, -3)}.js`, names)
  }
  requireScan(own.size >= 4, `only ${own.size} tool-hosting files found in src/host — the scanner is blind, not the plugin`)
  requireScan(services.size >= 8, `${services.size} service names derived — the string reader is blind`)
  return { services: [...services].sort(), toolNamesByOwnFile: Object.fromEntries([...own].sort()) }
}

// A package can appear in several presets and both shell modes. Read its
// shipped JavaScript once per invocation, with no state shared between runs.
function providers(own) {
  const packages = new Map()
  return name => {
    const pkg = /^@deepseek-ai\/([a-z0-9-]+)$/.exec(name)?.[1]
    if (!pkg) {
      const local = /lib[\\/](wsl-[a-z-]+\.js|shell\.js|fs\.js)$/.exec(name)
      return local ? own[`lib/${local[1]}`] ?? [] : []
    }
    if (!packages.has(pkg)) {
      const names = []
      const dir = join(scope, pkg)
      if (existsSync(dir)) {
        for (const file of files(dir, { follow: true })) {
          if (file.endsWith('.js')) names.push(...matches(read(file), /name:\s*["']([a-z_][a-z0-9_]*)["']/g))
        }
      }
      packages.set(pkg, unique(names))
    }
    return packages.get(pkg)
  }
}

// Preserve the plugin-list dialect, including tags and indentation. The real
// transform consumes the dedented body, not a reconstructed list of rows.
function composition(file) {
  const lines = read(file).split('\n')
  const start = lines.findIndex(line => /^ +plugins: *$/.test(line))
  requireScan(start >= 0, `${file} has no config.plugins block — the preset dialect changed`)
  const indent = lines[start].indexOf('plugins:')
  const body = []
  for (const line of lines.slice(start + 1)) {
    const spaces = /^ */.exec(line)[0].length
    if (line.trim() && spaces <= indent) break
    body.push(line.slice(Math.min(indent, spaces)))
  }
  return body.join('\n')
}

// #105: readImage: false suppresses read_image only for that row. Retain
// suppressed names in the record so an ineffective switch can be spotted.
function claimsFor(names, lines, from) {
  const config = new Map()
  let base = -1
  for (let i = from; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim() || /^ *- id: /.test(line)) break
    const indent = line.search(/\S/)
    if (/^ *config: *$/.test(line)) base = indent
    else if (indent <= base) base = -1
    else if (base >= 0) {
      const item = /^([A-Za-z0-9_]+): *(\S.*)$/.exec(line.trim())
      if (item) config.set(item[1], item[2])
    }
  }
  const off = new Set()
  for (const [key, value] of config) {
    if (value === 'false') off.add(key.replace(/[A-Z0-9]/g, c => `_${c.toLowerCase()}`))
  }
  const claims = { names: names.filter(tool => !off.has(tool)) }
  const suppressed = names.filter(tool => off.has(tool))
  return suppressed.length ? { claims, suppressed } : { claims }
}

function parseWorlds(text, preset, mode, resolveNames) {
  const lines = text.split('\n')
  const worlds = []
  for (const [i, line] of lines.entries()) {
    const id = /^( *)- id: ([A-Za-z0-9._-]+)\s*$/.exec(line)
    if (!id) continue
    if (!id[1]) worlds.push({ preset, mode, id: id[2], rows: [] })
    else if (worlds.length) {
      const name = /^ *name: '?([^'\n]+?)'?\s*$/.exec(lines[i + 1] ?? '')?.[1]
      if (name) worlds.at(-1).rows.push({ id: id[2], name, ...claimsFor(resolveNames(name), lines, i + 2) })
    }
  }
  requireScan(worlds.length, 'the transform emitted no top-level variant — nothing to read')
  for (const { rows } of worlds) {
    requireScan(rows.length >= 4, `a generated world carried ${rows.length} rows — the row reader is blind`)
  }
  return worlds
}

function* generatedWorlds(resolveNames) {
  const sources = existsSync(presets) ? readdirSync(presets).filter(f => f.endsWith('.patch.yml')).sort() : []
  requireScan(sources.length >= 4, `${sources.length} shipped presets under ${presets} — the closure is not the one the tests were written against`)
  const lib = name => join(root, 'lib', `${name}.js`).replaceAll('\\', '/')
  for (const file of sources) {
    const input = composition(join(presets, file))
    for (const mode of ['session', 'pty']) {
      const output = transformPresetForWsl(input, lib('shell'), lib('fs'), {
        mode, relayPath: lib('wsl-relay'), nodePath: process.execPath.replaceAll('\\', '/'),
        sandboxPath: lib('wsl-sandbox'), bashPath: lib('wsl-bash-tool'), terminalTool: lib('wsl-terminal-tool'),
        terminalService: lib('wsl-terminal-service'), terminalBackend: lib('wsl-terminal-backend'),
      }, lib('wsl-search'), lib('wsl-jobs'), lib('wsl-image-tool'))
      yield* parseWorlds(output, file.replace(/\.patch\.yml$/, ''), mode, resolveNames)
    }
  }
}

const worldKey = world => `${world.preset}/${world.mode}/${world.id}`
export function findCollisions(variants) {
  const found = []
  for (const world of variants) {
    const owners = new Map()
    for (const { id, claims } of world.rows) {
      for (const tool of claims.names ?? []) {
        if (!/^[a-z_][a-z0-9_]*$/.test(tool)) continue
        if (!owners.has(tool)) owners.set(tool, [])
        owners.get(tool).push(id)
      }
    }
    for (const [tool, ids] of owners) {
      if (ids.length > 1) found.push({ variant: worldKey(world), tool, rows: unique(ids) })
    }
  }
  return found
}

if (flag('--self-test')) {
  const fixture = lines => {
    const host = claimsFor(['read', 'read_image'], lines, 0)
    const rows = [
      { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', ...host },
      { id: 'read-image-wsl', name: 'file:lib/wsl-image-tool.js', claims: { names: ['read_image'] } },
    ]
    return { preset: 'fixture', mode: 'session', id: 'wsl-standard', rows }
  }
  const fired = findCollisions([fixture([])]).some(hit =>
    hit.tool === 'read_image' && hit.rows.join(',') === 'read-image-wsl,tool-fs')
  const configured = fixture(['      config:', '        readImage: false', ''])
  const excused = findCollisions([configured]).length === 0
  const spelling = configured.rows[0].suppressed?.join() === 'read_image' && configured.rows[0].claims.names.join() === 'read'
  console.log(`host-contract: self-test collision-fires=${fired} config-excused=${excused} camel-to-snake=${spelling}`)
  process.exit(fired && excused && spelling ? 0 : 1)
}

const plugin = pluginNames()
const worlds = [...generatedWorlds(providers(plugin.toolNamesByOwnFile))]
const collisions = findCollisions(worlds)
const observed = {
  host: hostVersion(),
  ...plugin,
  worlds: worlds.map(world => ({
    key: worldKey(world),
    rows: world.rows.map(({ id, name, claims, ...rest }) => ({
      id, name: name.replace(root.replaceAll('\\', '/') + '/lib/', 'lib/'), claims: claims.names, ...rest,
    })),
  })),
  collisions: collisions.map(hit => `${hit.variant} ${hit.tool} ${hit.rows.join('+')}`).sort(),
}
const summary = `${observed.services.length} service names, ${worlds.length} worlds, ${collisions.length} collision(s)`
if (flag('--update')) {
  const note = 'derived by `node scripts/check-host-contract.mjs --update`; the contract this plugin stands on, as the pinned host carried it. Do not hand-edit.'
  writeFileSync(contractPath, JSON.stringify({ note, host: observed.host, contract: observed }, null, 2) + '\n')
  console.log(`host-contract: wrote ci/host-contract.json (${summary})`)
  process.exit(0)
}

// A third owner worsens an open gap. Only an exact match excuses a collision.
for (const gap of REGISTERED_GAPS) {
  const still = collisions.some(hit => hit.tool === gap.tool)
  const status = still ? 'still colliding' : 'NO LONGER COLLIDING — delete this row, it is the shape that lets a fixed gap outlive its ticket'
  console.log(`registered gap  ${gap.tool} (${gap.rows.join(' + ')}) #${gap.issue}: ${status}`)
  if (!still) fail('host-contract: a registered gap closed itself and nobody updated the table')
}

if (flag('--check') && existsSync(contractPath)) {
  const before = json(contractPath).contract
  const drift = []
  function diff(label, old = [], now = []) {
    for (const item of old) if (!now.includes(item)) drift.push(`- ${label}: ${item} [gone from the host]`)
    for (const item of now) if (!old.includes(item)) drift.push(`+ ${label}: ${item} [new in the host]`)
  }
  diff('service', before.services, observed.services)
  diff('collision', before.collisions, observed.collisions)
  for (const [file, names] of Object.entries(before.toolNamesByOwnFile ?? {})) {
    diff(`${file} tool`, names, observed.toolNamesByOwnFile[file])
  }
  if (drift.length) console.log(`\nhost-contract: the host interface moved since ci/host-contract.json was recorded (${observed.host}):`)
  for (const line of drift) {
    const unit = NAME_UNITS[line.split(': ')[1].split(' ')[0]]
    console.log(`  ${line}${unit === undefined ? '' : `  -> replay unit ${unit}`}`)
  }
}

const unregistered = collisions.filter(hit => !REGISTERED_GAPS.some(gap =>
  gap.tool === hit.tool && gap.rows.toSorted().join() === hit.rows.join()))
if (unregistered.length) {
  console.error(`\nhost-contract: ${unregistered.length} unregistered tool-name collision(s) in the generated worlds:`)
  for (const hit of unregistered) {
    console.error(`  ${hit.variant} registers "${hit.tool}" from rows ${hit.rows.join(', ')} — the host refuses the whole variant`)
    console.error(`  ${NAME_UNITS[hit.tool] ?? 'no replay unit names this tool yet'}`)
  }
  process.exit(1)
}
console.log(`host-contract: ${summary} all registered; host ${observed.host}`)
