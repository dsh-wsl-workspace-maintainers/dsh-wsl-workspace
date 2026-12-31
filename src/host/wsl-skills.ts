/**
 * WSL workspace skill provider (host half).
 *
 * DSH's shipped skill-filesystem provider scans only the session cwd's
 * project root (the nearest `.git` ancestor) for `.dsh/skills` / `.agents/skills`
 * and never descends into nested projects. A WSL workspace whose project
 * folders live below the registered workspace root therefore shows an empty
 * skill catalog, even though the same layout works when the session cwd is
 * the project folder itself (issue #10).
 *
 * This provider mirrors the host's discovery rules for WSL UNC session
 * workspaces: it starts at the session cwd's nearest `.git` ancestor (the
 * host's project-root rule; the cwd itself when no ancestor has a `.git`
 * marker), then walks that root (depth- and budget-bounded). Directory
 * symlinks are followed when the substrate resolves them, and — the case the
 * `\\wsl.localhost` 9P share creates, where a link is listed but its Linux
 * target cannot be resolved Windows-side — the distribution itself resolves
 * them through bounded, concurrent `wsl.exe … readlink -f` calls. The walk
 * collects every
 * `.dsh/skills` and `.agents/skills` directory it finds — including nested
 * projects, linked-in projects anywhere on the Linux filesystem, and projects
 * reachable through more than one path — and publishes their skills with the
 * same project ranks and sources the host uses, so precedence and duplicate
 * resolution behave identically. Non-WSL lookups return nothing and leave
 * the host's own providers untouched.
 *
 * Foreground lookups read via node:fs and resolve links in the distribution.
 * Background discovery uses an existing-instance metadata channel. A stopped
 * guest suspends the sample and cannot be started by polling.
 *
 * @module dsh-wsl-workspace/host/wsl-skills
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join as joinWindowsPath, posix } from 'node:path'
import { hostDirectory, joinUnc, mntToWindowsPath, parseWslUnc, uncToLinux, windowsToMntPath } from '../shared/paths.ts'
import { resolveLinuxSymlinks } from '../shared/links.ts'
import { getWindowsWorkspace } from '../shared/wsl-credentials.ts'
import { openObservation, type Observe } from '../shared/wsl-observe.ts'
import { defaultDistroSync } from '../shared/wsl.ts'


/**
 * The path a substrate read should use for one Linux path inside a distribution.
 *
 * 9P cannot serve drvfs, so `\\wsl.localhost\<distro>\mnt\d\...` answers `Access is denied` (the same
 * measurement `src/fs.ts`, `src/host/wsl-search.ts` and issue #86 rest on). A `/mnt/<drive>` path is
 * therefore read through its Windows drive spelling, exactly as the fs provider translates it, and
 * everything else stays on the distribution's own share.
 * @param distro - the distribution the path lives in.
 * @param linuxPath - an absolute Linux path.
 * @returns the path to hand `readdir`/`stat`/`readFile`.
 */
function readablePath(distro: string, linuxPath: string): string {
  return mntToWindowsPath(linuxPath) ?? joinUnc(distro, linuxPath)
}

/**
 * Which distribution and Linux directory a session cwd names.
 *
 * Two workspace shapes reach this provider: a WSL UNC path (the distribution is in the path) and a
 * Windows drive path **registered as a `/mnt/<drive>` workspace** (9P cannot serve drvfs, so those
 * register under their drive path and the distribution comes from the store the dialog wrote).
 * Returning `null` for a drive path the store does not know is the point of this function: an
 * earlier draft let the chain continue into `DSH_WSL_DISTRO ?? defaultDistroSync()`, which on any
 * machine with a default distribution turned *every* plain Windows folder into a WSL workspace and
 * had this provider walk it through the distribution. The fallback survives only for a record that
 * exists but predates the `distro` field — a legacy registration, not an unregistered folder.
 *
 * A lookup that declines silently reads exactly like a project without skills (issue #101, G1's
 * `skills/drive-workspace`), which is why the drive shape is registered rather than inferred.
 * @param cwd - the session workspace path.
 * @returns `{distro, linuxPath}`, or null when this cwd is not a WSL workspace.
 */
function workspaceOf(cwd: string | undefined): { distro: string; linuxPath: string } | null {
  if (cwd === undefined || cwd === '') return null
  const host = hostDirectory(cwd)
  if (!host) return null
  const { linuxPath } = host
  if (host.distro) return { distro: host.distro, linuxPath }
  const stored = getWindowsWorkspace(cwd)
  // An unregistered drive folder is not a WSL workspace, whatever the registry
  // default says. Falling through here is what made every plain Windows project
  // get walked through the distribution.
  if (stored === undefined) return null
  const distro = stored.distro ?? process.env.DSH_WSL_DISTRO ?? defaultDistroSync()
  if (distro === undefined || distro === '') return null
  return { distro, linuxPath }
}

/** Project ranks copied from @deepseek-ai/dsh-skill-filesystem so WSL and host entries interleave identically. */
const PROJECT_DSH_RANK = 100
const PROJECT_AGENTS_RANK = 200

/** How many directory levels below the workspace root are scanned. */
const MAX_SCAN_DEPTH = 4
/** Maximum distinct skill directories published per lookup. */
const MAX_SKILL_ROOTS = 64
/** Maximum directories visited per lookup (an absolute blast-radius cap). */
const MAX_VISITED_DIRECTORIES = 4096
/**
 * How many Linux symlinks one lookup may hand to the distribution (a second
 * blast-radius cap, and a latency cap: each resolution is a short `wsl.exe`
 * call, so a tree with hundreds of links cannot stall the catalog).
 */
