/**
 * Per-workspace WSL credentials (host side only). The dialog stores the
 * optional Linux username of a WSL workspace under the harness home; the
 * per-session env contributor and the WSL shell executor read it back so
 * `wsl.exe -u <username>` can run commands as that user. Keys are canonical
 * UNC workspace paths. This module touches node builtins, so the browser
 * half never imports it.
 * @module dsh-wsl-workspace/shared/wsl-credentials
 */

import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { canonicalWindowsPath, canonicalWslUnc, isValidWslUsername, parseWslUnc, preferredDrivePaths, sameDistro } from './paths.ts'

export { canonicalWslUnc }

/** One workspace's stored credentials. */
interface WorkspaceEntry {
  /** The Linux user bash runs as inside the distribution (absent = distro default). */
  username?: string
  /**
   * The WSL distribution of a Windows-drive workspace (`/mnt/<drive>` path).
   * 9P cannot serve drvfs mounts, so such workspaces register under their
   * Windows drive path; this entry is what the per-session env contributor
   * uses to hand a distro to the shell executor.
   */
  distro?: string
  /**
   * The registered directory's creation time, in milliseconds. The store is
   * keyed by a path STRING, so deleting the directory and creating one with the
   * same name hits the same key — which is how issue #129's repro step 2 read as
   * "the new folder inherited the old one's WSL mode". This stamp is what tells
   * the two directories apart; absent on records written before it existed, and
   * never trusted for a UNC record (a 9P `stat` is not worth the latency here).
   */
  born?: number
  /** An explicit UNC exit is independent of whether a username was ever stored. */
  autoBind?: false
}

/** The stored form: canonical UNC or Windows drive workspace path → credentials. */
type WorkspaceStore = Record<string, WorkspaceEntry>

/** The store file lives under the harness home so both host halves share it. */
function storePath(): string {
  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(dshHome, 'wsl-workspaces.json')
}

/** A missing file is the only safe starting point for an empty store. */
function readBytes(): Buffer | undefined {
  const file = storePath()
  const entry = lstatSync(file, { throwIfNoEntry: false })
  if (!entry) return undefined
  if (!entry.isFile()) throw new Error('Expected a regular workspace file')
  return readFileSync(file)
}

function validEntry(path: string, value: unknown): value is WorkspaceEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { username, distro, born, autoBind } = value as WorkspaceEntry
  if (username !== undefined && (typeof username !== 'string' || !isValidWslUsername(username))) return false
  if (canonicalWslUnc(path) !== null) {
    return distro === undefined && born === undefined
      && (autoBind === false ? username === undefined : autoBind === undefined && username !== undefined)
  }
  return canonicalWindowsPath(path) !== null && typeof distro === 'string' && distro.trim() !== ''
    && autoBind === undefined && (born === undefined || Number.isFinite(born))
}

function readStore(): { store: WorkspaceStore; original: Buffer | undefined } {
  try {
    const original = readBytes()
    if (original === undefined) return { store: {}, original }
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(original))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || !Object.entries(parsed).every(([path, value]) => validEntry(path, value))) {
      throw new Error('Invalid workspace records')
    }
    const store = parsed as WorkspaceStore
    migrateDriveKeys(store)
    return { store, original }
  } catch {
    throw new Error('wsl-workspace: cannot read wsl-workspaces.json. Check access or back up and repair the file before retrying.')
  }
}

/** Fold a single old drive spelling in memory. Conflicts must stay addressable
 * by their original keys for explicit removal, regardless of insertion order. */
function migrateDriveKeys(store: WorkspaceStore): void {
  for (const [key, path] of preferredDrivePaths(Object.keys(store))) {
    if (path === null || path === key) continue
    const entry = store[path]
    if (entry === undefined) continue
    store[key] = entry
    delete store[path]
  }
}

/**
 * The creation time of the directory a drive key names right now, in milliseconds,
 * or undefined when no directory answers.
 *
 * Absent says nothing about the record, and that is deliberate: a drive that is not
 * mounted this moment, a share that is briefly down, and a folder the user has not
 * recreated yet all read the same way as "gone", and a read of the store must not
 * destroy a working registration because of them. Only the positive form below — a
 * directory is there, and it is not the one that was registered — retires anything.
 * @param path - the store key (a canonical Windows drive path).
 * @returns the birthtime, or undefined.
 */
