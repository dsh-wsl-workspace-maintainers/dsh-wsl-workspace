// Public release order is npm publication time. Pinned versions only identify the
// packages that need to move together in a disposable comparison checkout.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const umbrella = '@deepseek-ai/dsh'
const search = '@deepseek-ai/dsh-util-text-search'
const root = new URL('../', import.meta.url)
const read = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'))
const write = (path, value) => writeFileSync(new URL(path, root), JSON.stringify(value, null, 2) + '\n')
const pins = read('ci/pinned-deps.json')
const lockstep = Object.keys(pins.deps).filter(name => pins.deps[name] === pins.deps[umbrella])
export const family = [...new Set([...lockstep, search])]

// Deliberately exclude stage, internal builds, build metadata and unknown channels.
export const publicVersion = value => typeof value === 'string'
  && /^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)(?:\.\d+)?)?$/.test(value)

export function releases(meta) {
  const list = Object.keys(meta.versions).filter(publicVersion).map(version => {
    const published = meta.time?.[version]
    if (typeof published !== 'string' || !Number.isFinite(Date.parse(published))) throw Error('Missing npm publication time for ' + version)
    return { version, published: new Date(published).toISOString() }
  })
  if (list.length < 2) throw Error('Need two public releases with publication times')
  return list.sort((a, b) => a.published.localeCompare(b.published) || a.version.localeCompare(b.version))
}

export function pair(list, target = list.at(-1).version) {
  const index = list.findIndex(item => item.version === target)
  if (index < 1) throw Error('Unknown public release or no predecessor: ' + JSON.stringify(target))
  return { target, previous: list[index - 1].version, published: list[index].published }
}

export async function metadata(name) {
  const registry = process.env.NPM_REGISTRY ?? 'https://registry.npmjs.org'
  const res = await fetch(registry + '/' + encodeURIComponent(name), {
    headers: { accept: name === umbrella ? 'application/json' : 'application/vnd.npm.install-v1+json' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw Error('npm returned ' + res.status + ' for ' + name)
  return res.json()
}

class UnsupportedDependency extends Error {}

// Share sibling lookups, but keep a bad manifest local to the pairs that use it.
export async function missingPackages(pairs, meta, lookup = metadata) {
  const targets = new Set(pairs.flatMap(p => [p.previous, p.target]))
  const missing = new Map([...targets].map(v => [v, []]))
  if (targets.size === 0) return missing
  const requests = new Map()
  for (const target of targets) {
    const manifest = meta.versions[target]
    if (!manifest) {
      missing.get(target).push(umbrella)
      continue
    }
    let deps
    try {
      deps = comparisonPins(target, manifest)
    } catch (error) {
      if (!(error instanceof UnsupportedDependency)) throw error
      missing.get(target).push(error.message)
      continue
    }
    for (const [name, expected] of Object.entries(deps)) {
      if (name === umbrella || (!family.includes(name) && expected === pins.deps[name])) continue
      if (!requests.has(name)) requests.set(name, [])
      requests.get(name).push({ target, expected })
    }
  }
  await Promise.all([...requests].map(async ([name, checks]) => {
    const { versions } = await lookup(name)
    for (const { target, expected } of checks) {
      if (!Object.hasOwn(versions, expected)) missing.get(target).push(name + '@' + expected)
    }
  }))
  for (const names of missing.values()) names.sort()
  return missing
}

// Use the umbrella's published dependency versions, including Cordis. A stale
// peer in the root would shadow the target installed under ci/deps.
export function comparisonPins(version, manifest) {
  const { dependencies } = manifest
  if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies))
    throw new UnsupportedDependency('Invalid host dependencies')
  const deps = { ...pins.deps }
  for (const name of family) deps[name] = version
  for (const name of ['cordis', 'schemastery', 'cordis-plugin-loader', 'cordis-plugin-include', 'cordis-plugin-group']) {
    const key = '@deepseek-ai/' + name
    // The group plugin is released alongside the loader, but is not always
    // a direct dependency of dsh. Prefer its declared version when present.
    const range = name === 'cordis-plugin-group' && !Object.hasOwn(dependencies, key)
      ? dependencies['@deepseek-ai/cordis-plugin-loader'] : dependencies[key]
    if (range === undefined) continue
    const exact = typeof range === 'string' && range.replace(/^~/, '')
    if (!publicVersion(exact)) {
      // Only echo simple ranges in bot-authored Markdown. Never paste arbitrary registry text.
      const detail = typeof range === 'string' && /^[\w.^~ |*+-]{1,80}$/.test(range) ? ' ' + range : ''
      throw new UnsupportedDependency('Unsupported host dependency ' + key + detail)
    }
    deps[key] = exact
  }
  return deps
}

async function installTarget(version, verify) {
  if (!publicVersion(version)) throw Error('Invalid comparison version')
  if (verify) {
    if (pins.deps[umbrella] !== version || pins.deps[search] !== version) throw Error('Wrong checkout')
    for (const [name, expected] of Object.entries(pins.deps)) {
      const actual = read('node_modules/' + name + '/package.json').version
      if (actual !== expected) throw Error(name + ' expected ' + expected + ', installed ' + actual)
    }
    console.log('Verified root resolution for ' + version)
    return
  }
  const pkg = read('package.json')
  const manifest = (await metadata(umbrella)).versions[version]
  if (!manifest) throw Error('Unknown version')
  delete pkg.devDependencies[search]
  write('ci/pinned-deps.json', { ...pins, deps: comparisonPins(version, manifest) })
  write('package.json', pkg)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, value, extra] = process.argv.slice(2)
  if (extra !== undefined || (mode && !value)) throw Error('Expected one option and its value')
  if (mode === '--prepare' || mode === '--verify') {
    await installTarget(value, mode === '--verify')
  } else {
    const meta = await metadata(umbrella)
    if (mode && mode !== '--version' && mode !== '--tag') throw Error('Use --version or --tag')
    if (mode === '--tag' && !Object.hasOwn(meta['dist-tags'], value)) throw Error('Unknown npm tag')
    const selected = pair(releases(meta), mode === '--tag' ? meta['dist-tags'][value] : value)
    const missing = Object.fromEntries(await missingPackages([selected], meta))
    console.log(JSON.stringify({ ...selected, missing }, null, 2))
  }
}