const MAX_LINK_RESOLUTIONS = 32
/** How many parent levels above the session cwd are searched for a `.git` project marker. */
const MAX_ANCESTOR_WALK = 64
/**
 * How many directories one discovery layer may probe at once.
 *
 * A `readdir` over the `\\wsl.localhost\…` share measured 15.6 ms against 1.6 ms
 * for a `stat`, and a budget-sized walk is 4096 directories: probing one
 * directory at a time costs 20-30 s, which is what a turn in a large workspace
 * used to wait for. The layer stays bounded so the share is never flooded; node's
 * own filesystem thread pool is what ultimately caps the real parallelism.
 */
const WALK_CONCURRENCY = 16
/** Maximum cached lookups (one entry per distinct scan root across sessions). */
const CACHE_MAX_ENTRIES = 32
/**
 * How often a served scan root is re-checked for catalog changes: the skills
 * directories it published, plus one modification stamp per skill file. This is
 * the pass that makes a skill added — or a description edited — mid-session
 * visible on the model's next request.
 */
const REFRESH_POLL_MS = 3_000
/**
 * How often the full re-discovery walk runs for a served scan root. Only a walk
 * can find a skills directory that did not exist before (a new nested project,
 * say), and it costs one `readdir` per visited directory, so it runs on its own
 * slower cadence instead of on every poll. It used to be the only pass, at
 * {@link REFRESH_POLL_MS}'s old value of 10 s.
 */
const DISCOVERY_POLL_MS = 30_000

/** Kebab-case skill names, matching the host grammar. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Directory names that never contain project skill roots (safe to prune while walking). */
const PRUNED_DIRECTORY_NAMES = new Set([
  '.git', '.hg', '.svn', '.bzr', 'node_modules', '.venv', 'venv', '.tox',
  '.pants.d', '.next', '.nuxt', 'dist', 'build', 'out', 'coverage',
  '__pycache__', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.cache',
  '.idea', '.vscode', '.serverless', '.terraform', '.yarn', '.pnpm-store',
])

/** One `name: value` frontmatter line pair the parser understands. */
interface ParsedSkill {
  name: string
  description: string
  whenToUse?: string
  invocation: { modelInvocable: boolean; userInvocable: boolean }
  content: string
}

/** The provider's minimal skill-candidate contract (mirrors @deepseek-ai/dsh-skill). */
export interface WslSkillCandidate {
  readonly name: string
  readonly description: string
  readonly whenToUse?: string
  readonly invocation: { modelInvocable: boolean; userInvocable: boolean }
  readonly source: string
  readonly provider: string
  readonly rank: number
  readonly locator: { path: string; directory: string }
  readonly path: string
}

/** The provider's minimal skill-definition contract (candidate plus body). */
export interface WslSkillDefinition extends WslSkillCandidate {
  readonly content: string
}

/** Lookup options the registry passes to `list`/`get`. */
export interface WslSkillLookupOptions {
  /** Absent or explicitly `undefined` both read as "no session workspace". */
  readonly cwd?: string | undefined
  readonly signal?: AbortSignal
}

/** Registration-scoped lifecycle face passed to the provider constructor. */
export interface WslSkillProviderControl {
  readonly signal: AbortSignal
  readonly invalidate: () => void
  /**
   * Optional diagnostics sink. A skill catalog is a bare array, so it has no field to carry
   * "only part of the tree fit in the scan budget"; this is where that omission is named.
   */
  readonly warn?: (message: string) => void
}

/** The `ctx.skills` registry face this provider registers on (optional service). */
export interface WslSkillsRegistryFace {
  registerProvider(create: (control: WslSkillProviderControl) => {
    readonly name: string
    list(options: WslSkillLookupOptions): Promise<unknown>
    get(candidate: WslSkillCandidate, options: WslSkillLookupOptions): Promise<unknown>
  }): () => void
}

/** Injectable filesystem face (defaults to node:fs/promises on the real 9P share). */
export interface WslSkillIo {
  readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>
  readFile(path: string, options: { encoding: 'utf8' }): Promise<string>
  /**
   * Stat one path. `mtimeMs`/`size` are optional because the change detector
   * uses them only where the substrate reports them: a face without them still
   * lists skills, it just cannot notice an edit to an existing skill file.
   */
  stat(path: string): Promise<{ isDirectory(): boolean; mtimeMs?: number; size?: number }>
  /**
   * Resolve Linux symlink targets the share itself cannot follow, returning
   * each real path in the same UNC spelling (`undefined` where a link cannot
   * be resolved). Optional: a substrate that follows links locally leaves this
   * unimplemented, and the walk then never pays for a distribution round trip.
   */
  resolveLinks?(uncPaths: readonly string[]): Promise<(string | undefined)[]>
  /** Open-only metadata transport. In-memory test substrates need no guest. */
  observe?(distro: string, signal: AbortSignal): Promise<Observe>
}

/** The node:fs/promises implementation the provider uses in production. */
export const nodeSkillIo: WslSkillIo = {
  readdir: async (path, options) => readdir(path, options),
  readFile: async (path, options) => readFile(path, options),
  stat: async path => stat(path),
  resolveLinks: async uncPaths => resolveLinuxSymlinks(uncPaths),
  observe: openObservation,
}