function directoryBorn(path: string): number | undefined {
  try {
    const stat = statSync(path)
    return stat.isDirectory() ? Math.round(stat.birthtimeMs) : undefined
  } catch {
    return undefined
  }
}

/** Keep old spellings addressable without silently merging different users. */
function uncKeys(store: WorkspaceStore, key: string): string[] {
  const target = parseWslUnc(key)
  if (!target) return []
  return Object.keys(store).filter(path => {
    const candidate = parseWslUnc(path)
    return candidate?.linuxPath === target.linuxPath && sameDistro(candidate.distro, target.distro)
  })
}

function hasConflictingAlias(store: WorkspaceStore, key: string): boolean {
  return Object.keys(store).some(path => path !== key && canonicalWindowsPath(path) === key)
}

/** Serialize writers, reject stale snapshots and replace only a verified, complete file. */
function writeStore(store: WorkspaceStore, original: Buffer | undefined): void {
  const file = storePath()
  const lock = file + '.lock'
  const temp = join(lock, 'new.json')
  mkdirSync(dirname(file), { recursive: true })
  try {
    mkdirSync(lock, { mode: 0o700 })
  } catch {
    throw new Error('wsl-workspace: cannot lock wsl-workspaces.json. Retry or check permissions and stale locks after closing all hosts.')
  }
  try {
    const bytes = Buffer.from(JSON.stringify(store, null, 2) + '\n')
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush: true })
    if (!bytes.equals(readFileSync(temp))) throw new Error('wsl-workspace: incomplete workspace file')
    const current = readBytes()
    if (original === undefined ? current !== undefined : !current?.equals(original)) {
      throw new Error('wsl-workspace: wsl-workspaces.json changed. Reload before retrying.')
    }
    renameSync(temp, file)
  } finally {
    if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp)
    rmdirSync(lock)
  }
}

/**
 * The store as the file system supports it right now.
 *
 * A drive-shaped record is dropped when a directory answers to its path but is not
 * the directory that was registered — a different creation time means the folder in
 * `F:\proj` is a NEW folder that happens to wear the old one's name, which is issue
 * #129's repro step 2 reading as "the new project inherited the old one's WSL mode".
 * The drop is written back, so the client's next read sees one fewer workspace
 * instead of re-deciding it per lookup.
 *
 * What does NOT drop a record: the directory being absent. That reads identically for
 * "the user deleted it" and "this drive is not mounted right now", and the second is
 * a working registration a cold read would destroy. Deleting the workspace in the
 * host is the exit for the first, and the client reconciles it (see `src/client/index.ts`).
 * UNC records are left alone either way: their share is the distribution's own, and a
 * 9P `stat` per read is not a price worth paying when the reported symptom is about drive paths.
 * @returns the surviving records, and the keys retired on the way.
 */
function liveStore(): { store: WorkspaceStore; dropped: string[] } {
  const { store, original } = readStore()
  const dropped: string[] = []
  for (const [key, entry] of Object.entries(store)) {
    // A record stamped before this field existed has nothing to compare against, and a
    // record without a distro is a UNC one; neither is this function's business.
    if (entry.distro === undefined || entry.born === undefined) continue
    const born = directoryBorn(key)
    if (born !== undefined && born !== entry.born) {
      delete store[key]
      dropped.push(key)
    }
  }
  if (dropped.length > 0) {
    // Expiry can leave one surviving legacy spelling. Resolve it on this read.
    migrateDriveKeys(store)
    writeStore(store, original)
  }
  return { store, dropped }
}

/**
 * A UNC workspace names its own distribution. On a drive, a tool may override
 * the registered distribution, but the registered user belongs to that distro.
 * Prefer an exact UNC registration over a matching host environment.
 */
export function workspaceTarget(cwd: string | undefined, configured?: string) {
  const path = cwd ?? ''
  const unc = parseWslUnc(path)
  if (unc) {
    return { distro: unc.distro, username: getWorkspaceUsername(path) ?? ambientUser(unc.distro) }
  }
  const stored = getWindowsWorkspace(path)
  const distro = configured?.trim() || stored?.distro || undefined
  return { distro, username: sameDistro(distro, stored?.distro) ? stored?.username : undefined }
}

