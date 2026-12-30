// Root-first development packages, then the pinned closure. Resolve the same
// canonical file for mounts and imports or Windows drive casing alone can
// create a second class and break instanceof (#78).
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const hostRoots = () => [join(repoRoot, 'node_modules'), join(repoRoot, 'ci', 'deps', 'node_modules')]
const isFile = file => existsSync(file) && statSync(file).isFile()

// Overrides let #54 repair missing peers in a scratch closure.
export function hostCandidates(name, { subpath = [], overrides = [] } = {}) {
  const parts = subpath.length ? subpath : ['lib', 'index.js']
  return [...overrides, ...hostRoots()].map(root => join(root, name, ...parts))
}

export const hostFile = (name, options) => hostCandidates(name, options).find(isFile) ?? null
export const bootFile = (available = isFile) =>
  hostCandidates('@deepseek-ai/dsh', { subpath: ['lib', 'profile-boot.js'] }).find(available)
export const packageManifest = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))

export function hostFileOrThrow (name, options = {}) {
  const file = hostFile(name, options)
  if (file === null) throw new Error(`${name}: absent from both node_modules roots — run \`node ci/install-pinned.mjs\` against the pinned tree`)
  return file
}

/** A package's own version, read beside the file that will be mounted. */
export function versionOf (file) {
  try { return packageManifest(join(dirname(file), '..')).version }
  catch { return '(no package.json beside it)' }
}

/** The release under test: whatever `@deepseek-ai/dsh` this tree actually carries. */
export function releaseUnderTest () {
  const file = bootFile()
  return file && versionOf(file)
}

export function canonicalUrl (file) {
  const real = realpathSync(file)
  return pathToFileURL(real.replace(/^([a-z]):/, (_, letter) => `${letter.toUpperCase()}:`)).href
}

/** The same file as a forward-slash path, for a loader row that takes a path rather than a URL. */
export function canonicalPath (file) {
  return fileURLToPath(canonicalUrl(file)).replaceAll('\\', '/')
}

// A stale plugin is silently disabled by the loader even when the boot succeeds.
function checkedFile(name, options) {
  const file = hostFileOrThrow(name, options)
  const version = versionOf(file)
  const expected = releaseUnderTest()
  if (expected !== undefined && version !== expected) {
    throw new Error(`${name} resolves to ${version} at ${file} but the host under test is @deepseek-ai/dsh ${expected}`)
  }
  return { file, version }
}

export async function hostModule (name, options = {}) {
  const resolved = checkedFile(name, options)
  return { namespace: await import(canonicalUrl(resolved.file)), ...resolved }
}

export function mountedRow (id, name, options = {}) {
  return [`    - id: ${id}`, `      name: '${mountedPath(name, options)}'`]
}

export function mountedPath (name, options = {}) {
  return canonicalPath(checkedFile(name, options).file)
}

// Report unmet injections by entry: a new requirement such as workingDirectory
// can remove read_image without any boot error. State 2 means activated.
export async function explainInactive (ctx, loader) {
  const report = []
  for (const entry of loader?.entries?.() ?? []) {
    if (entry.fiber?.state === 2) continue
    const name = entry.options?.name
    if (typeof name !== 'string') continue
    let file = null
    try { file = isFile(name) ? name : hostFile(name) } catch { file = null }
    let inject = []
    if (file !== null) {
      try { inject = (await import(canonicalUrl(file))).inject ?? [] } catch { inject = [] }
    }
    const unmet = inject.filter(service => ctx.get(service, false) === undefined)
    report.push({ id: entry.options?.id, file: file ?? name, unmet, state: entry.fiber?.state ?? '(no fiber)' })
  }
  return report
}

/** One line per non-activated entry, for a row's detail. Empty string when every entry activated. */
export async function inactiveDetail (ctx, loader) {
  const report = await explainInactive(ctx, loader)
  if (report.length === 0) return ''
  return report
    .map(item => `${item.id}=state ${item.state}${item.unmet.length > 0 ? ` (unmet: ${item.unmet.join(', ')})` : ''}`)
    .join(', ')
}