/** A production walk has a single guest connection. Never fall back from
 * a broken channel to the share, even if WSL reported Running earlier. */
function backgroundIo(io: WslSkillIo, distro: string, scan: AbortSignal, active: () => boolean) {
  let suspended = false
  const current = () => !suspended && !scan.aborted && active()
  const suspend = (): never => {
    suspended = true
    throw new Error('WSL skill poll suspended')
  }
  let stream: Promise<Observe> | undefined
  const observe: Observe = async (operation, path) => {
    if (!current() || !io.observe) return suspend()
    try {
      const read = await (stream ??= io.observe(distro, scan))
      if (!current()) return suspend()
      return await read(operation, path)
    } catch {
      // Missing files are explicit records. Transport failure must invalidate
      // the sample even where discovery catches individual filesystem errors.
      return suspend()
    }
  }
  const metadata = async (op: 'list' | 'stat' | 'link', path: string) => {
    const unc = parseWslUnc(path)
    if (!unc || unc.distro !== distro) return suspend()
    const fields = await observe(op, unc.linuxPath)
    if (fields[0] === 'error' || fields[0] === 'missing') throw new Error('Unavailable entry')
    return fields
  }
  const guarded: WslSkillIo = {
    async readdir(path, options) {
      if (!current()) return suspend()
      if (!io.observe || windowsToMntPath(path)) return io.readdir(path, options)
      const [kind, ...children] = await metadata('list', path)
      if (kind !== 'directory') return suspend()
      return children.map(item => ({
        name: item.slice(1),
        isDirectory: () => item[0] === 'd',
        isFile: () => item[0] === 'f',
        isSymbolicLink: () => item[0] === 'l',
      } as Dirent))
    },
    async stat(path) {
      if (!current()) return suspend()
      if (!io.observe || windowsToMntPath(path)) return io.stat(path)
      const [kind, stamp] = await metadata('stat', path)
      if (kind === 'directory' || kind === 'link') return { isDirectory: () => kind === 'directory' }
      const [time, size] = stamp?.split('|') ?? []
      if (kind !== 'file' || !time || !size || !Number.isFinite(Date.parse(time)) || !Number.isFinite(Number(size))) return suspend()
      return { isDirectory: () => false, mtimeMs: Date.parse(time), size: Number(size) }
    },
    readFile: async () => suspend(),
    ...(io.resolveLinks === undefined ? {} : {
      async resolveLinks(paths: readonly string[]) {
        if (!current()) return suspend()
        if (!io.observe) return io.resolveLinks!(paths)
        return Promise.all(paths.map(async path => {
          const [kind, real] = await metadata('link', path)
          if (kind !== 'target') return suspend()
          return real ? joinUnc(distro, real) : undefined
        }))
      },
    }),
  }
  return { guarded, current }
}

/** One discovered skill directory under a WSL workspace. */
interface SkillRoot {
  /** Absolute UNC path of the skills directory (`…\.dsh\skills`). */
  path: string
  /** Host source label ('project-dsh' | 'project-agents'). */
  source: 'project-dsh' | 'project-agents'
  /** Host project rank so same-name wins and precedence stay consistent. */
  rank: number
}

/** Whether a skills-directory entry is a directory-bundle or a flat markdown skill. */
interface SkillEntry {
  name: string
  kind: 'bundle' | 'flat'
  path: string
}

/**
 * Locate the nearest ancestor of `linuxDir` (the directory itself included)
 * containing a `.git` marker, mirroring the host skill-filesystem's
 * project-root rule. `.git` may be a directory or a worktree pointer file;
 * existence is enough. Bounded so a pathological path cannot spin the walk.
 * @param distro - the WSL distribution name.
 * @param linuxDir - the session cwd's absolute Linux path.
 * @param io - filesystem face.
 * @returns the project root's Linux path, or `undefined` when no ancestor carries a `.git`.
 */
async function nearestGitAncestor(distro: string, linuxDir: string, io: WslSkillIo): Promise<string | undefined> {
  let current = linuxDir
  for (let levels = 0; levels <= MAX_ANCESTOR_WALK; levels += 1) {
    try {
      await io.stat(readablePath(distro, posix.join(current, '.git')))
      return current
    } catch {
      // No `.git` marker at this level; keep walking towards the filesystem root.
    }
    const parent = posix.dirname(current)
    if (parent === current) return undefined
    current = parent
  }
  return undefined
}

/** What one walk step learns about one directory. */
interface DirectoryProbe {
  /** The skill roots the directory publishes, `.dsh` before `.agents`. */
  readonly roots: SkillRoot[]
  /** Its child directories to descend into, as `[linux path, depth]`. */
  readonly children: [string, number][]
  /** Links its listing showed that the share itself could not follow. */
  readonly links: [string, number][]
}

/**
 * Everything the walk learns from one directory, in the order the round trips
 * are worth paying for: the listing first — it also says which skill markers can
 * exist there at all — then the markers it showed.
 * @param distro - the WSL distribution name.
 * @param dir - the directory's Linux path.
 * @param depth - its depth below the scan root.
 * @param io - filesystem face.
 * @returns the directory's roots, child directories and unresolved links.
 */