/** An unscoped user is a supported override. A scoped user stays in its own distribution. */
export function sessionUsername(distro: string, env: NodeJS.ProcessEnv | undefined): string | undefined {
  const source = env?.DSH_WSL_DISTRO?.trim()
  return !source || sameDistro(source, distro) ? env?.DSH_WSL_USER : undefined
}

function ambientUser(distro: string) {
  const user = sessionUsername(distro, process.env)
  return user && isValidWslUsername(user) ? user : undefined
}

/** One-shot and persistent Bash skip invalid candidates. The PTY relay rejects them explicitly. */
export function shellUsername(distro: string, env: NodeJS.ProcessEnv | undefined, stored?: string, configured?: string) {
  return [sessionUsername(distro, env), stored, configured].find(value => value !== undefined && isValidWslUsername(value))
}

/**
 * Read the stored username for a WSL workspace.
 * @param uncPath - the workspace path (any accepted WSL UNC spelling).
 * @returns the username, or undefined when none is stored.
 */
export function getWorkspaceUsername(uncPath: string): string | undefined {
  return uncUsername(uncPath, false)
}

/**
 * Native Git, Forge and deferred cleanup receive a path without a session.
 * Use the deepest registered ancestor, including for a custom checkout pool.
 * Never case-fold Linux segments or guess the user of overlapping aliases.
 */
export function worktreeUsername(path: string): string | undefined {
  const unc = parseWslUnc(path)
  if (!unc) return undefined
  return uncUsername(path, true) ?? ambientUser(unc.distro)
}

function uncUsername(path: string, inherit: boolean): string | undefined {
  const target = parseWslUnc(path)
  if (!target) return undefined
  const { store } = readStore()
  let depth = -1
  let username: string | undefined
  let conflict = false
  for (const [key, entry] of Object.entries(store)) {
    if (entry.autoBind === false) continue
    const candidate = parseWslUnc(key)
    if (!candidate || !sameDistro(candidate.distro, target.distro)) continue
    const root = candidate.linuxPath
    if (root.length < depth) continue
    if (root !== target.linuxPath && (!inherit || !target.linuxPath.startsWith(root === '/' ? '/' : root + '/'))) continue
    const user = entry.username || undefined
    conflict = root.length === depth && (conflict || username !== user)
    depth = root.length
    username = user
  }
  if (conflict) throw new Error('wsl-workspace: remove the duplicate UNC alias before running commands')
  if (username && !isValidWslUsername(username)) throw new Error('Invalid worktree user')
  return username
}

/**
 * Store (or clear) the username of a WSL workspace.
 * @param uncPath - the workspace path (any accepted WSL UNC spelling).
 * @param username - the username; empty or undefined clears the stored value.
 */
export function setWorkspaceUsername(uncPath: string, username: string | undefined): void {
  const canonical = canonicalWslUnc(uncPath)
  if (canonical === null) throw new Error('wsl-workspace: workspace path is not a WSL UNC path')
  const { store, original } = readStore()
  const matches = uncKeys(store, canonical)
  if (matches.length > 1) throw new Error('wsl-workspace: remove the duplicate UNC alias before updating')
  const key = matches[0] ?? canonical
  if (username === undefined || username.trim() === '') {
    delete store[key]
  } else {
    const trimmed = username.trim()
    if (!isValidWslUsername(trimmed)) {
      throw new Error('wsl-workspace: username must match the Linux username pattern [A-Za-z_][A-Za-z0-9_.-]*')
    }
    store[key] = { username: trimmed }
  }
  writeStore(store, original)
}

/**
 * Register the WSL distribution (and optional Linux username) of a
 * Windows-drive workspace (`/mnt/<drive>` path). Keys are canonical Windows
 * drive paths; the per-session env contributor reads the entry back so
 * `wsl.exe -d <distro>` can run when the session cwd is a drive path.
 * @param winPath - the Windows drive path (any spelling).
 * @param distro - the WSL distribution the workspace belongs to.
 * @param username - optional Linux username (distro default when absent).
 */
