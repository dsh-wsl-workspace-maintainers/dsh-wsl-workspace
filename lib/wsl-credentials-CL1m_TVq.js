import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
//#region src/shared/paths.ts
/** The two UNC hosts WSL exposes a distribution's filesystem under. */
const UNC_HOSTS = ["wsl.localhost", "wsl$"];
/**
* Parse a WSL UNC path into its distro and Linux path. Accepts the WSL2
* `\\wsl.localhost\<distro>\<linux>` form, the legacy `\\wsl$\<distro>\<linux>`
* interop form, and forward-slash spellings of either.
* @param raw - candidate absolute path.
* @returns the parsed target, or null when the path is not a WSL UNC.
*/
function parseWslUnc(raw) {
	const normalized = raw.replace(/\\/g, "/").replace(/\/\/+/g, "//");
	if (!normalized.startsWith("//")) return null;
	const segments = normalized.slice(2).split("/");
	const host = (segments[0] ?? "").toLowerCase();
	if (!UNC_HOSTS.includes(host)) return null;
	const distro = segments[1] ?? "";
	if (distro === "") return null;
	return {
		distro,
		linuxPath: `/${segments.slice(2).filter((segment) => segment.length > 0).join("/")}`
	};
}
/**
* Translate a WSL UNC path to the absolute Linux path a process inside the
* distribution can open. Throws on non-WSL input: callers rely on this
* conversion to hand paths to the Linux world, so a silent pass-through
* would hand a Windows path to bash.
* @param uncPath - a path {@link parseWslUnc} accepts.
* @returns the absolute Linux path.
*/
function uncToLinux(uncPath) {
	const parts = parseWslUnc(uncPath);
	if (parts === null) throw new Error(`wsl-workspace: "${uncPath}" is not a WSL UNC path`);
	return parts.linuxPath;
}
/**
* Normalize a Linux absolute path for the Host: collapse repeated slashes and
* strip a trailing slash (root becomes `/`).
* @param path - absolute Linux path.
* @returns the normalized path.
*/
function normalizeLinuxPath(path) {
	const collapsed = path.replace(/\/+/g, "/");
	return collapsed === "/" ? "/" : collapsed.replace(/\/$/, "");
}
/**
* Whether a path is an absolute, non-empty Linux path.
* @param path - candidate.
* @returns whether it starts with `/` and contains no NUL.
*/
function isAbsoluteLinuxPath(path) {
	return path.startsWith("/") && !path.includes("\0");
}
/**
* Refuse a Linux backslash in a path being converted into backslash-separated UNC segments:
* `\` is an ordinary filename character in Linux but a segment separator in UNC, so mapping
* `/a/back\slash.txt` names a *different* file (`/a/back/slash.txt`) and breaks round-trip
* (`uncToLinux(joinUnc(p)) === p`). Extended-length paths do not escape this.
*/
function assertNoBackslash(linuxPath) {
	if (!linuxPath.includes("\\")) return;
	throw new Error(`wsl-workspace: a Linux path may not contain a backslash — the Windows share reads it as a directory separator, so this path would name a different file; use '/' in Linux paths: ${JSON.stringify(linuxPath)}`);
}
/**
* Refuse a Linux path that a file-access call through the Windows 9P share cannot open under the
* same name, instead of silently re-addressing or misreporting it as absent.
*
* Used at the file-open translation boundary (`WslFileSystem`), not by `joinUnc` itself:
* `joinUnc` also builds opaque reference-address strings (`dsh-resource://`) where characters
* like `?` and `#` are URL-encoded payload, not Win32 filename syntax, and must round-trip verbatim.
*
* - `\` would change segment boundaries (`assertNoBackslash`).
* - `" * ? < > |` and a trailing space in a segment are legal in Linux names, yet Win32 rejects or
*   trims them so the share answers "not found" for a file that exists.
*
* Where the name cannot be expressed, a named refusal that points to `bash` is the contract:
* the file must never be silently re-pointed, and "exists" must never be reported as "absent".
* @param linuxPath - the Linux path about to be opened through the Windows share.
*/
function assertShareSpellable(linuxPath) {
	assertNoBackslash(linuxPath);
	const illegal = /["*?<>|]/.exec(linuxPath);
	if (illegal !== null) throw new Error(`wsl-workspace: this Linux name contains ${JSON.stringify(illegal[0])}, which a Windows path cannot spell, so the share would answer "not found" for a file that exists; rename it or read it through bash: ${JSON.stringify(linuxPath)}`);
	if (linuxPath.split("/").some((segment) => segment.endsWith(" "))) throw new Error(`wsl-workspace: this Linux name ends a segment with a space, which a Windows path drops, so the share would answer "not found" for a file that exists; rename it or read it through bash: ${JSON.stringify(linuxPath)}`);
}
/**
* Join a distro and a Linux absolute path into the WSL2 UNC form used as the
* workspace identity (`\\wsl.localhost\<distro>\<linux>`, backslash segments).
* @param distro - distro name.
* @param linuxPath - absolute Linux path (leading `/`).
* @returns the UNC path.
*/
function joinUnc(distro, linuxPath) {
	if (!isAbsoluteLinuxPath(linuxPath)) throw new Error(`wsl-workspace: cannot map a non-absolute Linux path "${linuxPath}" to UNC`);
	assertNoBackslash(linuxPath);
	if (distro === "" || distro === "." || distro === ".." || /[\\/]/.test(distro)) throw new Error(`wsl-workspace: invalid distribution name "${distro}"`);
	const normalized = linuxPath.replace(/\/+/g, "/").replace(/\/$/, "");
	const windowsSegments = (normalized.startsWith("/") ? normalized.slice(1) : normalized).replace(/\//g, "\\");
	return `\\\\wsl.localhost\\${distro}${windowsSegments === "" ? "" : `\\${windowsSegments}`}`;
}
/** Shared by the browser and the store. Preserve case in the Linux directory. */
function canonicalWslUnc(path) {
	const parsed = parseWslUnc(path);
	return parsed === null ? null : joinUnc(parsed.distro, parsed.linuxPath);
}
/**
* Translate a Windows drive path to the drvfs mount path WSL distributions
* conventionally expose it at (`C:\foo` → `/mnt/c/foo`). Only single-letter
* drives under `/mnt` are mapped; custom mount points are out of scope.
* @param path - the candidate Windows path.
* @returns the `/mnt/<drive>/…` path, or `null` for non-drive paths.
*/
function windowsToMntPath(path) {
	const match = /^([A-Za-z]):[\\/](.*)$/.exec(path);
	if (match === null) return null;
	const rest = (match[2] ?? "").replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
	return `/mnt/${(match[1] ?? "").toLowerCase()}${rest === "" ? "" : `/${rest}`}`;
}
/** A Windows host directory names a Linux path, and only a WSL share names its distro. */
function hostDirectory(path) {
	const unc = parseWslUnc(path);
	if (unc) return unc;
	const linuxPath = windowsToMntPath(path);
	return linuxPath === null ? void 0 : {
		distro: void 0,
		linuxPath
	};
}
/** Tools that also accept an absolute Linux cwd leave its spelling intact. */
function linuxDirectory(path) {
	if (!path) return void 0;
	return hostDirectory(path)?.linuxPath ?? (isAbsoluteLinuxPath(path) ? path : void 0);
}
/**
* Translate a `/mnt/<drive>/…` path back to its Windows drive path.
* @param linuxPath - the candidate Linux path.
* @returns the `X:\…` drive path, or `null` when the path is not a drvfs mount.
*/
function mntToWindowsPath(linuxPath) {
	const match = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(linuxPath);
	if (match === null) return null;
	const rest = (match[2] ?? "").replace(/\//g, "\\");
	return `${(match[1] ?? "").toUpperCase()}:\\${rest}`;
}
/**
* Canonical Windows drive path for store keys and cross-realm identity:
* separators unified to `\`, trailing separator stripped, and the WHOLE path
* lowercased — Windows paths compare case-insensitively, and the workspace
* registry may realpath a different casing than the caller spelled (8.3 or
* on-disk casing), so the store key must collide across casings.
* @param path - candidate Windows drive path.
* @returns the canonical form, or `null` when not drive-shaped.
*/
function canonicalWindowsPath(path) {
	const match = /^([A-Za-z]):[\\/]+(.*)$/.exec(path);
	if (match === null) return null;
	const rest = (match[2] ?? "").replace(/[\\/]+/g, "\\").replace(/\\$/, "").toLowerCase();
	return `${(match[1] ?? "").toLowerCase()}:\\${rest}`;
}
/** Resolve drive registrations identically on the host and in the browser.
* An exact key wins. A lone legacy spelling is usable, competing ones are not. */
function preferredDrivePaths(paths) {
	const selected = /* @__PURE__ */ new Map();
	for (const path of paths) {
		const key = canonicalWindowsPath(path);
		if (key === null) continue;
		const previous = selected.get(key);
		if (previous === key || previous === path) continue;
		selected.set(key, path === key || previous === void 0 ? path : null);
	}
	return selected;
}
/** Distribution names are case-insensitive. An unknown distro cannot identify a workspace. */
function sameDistro(left, right) {
	return !!left && left.toLowerCase() === right?.toLowerCase();
}
/** Compare aliases without folding Linux path segments or rewriting a stored key. */
function workspaceKey(path) {
	const unc = parseWslUnc(path);
	return unc ? joinUnc(unc.distro.toLowerCase(), unc.linuxPath) : canonicalWindowsPath(path) ?? path;
}
/**
* True when a value is a Windows-shaped path (drive or UNC), which is how
* the shell executor decides the WSLENV `/p` translation flag: only Windows
* path values need translation when they cross into the Linux process.
* @param value - the environment value to classify.
* @returns whether the value looks like a Windows path.
*/
function isWindowsPathShaped(value) {
	return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}
/** Linux username shape for `wsl.exe -u`: starts with a letter or underscore, then letters/digits/`_`/`.`/`-` (max 64). */
const WSL_USERNAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
/**
* Whether a value is a safe Linux username for `wsl.exe -u`. The check is
* strict on purpose: a value starting with `-` could be parsed as a wsl.exe
* option instead of a username.
* @param value - candidate username.
* @returns whether it matches the Linux username shape.
*/
function isValidWslUsername(value) {
	return WSL_USERNAME_PATTERN.test(value);
}
//#endregion
//#region src/shared/wsl-credentials.ts
/**
* Per-workspace WSL credentials (host side only). The dialog stores the
* optional Linux username of a WSL workspace under the harness home; the
* per-session env contributor and the WSL shell executor read it back so
* `wsl.exe -u <username>` can run commands as that user. Keys are canonical
* UNC workspace paths. This module touches node builtins, so the browser
* half never imports it.
* @module dsh-wsl-workspace/shared/wsl-credentials
*/
/** The store file lives under the harness home so both host halves share it. */
function storePath() {
	const dshHome = process.env.DSH_HOME ?? join(homedir(), ".dsh");
	return join(dshHome, "wsl-workspaces.json");
}
/** A missing file is the only safe starting point for an empty store. */
function readBytes() {
	const file = storePath();
	const entry = lstatSync(file, { throwIfNoEntry: false });
	if (!entry) return void 0;
	if (!entry.isFile()) throw new Error("Expected a regular workspace file");
	return readFileSync(file);
}
function validEntry(path, value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const { username, distro, born, autoBind } = value;
	if (username !== void 0 && (typeof username !== "string" || !isValidWslUsername(username))) return false;
	if (canonicalWslUnc(path) !== null) return distro === void 0 && born === void 0 && (autoBind === false ? username === void 0 : autoBind === void 0 && username !== void 0);
	return canonicalWindowsPath(path) !== null && typeof distro === "string" && distro.trim() !== "" && autoBind === void 0 && (born === void 0 || Number.isFinite(born));
}
function readStore() {
	try {
		const original = readBytes();
		if (original === void 0) return {
			store: {},
			original
		};
		const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(original));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Object.entries(parsed).every(([path, value]) => validEntry(path, value))) throw new Error("Invalid workspace records");
		const store = parsed;
		migrateDriveKeys(store);
		return {
			store,
			original
		};
	} catch {
		throw new Error("wsl-workspace: cannot read wsl-workspaces.json. Check access or back up and repair the file before retrying.");
	}
}
/** Fold a single old drive spelling in memory. Conflicts must stay addressable
* by their original keys for explicit removal, regardless of insertion order. */
function migrateDriveKeys(store) {
	for (const [key, path] of preferredDrivePaths(Object.keys(store))) {
		if (path === null || path === key) continue;
		const entry = store[path];
		if (entry === void 0) continue;
		store[key] = entry;
		delete store[path];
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
function directoryBorn(path) {
	try {
		const stat = statSync(path);
		return stat.isDirectory() ? Math.round(stat.birthtimeMs) : void 0;
	} catch {
		return;
	}
}
/** Keep old spellings addressable without silently merging different users. */
function uncKeys(store, key) {
	const target = parseWslUnc(key);
	if (!target) return [];
	return Object.keys(store).filter((path) => {
		const candidate = parseWslUnc(path);
		return candidate?.linuxPath === target.linuxPath && sameDistro(candidate.distro, target.distro);
	});
}
function hasConflictingAlias(store, key) {
	return Object.keys(store).some((path) => path !== key && canonicalWindowsPath(path) === key);
}
/** Serialize writers, reject stale snapshots and replace only a verified, complete file. */
function writeStore(store, original) {
	const file = storePath();
	const lock = file + ".lock";
	const temp = join(lock, "new.json");
	mkdirSync(dirname(file), { recursive: true });
	try {
		mkdirSync(lock, { mode: 448 });
	} catch {
		throw new Error("wsl-workspace: cannot lock wsl-workspaces.json. Retry or check permissions and stale locks after closing all hosts.");
	}
	try {
		const bytes = Buffer.from(JSON.stringify(store, null, 2) + "\n");
		writeFileSync(temp, bytes, {
			flag: "wx",
			mode: 384,
			flush: true
		});
		if (!bytes.equals(readFileSync(temp))) throw new Error("wsl-workspace: incomplete workspace file");
		const current = readBytes();
		if (original === void 0 ? current !== void 0 : !current?.equals(original)) throw new Error("wsl-workspace: wsl-workspaces.json changed. Reload before retrying.");
		renameSync(temp, file);
	} finally {
		if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
		rmdirSync(lock);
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
function liveStore() {
	const { store, original } = readStore();
	const dropped = [];
	for (const [key, entry] of Object.entries(store)) {
		if (entry.distro === void 0 || entry.born === void 0) continue;
		const born = directoryBorn(key);
		if (born !== void 0 && born !== entry.born) {
			delete store[key];
			dropped.push(key);
		}
	}
	if (dropped.length > 0) {
		migrateDriveKeys(store);
		writeStore(store, original);
	}
	return {
		store,
		dropped
	};
}
/**
* A UNC workspace names its own distribution. On a drive, a tool may override
* the registered distribution, but the registered user belongs to that distro.
* Prefer an exact UNC registration over a matching host environment.
*/
function workspaceTarget(cwd, configured) {
	const path = cwd ?? "";
	const unc = parseWslUnc(path);
	if (unc) return {
		distro: unc.distro,
		username: getWorkspaceUsername(path) ?? ambientUser(unc.distro)
	};
	const stored = getWindowsWorkspace(path);
	const distro = configured?.trim() || stored?.distro || void 0;
	return {
		distro,
		username: sameDistro(distro, stored?.distro) ? stored?.username : void 0
	};
}
/** An unscoped user is a supported override. A scoped user stays in its own distribution. */
function sessionUsername(distro, env) {
	const source = env?.DSH_WSL_DISTRO?.trim();
	return !source || sameDistro(source, distro) ? env?.DSH_WSL_USER : void 0;
}
function ambientUser(distro) {
	const user = sessionUsername(distro, process.env);
	return user && isValidWslUsername(user) ? user : void 0;
}
/** One-shot and persistent Bash skip invalid candidates. The PTY relay rejects them explicitly. */
function shellUsername(distro, env, stored, configured) {
	return [
		sessionUsername(distro, env),
		stored,
		configured
	].find((value) => value !== void 0 && isValidWslUsername(value));
}
/**
* Read the stored username for a WSL workspace.
* @param uncPath - the workspace path (any accepted WSL UNC spelling).
* @returns the username, or undefined when none is stored.
*/
function getWorkspaceUsername(uncPath) {
	return uncUsername(uncPath, false);
}
/**
* Native Git, Forge and deferred cleanup receive a path without a session.
* Use the deepest registered ancestor, including for a custom checkout pool.
* Never case-fold Linux segments or guess the user of overlapping aliases.
*/
function worktreeUsername(path) {
	const unc = parseWslUnc(path);
	if (!unc) return void 0;
	return uncUsername(path, true) ?? ambientUser(unc.distro);
}
function uncUsername(path, inherit) {
	const target = parseWslUnc(path);
	if (!target) return void 0;
	const { store } = readStore();
	let depth = -1;
	let username;
	let conflict = false;
	for (const [key, entry] of Object.entries(store)) {
		if (entry.autoBind === false) continue;
		const candidate = parseWslUnc(key);
		if (!candidate || !sameDistro(candidate.distro, target.distro)) continue;
		const root = candidate.linuxPath;
		if (root.length < depth) continue;
		if (root !== target.linuxPath && (!inherit || !target.linuxPath.startsWith(root === "/" ? "/" : root + "/"))) continue;
		const user = entry.username || void 0;
		conflict = root.length === depth && (conflict || username !== user);
		depth = root.length;
		username = user;
	}
	if (conflict) throw new Error("wsl-workspace: remove the duplicate UNC alias before running commands");
	if (username && !isValidWslUsername(username)) throw new Error("Invalid worktree user");
	return username;
}
/**
* Store (or clear) the username of a WSL workspace.
* @param uncPath - the workspace path (any accepted WSL UNC spelling).
* @param username - the username; empty or undefined clears the stored value.
*/
function setWorkspaceUsername(uncPath, username) {
	const canonical = canonicalWslUnc(uncPath);
	if (canonical === null) throw new Error("wsl-workspace: workspace path is not a WSL UNC path");
	const { store, original } = readStore();
	const matches = uncKeys(store, canonical);
	if (matches.length > 1) throw new Error("wsl-workspace: remove the duplicate UNC alias before updating");
	const key = matches[0] ?? canonical;
	if (username === void 0 || username.trim() === "") delete store[key];
	else {
		const trimmed = username.trim();
		if (!isValidWslUsername(trimmed)) throw new Error("wsl-workspace: username must match the Linux username pattern [A-Za-z_][A-Za-z0-9_.-]*");
		store[key] = { username: trimmed };
	}
	writeStore(store, original);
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
function registerWindowsWorkspace(winPath, distro, username) {
	const key = canonicalWindowsPath(winPath);
	if (key === null) throw new Error("wsl-workspace: workspace path is not a Windows drive path");
	const entry = { distro };
	if (username !== void 0 && username.trim() !== "") {
		const trimmed = username.trim();
		if (!isValidWslUsername(trimmed)) throw new Error("wsl-workspace: username must match the Linux username pattern [A-Za-z_][A-Za-z0-9_.-]*");
		entry.username = trimmed;
	}
	const { store, original } = readStore();
	if (hasConflictingAlias(store, key)) throw new Error("wsl-workspace: remove the duplicate drive alias before registering");
	store[key] = entry;
	const born = directoryBorn(key);
	if (born !== void 0) entry.born = born;
	writeStore(store, original);
}
/**
* Read the stored credentials of a Windows-drive workspace.
* @param winPath - the Windows drive path (any spelling).
* @returns the stored entry, or undefined when none is registered — including when
* a record exists but a different directory now answers to its path.
*/
function getWindowsWorkspace(winPath) {
	const key = canonicalWindowsPath(winPath);
	if (key === null) return void 0;
	return liveStore().store[key];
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
function unregisterWorkspace(path, disableAutoBind = false) {
	const key = canonicalWslUnc(path) ?? canonicalWindowsPath(path);
	if (key === null) return null;
	const { store, original } = readStore();
	const aliases = uncKeys(store, key);
	if (aliases.length > 1 && !aliases.includes(path)) throw new Error("wsl-workspace: remove the duplicate UNC alias by its exact stored path");
	let removed = aliases.length > 1 ? path : aliases[0] ?? key;
	if (aliases.length === 0 && hasConflictingAlias(store, key)) {
		if (path === key || !Object.hasOwn(store, path)) throw new Error("wsl-workspace: remove the duplicate drive alias first");
		removed = path;
	}
	if (disableAutoBind && canonicalWslUnc(path) !== null) {
		if (aliases.length > 1) throw new Error("wsl-workspace: remove duplicate UNC aliases before exiting");
		store[removed] = { autoBind: false };
	} else {
		if (!Object.hasOwn(store, removed)) return null;
		delete store[removed];
	}
	writeStore(store, original);
	return removed;
}
/** Every stored workspace key (canonical UNC and Windows drive paths). */
function listWorkspaceKeys() {
	return Object.entries(liveStore().store).filter(([, entry]) => entry.autoBind !== false).map(([path]) => path);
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
function listWorkspaceRecords(includeDisabled = false) {
	return Object.entries(liveStore().store).filter(([, entry]) => includeDisabled || entry.autoBind !== false).map(([path, entry]) => {
		if (entry.autoBind === false) return {
			path,
			autoBind: false
		};
		const record = { path };
		if (entry.distro !== void 0 && entry.distro !== "") record.distro = entry.distro;
		if (entry.username !== void 0 && entry.username !== "") record.username = entry.username;
		return record;
	});
}
//#endregion
export { sameDistro as C, workspaceKey as E, parseWslUnc as S, windowsToMntPath as T, isWindowsPathShaped as _, registerWindowsWorkspace as a, mntToWindowsPath as b, shellUsername as c, worktreeUsername as d, assertShareSpellable as f, isValidWslUsername as g, isAbsoluteLinuxPath as h, listWorkspaceRecords as i, unregisterWorkspace as l, hostDirectory as m, getWorkspaceUsername as n, sessionUsername as o, canonicalWslUnc as p, listWorkspaceKeys as r, setWorkspaceUsername as s, getWindowsWorkspace as t, workspaceTarget as u, joinUnc as v, uncToLinux as w, normalizeLinuxPath as x, linuxDirectory as y };

//# sourceMappingURL=wsl-credentials-CL1m_TVq.js.map