async function probeDirectory(distro: string, dir: string, depth: number, io: WslSkillIo): Promise<DirectoryProbe> {
  let entries: Dirent[] | undefined
  if (depth < MAX_SCAN_DEPTH) {
    try {
      entries = await io.readdir(readablePath(distro, dir), { withFileTypes: true })
    } catch {
      // An unreadable directory (permissions, vanished mid-walk) prunes its
      // subtree, but the directory's own markers may still be worth probing.
    }
  }
  const listed = entries ?? []
  const allMarkers = PROJECT_SKILL_MARKERS.map(([marker]) => marker)
  const markers = entries === undefined
    ? allMarkers
    : allMarkers.filter(marker => listed.some(entry => entry.name === marker))
  const roots = await skillRootsOfDirectory(distro, dir, io, markers)
  const children: [string, number][] = []
  const links: [string, number][] = []
  for (const entry of listed) {
    if (PRUNED_DIRECTORY_NAMES.has(entry.name)) continue
    if (entry.name.startsWith('.') && entry.name !== '.dsh' && entry.name !== '.agents') continue
    if (entry.name === '.dsh' || entry.name === '.agents') continue
    const childPath = posix.join(dir, entry.name)
    if (entry.isDirectory()) {
      children.push([childPath, depth + 1])
      continue
    }
    if (!entry.isSymbolicLink()) continue
    // A project may be linked into the workspace via a directory symlink;
    // follow it when the target is a directory. Symlink cycles stay
    // bounded: every hop increments the depth (capped by MAX_SCAN_DEPTH)
    // and the walk as a whole by MAX_VISITED_DIRECTORIES.
    try {
      const target = await io.stat(readablePath(distro, childPath))
      // A substrate that resolves Linux links itself answers directory here and is taken at once.
      // A non-directory answer on the 9P share is NOT proof of a file target: measured on 9P, `stat`
      // on a directory symlink answers `isDirectory() === false` without throwing (while `lstat`
      // says EISDIR). Fall through to the distribution's `readlink` for every non-directory answer;
      // a link that truly points to a file resolves, stats as non-directory below, and is dropped.
      if (target.isDirectory()) {
        children.push([childPath, depth + 1])
        continue
      }
    } catch {
      // The `\\wsl.localhost` 9P share often reports the link entry but throws on `stat`; the distribution can read it.
    }
    links.push([childPath, depth + 1])
  }
  return { roots, children, links }
}

/** A budget that cut a discovery walk short (not `depth`, which is an intentional scope boundary). */
type SkillTruncationKind = 'visited' | 'roots' | 'links'

/** What one bounded discovery walk produced and which budgets left parts of the tree out. */
interface SkillDiscovery {
  readonly roots: SkillRoot[]
  readonly truncated: readonly SkillTruncationKind[]
}

/**
 * Scan a WSL workspace root for nested skill directories.
 *
 * A layer is probed concurrently but published in frontier order, so the
 * catalog never depends on which probe happened to finish first, and the budget
 * is claimed before any probe starts: concurrency must not change what is
 * visited, only how long it takes. A budget reports `truncated` only when it
 * actually left work unvisited — hitting a budget exactly on the last leaf of
 * the tree is a complete walk, not a truncated one.
 * @param distro - the WSL distribution name.
 * @param linuxRoot - the workspace's absolute Linux path.
 * @param io - filesystem face.
 * @returns discovered skill directories plus the budgets that pruned any of the walk.
 */
async function discoverSkillRoots(distro: string, linuxRoot: string, io: WslSkillIo): Promise<SkillDiscovery> {
  const roots: SkillRoot[] = []
  const visited = new Set<string>()
  const truncated = new Set<SkillTruncationKind>()
  let linksResolved = 0
  // BFS layers so the budget prunes the widest, most redundant levels first
  // (shallow skill dirs matter most): [path, depth] pairs.
  let frontier: [string, number][] = [[linuxRoot, 0]]
  while (frontier.length > 0 && roots.length < MAX_SKILL_ROOTS) {
    const layer: [string, number][] = []
    let cutByVisitBudget = false
    for (const item of frontier) {
      if (visited.has(item[0])) continue
      if (visited.size >= MAX_VISITED_DIRECTORIES) {
        cutByVisitBudget = true
        continue
      }
      visited.add(item[0])
      layer.push(item)
    }
    if (layer.length === 0) break
    const probes = new Array<DirectoryProbe | undefined>(layer.length)
    let next = 0
    await Promise.all(Array.from({ length: Math.min(WALK_CONCURRENCY, layer.length) }, async () => {
      for (let index = next; index < layer.length; index = next) {
        next += 1
        const [dir, depth] = layer[index]!
        probes[index] = await probeDirectory(distro, dir, depth, io)
      }
    }))
    const nextLayer: [string, number][] = []
    // Symlink targets the share could not follow, resolved for this whole
    // layer in one distribution round trip after the layer is enumerated.
    const links: [string, number][] = []
    for (const probe of probes) {
      if (probe === undefined) continue
      const room = MAX_SKILL_ROOTS - roots.length
      if (probe.roots.length > room) truncated.add('roots')
      roots.push(...probe.roots.slice(0, room))
      nextLayer.push(...probe.children)
      links.push(...probe.links)
    }
    if (links.length > 0 && io.resolveLinks !== undefined) {
      const roomForLinks = MAX_LINK_RESOLUTIONS - linksResolved
      const batch = links.slice(0, Math.max(0, roomForLinks))
      linksResolved += batch.length
      if (links.length > batch.length) truncated.add('links')
      const resolved = await io.resolveLinks(batch.map(([path]) => joinUnc(distro, path)))
      for (let index = 0; index < batch.length; index += 1) {
        const real = resolved[index]
        if (real === undefined) continue
        // The walk continues at the link's real path, which also collapses a
        // project reachable both directly and through a link onto one visit.
        try {
          const info = await io.stat(real)
          if (info.isDirectory()) nextLayer.push([uncToLinux(real), batch[index]![1]])
        } catch {
          // The distribution resolved a target this share still cannot stat.
        }
      }
    }
    const unvisitedRemain = nextLayer.some(([path]) => !visited.has(path))
    if (visited.size >= MAX_VISITED_DIRECTORIES && (cutByVisitBudget || unvisitedRemain)) {
      truncated.add('visited')
      break
    }
    if (roots.length >= MAX_SKILL_ROOTS && (cutByVisitBudget || unvisitedRemain)) {
      truncated.add('roots')
      break
    }
    frontier = nextLayer
  }
  return { roots, truncated: [...truncated].sort() }
}