export function registerWindowsWorkspace(winPath: string, distro: string, username: string | undefined): void {
  const key = canonicalWindowsPath(winPath)
  if (key === null) throw new Error('wsl-workspace: workspace path is not a Windows drive path')
  const entry: WorkspaceEntry = { distro }
  if (username !== undefined && username.trim() !== '') {
    const trimmed = username.trim()
    if (!isValidWslUsername(trimmed)) {
      throw new Error('wsl-workspace: username must match the Linux username pattern [A-Za-z_][A-Za-z0-9_.-]*')
    }
    entry.username = trimmed
  }
  const { store, original } = readStore()
  if (hasConflictingAlias(store, key)) throw new Error('wsl-workspace: remove the duplicate drive alias before registering')
  store[key] = entry
  // Stamp the directory this registration was made for, so a same-name
  // replacement is recognised as a different folder (see {@link WorkspaceEntry.born}).
  // No directory answers to the key, so there is nothing to be born of: leave the
  // field absent rather than stamping a guess, and the record simply never expires.
  const born = directoryBorn(key)
  if (born !== undefined) entry.born = born
  writeStore(store, original)
}

/**
 * Read the stored credentials of a Windows-drive workspace.
 * @param winPath - the Windows drive path (any spelling).
 * @returns the stored entry, or undefined when none is registered — including when
 * a record exists but a different directory now answers to its path.
 */
export function getWindowsWorkspace(winPath: string): WorkspaceEntry | undefined {
  const key = canonicalWindowsPath(winPath)
  if (key === null) return undefined
  return liveStore().store[key]
}

/**
 * Remove one workspace's registration, whichever dialog route wrote it.
 *
 * The store had exactly one exit before this function: `setWorkspaceUsername`'s
 * `delete`, which resolves its key through `canonicalWslUnc()` and therefore
 * throws on a drive key. A `/mnt/<drive>` workspace written by `registerWindows`
 * had no way back out — deleting the session, deleting the workspace in the host,
 * and deleting the directory itself all leave the record behind, and the client
 * re-binds every new session from it (issue #129).
 * @param path - a WSL UNC path or a Windows drive path, in any spelling.
 * @returns the key removed from the store, or null when the path names neither.
 */
export function unregisterWorkspace(path: string, disableAutoBind = false): string | null {
  const key = canonicalWslUnc(path) ?? canonicalWindowsPath(path)
  if (key === null) return null
  const { store, original } = readStore()
  const aliases = uncKeys(store, key)
  if (aliases.length > 1 && !aliases.includes(path)) {
    throw new Error('wsl-workspace: remove the duplicate UNC alias by its exact stored path')
  }
  let removed = aliases.length > 1 ? path : aliases[0] ?? key
  if (aliases.length === 0 && hasConflictingAlias(store, key)) {
    if (path === key || !Object.hasOwn(store, path)) throw new Error('wsl-workspace: remove the duplicate drive alias first')
    removed = path
  }
  if (disableAutoBind && canonicalWslUnc(path) !== null) {
    if (aliases.length > 1) throw new Error('wsl-workspace: remove duplicate UNC aliases before exiting')
    store[removed] = { autoBind: false }
  } else {
    if (!Object.hasOwn(store, removed)) return null
    delete store[removed]
  }
  writeStore(store, original)
  return removed
}

/** Every stored workspace key (canonical UNC and Windows drive paths). */
export function listWorkspaceKeys(): string[] {
  return Object.entries(liveStore().store).filter(([, entry]) => entry.autoBind !== false).map(([path]) => path)
}

/** One stored workspace as the client reads it back. */
export interface WorkspaceRecord {
  autoBind?: false
  /** The store key: a canonical UNC path or a canonical Windows drive path. */
  path: string
  /** The WSL distribution, present for a `/mnt/<drive>` workspace. */
  distro?: string
  /** The Linux user bash runs as, when one is configured. */
  username?: string
}

/**
 * Every stored workspace with its credentials.
 *
 * The client half needs more than the keys: to translate a file reference it has
 * to know which distribution a `/mnt/<drive>` workspace belongs to, because a
 * path outside the drive mounts can only be opened through that distribution's
 * UNC share. The keys alone cannot say.
 * @returns one record per stored workspace whose directory still answers as the
 * registered one (a folder replaced by a newer one retires its record here).
 */
export function listWorkspaceRecords(includeDisabled = false): WorkspaceRecord[] {
  const entries = Object.entries(liveStore().store)
  return entries.filter(([, entry]) => includeDisabled || entry.autoBind !== false).map(([path, entry]) => {
    if (entry.autoBind === false) return { path, autoBind: false }
    const record: WorkspaceRecord = { path }
    if (entry.distro !== undefined && entry.distro !== '') record.distro = entry.distro
    if (entry.username !== undefined && entry.username !== '') record.username = entry.username
    return record
  })
}