/** The two project skill markers, with the source and rank each publishes. */
const PROJECT_SKILL_MARKERS = [
  ['.dsh', 'project-dsh', PROJECT_DSH_RANK],
  ['.agents', 'project-agents', PROJECT_AGENTS_RANK],
] as const

/**
 * Publish the skill roots of one scanned directory (its `.dsh/skills` and
 * `.agents/skills`, each with the host's project ranks).
 * @param distro - the WSL distribution name.
 * @param linuxDir - the scanned directory's Linux path.
 * @param io - filesystem face.
 * @param markers - the markers worth probing. The walk narrows this to the ones
 *   its listing actually showed, because each probe is a round trip and a
 *   directory without a `.dsh` entry cannot hold `.dsh/skills`.
 * @returns the directory's skill roots that exist.
 */
async function skillRootsOfDirectory(
  distro: string,
  linuxDir: string,
  io: WslSkillIo,
  markers: readonly string[] = PROJECT_SKILL_MARKERS.map(([marker]) => marker),
): Promise<SkillRoot[]> {
  const result: SkillRoot[] = []
  for (const [marker, source, rank] of PROJECT_SKILL_MARKERS) {
    if (!markers.includes(marker)) continue
    const path = readablePath(distro, posix.join(linuxDir, marker, 'skills'))
    try {
      const info = await io.stat(path)
      if (info.isDirectory()) result.push({ path, source, rank })
    } catch {
      // Absent skills directory: nothing to publish.
    }
  }
  return result
}

/** List one skills directory's entries (directory bundles and flat `.md` skills). */
async function listSkillEntries(root: SkillRoot, io: WslSkillIo): Promise<SkillEntry[]> {
  let dirents: Dirent[]
  try {
    dirents = await io.readdir(root.path, { withFileTypes: true })
  } catch {
    return []
  }
  const entries: SkillEntry[] = []
  for (const entry of dirents) {
    if (entry.isDirectory()) {
      entries.push({ name: entry.name, kind: 'bundle', path: joinWindowsPath(root.path, entry.name, 'SKILL.md') })
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      entries.push({ name: entry.name.slice(0, -3), kind: 'flat', path: joinWindowsPath(root.path, entry.name) })
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * The published shape of one skills directory: its path, then each skill's name,
 * kind and modification stamp.
 *
 * The stamp is what makes an edit to an *existing* skill visible: the catalog the
 * model sees is rebuilt only when the registry's revision moves, and a directory
 * listing alone cannot tell a rewritten `SKILL.md` from an untouched one. One
 * `stat` per skill file (never a read) is the whole cost, and a file that cannot
 * be stamped reports the same `gone` marker on every pass, so a substrate that
 * does not expose modification times simply never triggers on content.
 * @param root - the skills directory.
 * @param entries - its entries, as just listed.
 * @param io - filesystem face.
 * @returns the deterministic shape string for this directory.
 */
async function shapeOfRoot(root: SkillRoot, entries: readonly SkillEntry[], io: WslSkillIo): Promise<string> {
  const stamps = await Promise.all(entries.map(async (entry) => {
    try {
      const info = await io.stat(entry.path)
      return `${entry.name}:${entry.kind}:${Math.trunc(info.mtimeMs ?? 0)}:${info.size ?? 0}`
    } catch {
      return `${entry.name}:${entry.kind}:gone`
    }
  }))
  return `${root.path}\u0001${stamps.sort().join(',')}`
}

/** Read and parse one skill file; `undefined` when missing or unparsable. */
async function readSkill(path: string, io: WslSkillIo, signal?: AbortSignal): Promise<ParsedSkill | undefined> {
  signal?.throwIfAborted()
  let raw: string
  try {
    raw = await io.readFile(path, { encoding: 'utf8' })
  } catch {
    return undefined
  }
  signal?.throwIfAborted()
  return parseSkillFrontmatter(raw)
}

/**
 * Parse the frontmatter subset skill files use: `---` fenced YAML with
 * `name` / `description` / `whenToUse` / `user-invocable` /
 * `disable-model-invocation`. Single-line scalars and block scalars
 * (`|` literal, `>` folded) are understood; anything else is skipped,
 * matching the shipped provider's leniency: a bad file must not fail
 * the catalog.
 */
function parseSkillFrontmatter(raw: string): ParsedSkill | undefined {
  // Windows editors save UTF-8 with a BOM; a leading BOM must not make the
  // opening `---` line unmatchable and silently drop the skill.
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1)
  const firstLineEnd = raw.indexOf('\n')
  if (firstLineEnd < 0) return undefined
  if (raw.slice(0, firstLineEnd).replace(/\r$/, '') !== '---') return undefined
  const start = firstLineEnd + 1
  const closing = findFrontmatterEnd(raw, start)
  if (closing === undefined) return undefined
  const lines = raw.slice(start, closing).split('\n')
  const fields = new Map<string, string>()
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').replace(/\r$/, '')
    const block = /^([A-Za-z0-9-]+):\s*([|>])[+-]?\s*$/.exec(line)
    if (block !== null) {
      const value = parseBlockScalar(lines, index, block[2] === '>')
      index = value.nextLineIndex
      if (value.text !== '') fields.set(block[1] ?? '', value.text)
      continue
    }
    const match = /^([A-Za-z0-9-]+):\s*(.*)$/.exec(line)
    if (match === null) continue
    const value = match[2]?.trim() ?? ''
    if (value !== '') fields.set(match[1] ?? '', unquote(value))
  }
  const name = fields.get('name') ?? ''
  const description = fields.get('description') ?? ''
  if (!SKILL_NAME.test(name) || description === '') {
    return undefined
  }
  const whenToUse = fields.get('whenToUse')
  return {
    name,
    description,
    ...whenToUse !== undefined && whenToUse !== '' ? { whenToUse } : {},
    invocation: {
      modelInvocable: !frontmatterBoolean(fields, 'disable-model-invocation'),
      userInvocable: frontmatterBoolean(fields, 'user-invocable', true),
    },
    // `findFrontmatterEnd` returns the index of the body's FIRST character
    // (the newline after the closing `---` plus one), so slicing at `closing`
    // is what keeps it: `closing + 1` dropped the body's first character and
    // made the byte after the delimiter look like the body.
    content: raw.slice(closing).trim(),
  }
}

/**
 * Collect a YAML block scalar (`key: |` literal or `key: >` folded) starting
 * at `startIndex`'s following lines. The block runs until the first
 * non-indented, non-blank line; its common indentation is stripped.
 * @returns the scalar text and the index of the last consumed line.
 */
function parseBlockScalar(
  lines: string[],
  startIndex: number,
  folded: boolean,
): { text: string; nextLineIndex: number } {
  const collected: string[] = []
  let indent: string | undefined
  let index = startIndex
  while (index + 1 < lines.length) {
    index += 1
    const next = (lines[index] ?? '').replace(/\r$/, '')
    if (next.trim() === '') {
      collected.push('')
      continue
    }
    const indented = /^([ \t]+)(.*)$/.exec(next)
    if (indented === null) {
      index -= 1
      break
    }
    const lead = indented[1] ?? ''
    const rest = indented[2] ?? ''
    indent ??= lead
    collected.push(lead.startsWith(indent) ? rest : lead.replace(/^[ \t]+/, '') + rest)
  }
  while (collected.length > 0 && collected[collected.length - 1] === '') collected.pop()
  const text = (folded ? collected.filter(line => line !== '').join(' ') : collected.join('\n')).trim()
  return { text, nextLineIndex: index }
}

/** Locate the closing `---` line of a frontmatter block. */
function findFrontmatterEnd(raw: string, start: number): number | undefined {
  let lineStart = start
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline
    if (raw.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') return lineEnd + 1
    if (nextNewline < 0) return undefined
    lineStart = nextNewline + 1
  }
  return undefined
}

/** Strip one level of matching quotes from a scalar value. */
function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1)
    }
  }
  return value
}

/** Boolean semantics for `user-invocable` / `disable-model-invocation` (matches the host parser). */
function frontmatterBoolean(fields: Map<string, string>, key: string, dflt = false): boolean {
  const value = fields.get(key)
  if (value === undefined) return dflt
  switch (value.toLowerCase()) {
    case 'true':
    case 'yes':
    case 'on':
    case '1':
      return true
    case 'false':
    case 'no':
    case 'off':
    case '0':
      return false
    default:
      return dflt
  }
}

/**
 * The WSL workspace skill provider. Registered on the host's `ctx.skills`
 * registry; serves only lookups whose cwd is a WSL UNC workspace path.
 *
 * Completed `list()` lookups are cached per scan root and served as-is: a lookup
 * is on the session's request path, and re-walking the tree there is what made
 * every turn in a large workspace wait for a 4096-directory scan of the 9P
 * share. `get()` always re-reads the skill file so body edits are picked up
 * immediately.
 *
 * A scan root that has been served is re-checked every REFRESH_POLL_MS: the
 * host cannot watch a `\\wsl.localhost\…` path (which is why the generated
 * preset pins `watch: false`), so this provider watches for it instead. A
 * changed directory listing clears the cache and calls `control.invalidate()`,
 * which bumps the registry's revision; the catalog middleware re-collects on
 * the session's next request, so a skill added mid-session reaches the model
 * without starting a new session, and the cache is only ever refilled by a
 * lookup the detector has already invalidated.
 */
export class WslSkillsProvider {
  readonly name = 'wsl-workspace'
  private readonly control: WslSkillProviderControl
  private readonly io: WslSkillIo
  private readonly refreshMs: number
  /** Cheap polls between two full discovery walks (at least one). */
  private readonly walkEveryPolls: number
  /** The published catalog per scan root, served until its detector drops it. */
  private readonly cache = new Map<string, WslSkillCandidate[]>()
  /** A deterministic budget cut would otherwise repeat on every lookup and every background walk. */
  private truncationWarned = false
  /** One change detector per served scan root, keyed like {@link cache}. */
  private readonly detectors = new Map<string, {
    timer: ReturnType<typeof setInterval>
    signature: string
    roots: readonly SkillRoot[]
    polls: number
    /** True while a poll is still in flight, so a slow pass cannot stack up. */
    busy: boolean
    suspended: boolean
  }>()

  constructor(
    control: WslSkillProviderControl,
    io: WslSkillIo = nodeSkillIo,
    refreshMs: number = REFRESH_POLL_MS,
    discoveryMs: number = DISCOVERY_POLL_MS,
  ) {
    this.control = control
    this.io = io
    this.refreshMs = refreshMs
    // Counted in polls rather than read off the clock: a poll is what the
    // cadence is measured in, and an injected clock (tests) may stand still.
    this.walkEveryPolls = Math.max(1, Math.round(discoveryMs / refreshMs))
    control.signal.addEventListener('abort', () => {
      for (const detector of this.detectors.values()) clearInterval(detector.timer)
      this.detectors.clear()
      this.cache.clear()
    }, { once: true })
  }

  /**
   * Name a budget-truncated catalog once per provider lifetime. A deterministic cap produces
   * the same partial list on every turn and background walk, so repeating it would turn a real
   * omission into log noise; one sentence names which budget cut the walk short.
   * @param truncated - budgets that left part of the tree unvisited in this walk.
   */
  private warnIfTruncated(truncated: readonly SkillTruncationKind[]): void {
    if (this.truncationWarned || truncated.length === 0 || this.control.warn === undefined) return
    this.truncationWarned = true
    const labels: Record<SkillTruncationKind, string> = {
      visited: `directory visit budget (${MAX_VISITED_DIRECTORIES})`,
      roots: `skill root budget (${MAX_SKILL_ROOTS})`,
      links: `symlink resolution budget (${MAX_LINK_RESOLUTIONS})`,
    }
    this.control.warn(
      `dsh-wsl-workspace: WSL skill catalog is partial — hit ${truncated.map(kind => labels[kind]).join(' and ')}; `
      + 'this is a bounded view, not the whole tree. Narrow the workspace or raise the scan budget.',
    )
  }

  /**
   * Discover nested project skills for a WSL UNC session workspace.
   * @param options - lookup options; `cwd` selects the WSL workspace.
   * @returns candidates for every `.dsh/skills` / `.agents/skills` under the
   *   session's scan root — the nearest `.git` ancestor of the cwd, else the
   *   cwd itself — or an empty array for non-WSL lookups.
   */
  async list(options: WslSkillLookupOptions): Promise<WslSkillCandidate[]> {
    this.control.signal.throwIfAborted()
    options.signal?.throwIfAborted()
    const workspace = workspaceOf(options.cwd)
    if (workspace === null) return []
    const unc = { distro: workspace.distro, linuxPath: workspace.linuxPath }
    // Host parity: the session's project root is the nearest `.git` ancestor
    // of the cwd, so lookups from inside a project subtree still see that
    // project's skills; nested projects below it join via the bounded BFS.
    // Without a `.git` ancestor the session cwd itself is the scan root (the
    // issue #10 workspace layout).
    const scanRoot = (await nearestGitAncestor(unc.distro, unc.linuxPath, this.io)) ?? unc.linuxPath
    const cacheKey = `${unc.distro}\u0000${scanRoot}`
    const cached = this.cache.get(cacheKey)
    if (cached !== undefined && !this.detectors.get(cacheKey)?.suspended) {
      // Published already: serve it without touching the share again. The
      // detector this lookup once started is what notices a change, and it
      // drops this entry before the next request can be served from it.
      this.cache.delete(cacheKey)
      this.cache.set(cacheKey, cached)
      return [...cached]
    }
    const discovery = await discoverSkillRoots(unc.distro, scanRoot, this.io)
    this.warnIfTruncated(discovery.truncated)
    const roots = discovery.roots
    const candidates: WslSkillCandidate[] = []
    const seenSkills = new Set<string>()
    // The catalog's shape (roots, entry names, kinds and one modification stamp
    // per skill file) is collected as the candidates are built, so the change
    // detector starts from what this lookup actually saw instead of paying for a
    // second walk and a second round of stats.
    const signature: string[] = []
    for (const root of roots) {
      const entries = await listSkillEntries(root, this.io)
      signature.push(await shapeOfRoot(root, entries, this.io))
      for (const entry of entries) {
        options.signal?.throwIfAborted()
        const parsed = await readSkill(entry.path, this.io, options.signal)
        if (parsed === undefined) continue
        // A project reachable through both its real path and a directory
        // symlink yields aliasing roots whose locators differ; publish each
        // distinct (name, body) once so the catalog shows no duplicates.
        const fingerprint = `${parsed.name}\u0000${parsed.content}`
        if (seenSkills.has(fingerprint)) continue
        seenSkills.add(fingerprint)
        candidates.push({
          name: parsed.name,
          description: parsed.description,
          ...parsed.whenToUse !== undefined ? { whenToUse: parsed.whenToUse } : {},
          invocation: parsed.invocation,
          source: root.source,
          provider: this.name,
          rank: root.rank,
          locator: {
            path: entry.path,
            directory: entry.kind === 'bundle'
              ? joinWindowsPath(entry.path, '..')
              : root.path,
          },
          path: entry.path,
        })
      }
    }
    this.control.signal.throwIfAborted()
    options.signal?.throwIfAborted()
    this.cache.set(cacheKey, candidates)
    while (this.cache.size > CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined) break
      this.cache.delete(oldest)
      const old = this.detectors.get(oldest)
      if (old !== undefined) clearInterval(old.timer)
      this.detectors.delete(oldest)
    }
    this.watch(cacheKey, unc.distro, scanRoot, signature.join('\u0002'), roots)
    // A copy, so a caller that mutates the list it got cannot poison the cache.
    return [...candidates]
  }

  /**
   * Keep one scan root's catalog honest for as long as this provider is
   * registered: the host cannot watch a UNC workspace, so the provider polls the
   * shape it just published and, on any difference, drops its own cache and asks
   * the registry to re-collect for the session's next request.
   *
   * Two passes keep that affordable: the cheap one (every
   * {@link REFRESH_POLL_MS}) re-reads the skills directories already published
   * and re-stats their skill files, so an added, removed or edited skill is
   * noticed on its own; the full re-discovery walk (every
   * {@link DISCOVERY_POLL_MS}) is what can find a skills directory that did not
   * exist before. Neither pass reads a skill file: the description the catalog
   * shows changes only through the registry's revision.
   * @param cacheKey - this provider's key for the scan root.
   * @param distro - the WSL distribution.
   * @param scanRoot - the Linux path the lookup scanned.
   * @param signature - the shape the lookup just published.
   * @param roots - the skills directories that lookup found.
   */
  private watch(cacheKey: string, distro: string, scanRoot: string, signature: string, roots: readonly SkillRoot[]): void {
    const existing = this.detectors.get(cacheKey)
    if (existing !== undefined) clearInterval(existing.timer)
    const detector = {
      timer: setInterval(() => void this.detect(cacheKey, distro, scanRoot), this.refreshMs),
      signature,
      roots,
      polls: 0,
      busy: false,
      suspended: false,
    }
    // A pending poll must never hold the host process open (or outlive it).
    if (typeof detector.timer.unref === 'function') detector.timer.unref()
    this.detectors.set(cacheKey, detector)
  }

  /** One poll: the cheap pass always, the discovery walk on its own cadence. */
  private async detect(cacheKey: string, distro: string, scanRoot: string): Promise<void> {
    const detector = this.detectors.get(cacheKey)
    if (detector === undefined || this.control.signal.aborted) return
    // Preserve a slow pass across timer ticks. One pass at a time per root.
    if (detector.busy) return
    detector.busy = true
    const scan = new AbortController()
    const scope = AbortSignal.any([this.control.signal, scan.signal])
    const { guarded, current } = backgroundIo(this.io, distro, scope, () =>
      !this.control.signal.aborted && this.detectors.get(cacheKey) === detector)
    try {
      // Keep a missed full walk due until it finishes, so the first live
      // poll after suspension can discover a newly created skill directory.
      const walk = detector.suspended || ++detector.polls >= this.walkEveryPolls
      let signature: string
      try {
        const discovered = walk ? await discoverSkillRoots(distro, scanRoot, guarded) : undefined
        if (!current()) return
        signature = await this.shape(discovered?.roots ?? detector.roots, guarded)
        if (!current()) return
        this.warnIfTruncated(discovered?.truncated ?? [])
        if (discovered !== undefined) {
          detector.roots = discovered.roots
          detector.polls = 0
        }
      } catch {
        // A transient read failure keeps the last known shape and retries.
        return
      }
      if (signature === detector.signature) return
      // Only published entries need a watcher. Retire it before notifying a registry
      // that can immediately request a new list and start a fresh detector.
      clearInterval(detector.timer)
      this.detectors.delete(cacheKey)
      this.cache.delete(cacheKey)
      this.control.invalidate()
    } finally {
      detector.suspended = !current()
      scan.abort()
      detector.busy = false
    }
  }

  /** The shape of one root set: paths, entry names, kinds and file stamps. */
  private async shape(roots: readonly SkillRoot[], io: WslSkillIo): Promise<string> {
    const parts: string[] = []
    for (const root of roots) {
      parts.push(await shapeOfRoot(root, await listSkillEntries(root, io), io))
    }
    return parts.join('\u0002')
  }

  /**
   * Load a complete skill body for a previously listed candidate.
   * @param candidate - the candidate this provider returned.
   * @param options - lookup options whose signal cancels the read.
   * @returns the full skill, or `undefined` if the file disappeared.
   */
  async get(candidate: WslSkillCandidate, options: WslSkillLookupOptions): Promise<WslSkillDefinition | undefined> {
    this.control.signal.throwIfAborted()
    const parsed = await readSkill(candidate.locator.path, this.io, options.signal)
    if (parsed === undefined || parsed.name !== candidate.name) return undefined
    return {
      name: parsed.name,
      description: parsed.description,
      ...parsed.whenToUse !== undefined ? { whenToUse: parsed.whenToUse } : {},
      invocation: parsed.invocation,
      source: candidate.source,
      provider: candidate.provider,
      rank: candidate.rank,
      locator: candidate.locator,
      path: candidate.path,
      content: parsed.content,
    }
  }
}
