import { d as windowsToMntPath, l as parseWslUnc, o as joinUnc, r as isAbsoluteLinuxPath, s as mntToWindowsPath, t as assertShareSpellable } from "./paths-xbih0Auu.js";
import { i as defaultDistroSync, s as noteWslActivity, t as allowBackgroundRead } from "./wsl-BqUDeOXB.js";
import { n as observeReferenceDistro, r as ownsReferenceWorld, t as inReferenceExecution } from "./reference-world-Bt5e0PlI.js";
import { t as resolveLinuxSymlink } from "./links-CkQs96jD.js";
import z from "@deepseek-ai/schemastery";
import { AsyncLocalStorage } from "node:async_hooks";
import { link, lstat, readdir, rename } from "node:fs/promises";
import { FsError } from "@deepseek-ai/dsh-fs";
import { LocalFileSystem } from "@deepseek-ai/dsh-fs-local";
import { canonicalPath, writableRoots } from "@deepseek-ai/dsh-sandbox";
//#region src/shared/poll-watch.ts
/**
* Change observation for the `ctx.fs` seam by polling, because the 9P share
* cannot start a filesystem watcher: the host answers `EISDIR` for
* `fs.watch` on a `\\wsl.localhost\…` path, and the inherited watcher would
* hand a Linux path to a Windows watcher anyway. The skill catalog already
* polls for the same reason (`host/wsl-skills.ts`); this is the file side.
*
* A poll compares a signature string, so one implementation serves both a file
* (identity, size, modification time) and a directory (its direct entry names).
* The directory shape is deliberately narrower than the base class's watcher:
* chokidar at `depth: 0` also reports a direct child whose *content* changed,
* while this poll sees only the name set — a file inside the directory has to
* be watched itself for its contents to be observed.
*
* @module dsh-wsl-workspace/shared/poll-watch
*/
/**
* A file's change signature. A missing file reads as `-`, so a removal and a
* later re-appearance are both changes rather than a failed poll.
* @param path - the file to read.
* @returns the signature reader.
*/
function fileSignature(path) {
	return async () => {
		try {
			const info = await lstat(path);
			return `${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.ino}:${info.mode}`;
		} catch (error) {
			if (error.code === "ENOENT") return "-";
			throw error;
		}
	};
}
/**
* A directory's change signature: its direct entry names, sorted. A file inside
* the directory changing its content is not a directory change, the same rule
* the base class's watcher applies at `depth: 0`.
* @param path - the directory to list.
* @returns the signature reader.
*/
function directorySignature(path) {
	return async () => {
		try {
			return (await readdir(path)).sort().join("\n");
		} catch (error) {
			if (error.code === "ENOENT") return "-";
			throw error;
		}
	};
}
/**
* Poll a target until the returned close runs. Resolves once the first
* signature is read, so an unreadable target rejects the way a watcher that
* cannot start does; after that a failing read is retried on the next tick and
* is never reported as a change (see `changed`).
* @param options - the interval, the signature reader and the change callback.
* @returns the async close that stops polling.
*/
async function pollWatch(options) {
	const { intervalMs, signature, changed } = options;
	let current = await signature();
	const state = { closed: false };
	let timer;
	const schedule = () => {
		if (state.closed) return;
		timer = setTimeout(tick, intervalMs);
		timer.unref?.();
	};
	const tick = async () => {
		if (state.closed) return;
		let next;
		try {
			next = await signature();
		} catch {
			schedule();
			return;
		}
		if (state.closed) return;
		if (next !== void 0 && next !== current) {
			current = next;
			changed();
		}
		schedule();
	};
	schedule();
	return async () => {
		state.closed = true;
		if (timer !== void 0) clearTimeout(timer);
	};
}
//#endregion
//#region src/fs.ts
/**
* The WSL filesystem backend. Identity keys are canonical UNC paths; the
* Linux form is derived on demand, so both worlds stay in sync across
* aliases and symlinks.
*/
var WslFileSystem = class WslFileSystem extends LocalFileSystem {
	static Config = z.object({
		cwd: z.string(),
		distro: z.string(),
		diffBasisMaxBytes: z.number().default(10485760),
		watchPollMs: z.number().min(0).default(5e3)
	});
	distro;
	watchPollMs;
	executionCwd = new AsyncLocalStorage();
	constructor(ctx, config) {
		super(ctx, config);
		this.distro = config.distro;
		this.watchPollMs = config.watchPollMs;
		const initialize = (agent) => {
			if (!ownsReferenceWorld(ctx, agent, this)) return void 0;
			try {
				observeReferenceDistro(this.distroFor(agent.session.header.cwd), agent.session.id, "fs-world-ready");
			} catch {}
		};
		ctx.on("agent/created", ({ agent }) => initialize(agent));
		ctx.on("agent-preset/selected", (sessionId) => {
			const agent = ctx.get("agents")?.get(sessionId);
			if (agent !== void 0) initialize(agent);
		});
		ctx.on("tools/execute", (exec, next) => {
			const cwd = exec.agent?.session.header.cwd;
			const distro = cwd && parseWslUnc(cwd)?.distro;
			if (distro) noteWslActivity(distro);
			return inReferenceExecution(exec.agent?.session.id, () => this.executionCwd.run(cwd, next));
		});
		this.internals = {
			linkFile: WslFileSystem.publishNoReplace,
			replaceFile: WslFileSystem.replaceOverWrite,
			copyFileDacl: WslFileSystem.skipDaclCopy
		};
	}
	/**
	* No-replace publication for filesystems without hard links. A real
	* collision (a concurrent external creator won) must still surface as the
	* original EEXIST so the guarded-create failure path classifies it; an
	* absent target falls back to rename, which on Windows publishes without
	* replacing anything. Safe against this backend's own writers because the
	* per-target lock serializes them.
	* @param tempPath - the staged file.
	* @param destPath - the destination to create.
	*/
	static async publishNoReplace(tempPath, destPath) {
		try {
			await link(tempPath, destPath);
			return;
		} catch (error) {
			let exists = false;
			try {
				await lstat(destPath);
				exists = true;
			} catch {}
			if (exists) throw error;
			await rename(tempPath, destPath);
		}
	}
	/**
	* Security-preserving replacement boundary: Windows rename replaces an
	* existing destination atomically; no DACL preservation is needed over 9P.
	* @param destPath - the file being replaced.
	* @param tempPath - the staged replacement.
	*/
	static async replaceOverWrite(destPath, tempPath) {
		await rename(tempPath, destPath);
	}
	/** 9P files inherit their directory's DACL; nothing to preserve. */
	static async skipDaclCopy() {}
	/** Translate a model/plugin path into Windows-side coordinates. */
	translate(path, cwd) {
		try {
			observeReferenceDistro(this.distroFor(cwd ?? this.executionCwd.getStore()));
		} catch {}
		return this.translatePath(path, cwd);
	}
	translatePath(path, cwd) {
		const unc = parseWslUnc(path);
		if (unc !== null) {
			assertShareSpellable(unc.linuxPath);
			return {
				input: joinUnc(unc.distro, unc.linuxPath),
				cwd: this.cwdOr(cwd)
			};
		}
		if (windowsToMntPath(path) !== null) return {
			input: path,
			cwd: this.cwdOr(cwd)
		};
		assertShareSpellable(path);
		if (isAbsoluteLinuxPath(path)) {
			const win = mntToWindowsPath(path);
			if (win !== null) return {
				input: win,
				cwd: this.cwdOr(cwd)
			};
			return {
				input: joinUnc(this.distroFor(cwd), path),
				cwd: this.cwdOr(cwd)
			};
		}
		return {
			input: path,
			cwd: this.uncCwd(cwd)
		};
	}
	/** A base for absolute inputs (unused by resolution, but the parent needs one). */
	cwdOr(cwd) {
		return cwd ?? this.executionCwd.getStore() ?? this.config.cwd ?? process.cwd();
	}
	uncCwd(cwd) {
		const base = cwd ?? this.executionCwd.getStore() ?? this.config.cwd;
		if (base === void 0 || base === "") throw new FsError("wsl-fs: no cwd and no configured base for relative resolution", "FS_IO_ERROR");
		const unc = parseWslUnc(base);
		if (unc !== null) return joinUnc(unc.distro, unc.linuxPath);
		if (isAbsoluteLinuxPath(base)) return joinUnc(this.distroFor(base), base);
		if (windowsToMntPath(base) !== null) return base;
		throw new FsError(`wsl-fs: cwd "${base}" is not in the WSL execution world`, "FS_IO_ERROR");
	}
	/**
	* Resolve the distribution an absolute Linux path opens inside. The chain:
	* the caller cwd when it is a WSL UNC path, then the current tool
	* execution's session cwd, then the configured `distro`,
	* then the host's default distribution from the Lxss registry. The registry
	* fallback is reserved for calls that genuinely have no session.
	*/
	distroFor(cwd) {
		const fromCwd = parseWslUnc(cwd ?? "");
		if (fromCwd !== null) return fromCwd.distro;
		const fromExecution = parseWslUnc(this.executionCwd.getStore() ?? "");
		if (fromExecution !== null) return fromExecution.distro;
		const distro = this.distro;
		if (distro !== void 0 && distro !== "") return distro;
		const fallback = defaultDistroSync();
		if (fallback !== void 0) return fallback;
		throw new FsError("wsl-fs: Linux path carries no distribution and none is configured", "FS_IO_ERROR");
	}
	/** The Linux display path for a resolved Windows-side path. */
	linuxDisplay(raw) {
		const unc = parseWslUnc(raw);
		if (unc !== null) return unc.linuxPath;
		const mnt = windowsToMntPath(raw);
		if (mnt !== null) return mnt;
		throw new FsError(`wsl-fs: resolved path "${raw}" is outside the WSL execution world`, "FS_IO_ERROR");
	}
	async resolve(path, opts) {
		if (opts?.signal?.aborted) throw new FsError("resolve aborted", "FS_ABORTED");
		const { input, cwd } = this.translate(path, opts?.cwd);
		const distro = parseWslUnc(input)?.distro;
		if (distro) noteWslActivity(distro);
		const resolved = {
			cwd,
			...opts?.signal !== void 0 ? { signal: opts.signal } : {}
		};
		let local;
		try {
			local = await super.resolve(input, resolved);
		} catch (error) {
			const real = await this.linkAwarePath(input, input);
			if (real === void 0) throw error;
			return this.wslTarget(await super.resolve(real, resolved));
		}
		const real = await this.linkAwarePath(input, String(local.targetKey));
		if (real === void 0) return this.wslTarget(local);
		return this.wslTarget(await super.resolve(real, resolved));
	}
	/** Wrap a locally resolved target in this world's Linux-facing identity. */
	wslTarget(local) {
		return {
			targetKey: local.targetKey,
			displayPath: this.linuxDisplay(String(local.displayPath))
		};
	}
	/**
	* The real path a link-aware lookup must use, or `undefined` when the input
	* needs no help. Only a path this share cannot already describe pays for a
	* `wsl.exe` lookup: an existing file or directory resolves directly, while a
	* symlink (in the final segment or anywhere above it), a dangling target and
	* a not-yet-created file all ask the distribution, which answers with the
	* same path when nothing was linked.
	* @param input - the translated input or resolved identity to inspect.
	* @param targetKey - the identity the local resolver produced.
	* @returns the distribution's real path when it differs, else `undefined`.
	*/
	async linkAwarePath(input, targetKey) {
		const unc = parseWslUnc(targetKey) ?? parseWslUnc(input);
		if (unc === null) return void 0;
		const asSpelled = joinUnc(unc.distro, unc.linuxPath);
		if (await this.describable(targetKey)) return void 0;
		const real = await resolveLinuxSymlink(asSpelled);
		if (real === void 0) return void 0;
		return real.toLowerCase() === asSpelled.toLowerCase() ? void 0 : real;
	}
	/** Whether this share can describe a Windows-side identity at all. */
	async describable(winPath) {
		return await super.lstat(winPath, {}).catch(() => void 0) !== void 0;
	}
	/**
	* The host file-effect policy for this call: the tool layer's per-call value
	* when it passes one, else the service's own resolution. `undefined` means
	* the deployment mounts no policy at all — the same state as a host
	* filesystem without `fs-sandbox`, so nothing is fenced.
	*/
	sandboxPolicy(perCall) {
		if (isSandboxPolicy(perCall)) return perCall;
		const service = this.sandboxPolicyService();
		if (service === void 0) return void 0;
		try {
			const policy = service.resolve();
			return isSandboxPolicy(policy) ? policy : void 0;
		} catch {
			return;
		}
	}
	/** The policy service this backend reads, when the deployment mounts one. */
	sandboxPolicyService() {
		const service = this.ctx.get("sandboxPolicy");
		return service !== void 0 && typeof service.resolve === "function" ? service : void 0;
	}
	/**
	* The deployment's default sandbox mode — the capability fact the file tool
	* reads to advertise escalation, mirrored from `SandboxedFileSystem`.
	*/
	get sandboxMode() {
		const mode = this.sandboxPolicyService()?.defaultMode;
		return typeof mode === "string" ? mode : void 0;
	}
	/**
	* Fence a mutation by the policy, then hand back the EXACT target to mutate
	* (no check-here-write-there): `read-only` denies, `workspace-write`
	* re-resolves and requires containment under a writable root, and
	* `danger-full-access` passes through. Mirrors
	* `@deepseek-ai/dsh-fs-sandbox`'s `checkedTarget`, including the
	* `FS_SANDBOX_DENIED` code the tool layer renders as a denial.
	* @param target - the resolved target about to be written.
	* @param perCall - the tool layer's per-call policy, when it passes one.
	* @returns the target the mutation must use.
	*/
	async checkedTarget(target, perCall) {
		const policy = this.sandboxPolicy(perCall);
		if (policy === void 0 || policy.mode === "danger-full-access") return target;
		if (policy.mode === "read-only") throw new FsError(`cannot write "${target.displayPath}": file access denied under read-only mode`, "FS_SANDBOX_DENIED");
		if (policy.mode !== "workspace-write") return target;
		const fresh = await this.resolve(target.displayPath);
		for (const root of this.writableRoots(policy)) if (this.underRoot(String(fresh.targetKey), root)) return fresh;
		throw new FsError(`cannot write "${target.displayPath}": file access denied under workspace-write mode`, "FS_SANDBOX_DENIED");
	}
	/**
	* The roots a write may land under: the host's rule verbatim
	* (`writableRoots`: the workspace root plus the platform temp areas) plus,
	* in a WSL session, the distribution's own `/tmp` — the temp area of the
	* world this session actually runs in, which the host-side rule cannot name.
	* @param policy - the resolved policy.
	*/
	writableRoots(policy) {
		const roots = writableRoots(policy);
		const workspace = policy.workspaceRoot;
		const unc = workspace === void 0 ? null : parseWslUnc(workspace);
		if (unc !== null) roots.push(joinUnc(unc.distro, "/tmp"));
		return roots;
	}
	/** Whether a canonical target key is a writable root or sits below one. */
	underRoot(targetKey, root) {
		const key = trimTrailing(canonicalPath(targetKey)).toLowerCase();
		const base = trimTrailing(canonicalPath(root)).toLowerCase();
		if (base === "" || base === "/" || key === base) return key === base;
		return key.startsWith(base.endsWith("/") || base.endsWith("\\") ? base : `${base}\\`) || key.startsWith(`${base}/`);
	}
	/** Fence a full-content write by the policy, then delegate to the parent. */
	async writeText(target, content, expected, signal, sandboxPolicy) {
		return super.writeText(await this.checkedTarget(target, sandboxPolicy), content, expected, signal);
	}
	/** Fence an edit by the policy, then delegate to the parent. */
	async editText(target, edit, expected, signal, sandboxPolicy) {
		return super.editText(await this.checkedTarget(target, sandboxPolicy), edit, expected, signal);
	}
	/**
	* Change observation by polling the target's signature. The 9P share cannot
	* start a watcher (`fs.watch` answers `EISDIR` for a UNC path), and the
	* inherited implementation would hand a Linux path to a Windows watcher, so
	* this reads a signature on an interval instead — only while the caller
	* holds the watch, which is what keeps an idle distribution asleep.
	* @param target - the file or directory to observe.
	* @param changed - an observed change; a read failure after start is retried, never delivered.
	* @param signal - cancels initialization.
	* @returns the async close that stops polling.
	*/
	async watch(target, changed, signal) {
		const intervalMs = this.watchPollMs;
		if (intervalMs === void 0) throw new FsError("wsl-fs: change observation is disabled (no watchPollMs configured)", "FS_IO_ERROR");
		if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new FsError("wsl-fs: change observation is disabled (watchPollMs is 0)", "FS_IO_ERROR");
		const aborted = () => signal?.aborted === true;
		if (aborted()) throw new FsError("watch aborted", "FS_ABORTED");
		const path = String(target.targetKey);
		const distro = parseWslUnc(path)?.distro;
		let closed = false;
		let raw;
		const canRead = async () => {
			const running = distro === void 0 || await allowBackgroundRead(distro);
			if (aborted()) throw new FsError("watch aborted", "FS_ABORTED");
			return running && !closed;
		};
		const signature = async () => {
			if (!await canRead()) return void 0;
			if (raw === void 0) {
				const info = await this.stat(target, signal).catch(() => void 0);
				if (!await canRead()) return void 0;
				raw = info?.type === "directory" ? directorySignature(path) : fileSignature(path);
			}
			const value = await raw();
			if (aborted()) throw new FsError("watch aborted", "FS_ABORTED");
			return value;
		};
		const stop = await pollWatch({
			intervalMs,
			signature,
			changed: () => {
				if (distro) noteWslActivity(distro);
				changed();
			}
		});
		const close = async () => {
			closed = true;
			signal.removeEventListener("abort", close);
			await stop();
		};
		if (aborted()) {
			await close();
			throw new FsError("watch aborted", "FS_ABORTED");
		}
		signal.addEventListener("abort", close, { once: true });
		return close;
	}
	/**
	* Map a host-side path (e.g. a normalized attachment copy from `attachments.imageHostPath`)
	* onto the Linux path this execution world can read.
	*
	* Host bridges call `ctx.get('fs')?.processPathFromHostPath(hostPath)` (llm `fileReadPath`,
	* image access resolution, spill pricing, ptc path mapping). `LocalFileSystem`'s identity
	* answer returns `C:\…` untouched — a Windows path no process inside the distribution can
	* open. The two directions mirror each other: {@link processPath} maps a world target to
	* Linux; this maps a host path to Linux, or `undefined` when the host path names no location
	* in this execution world.
	* @param hostPath - path on the host's own filesystem.
	* @returns the Linux path inside this world, or `undefined` when outside it.
	*/
	processPathFromHostPath(hostPath) {
		const unc = parseWslUnc(hostPath);
		if (unc !== null) return unc.linuxPath;
		return windowsToMntPath(hostPath) ?? void 0;
	}
	processPath(target) {
		const key = String(target.targetKey);
		const unc = parseWslUnc(key);
		if (unc !== null) return unc.linuxPath;
		const mnt = windowsToMntPath(key);
		if (mnt !== null) return mnt;
		throw new FsError(`wsl-fs: target "${target.displayPath}" is outside the WSL execution world`, "FS_IO_ERROR");
	}
	fileUrl(target) {
		return `file://${this.processPath(target).split("/").map(encodeURIComponent).join("/")}`;
	}
	contains(parent, child) {
		const parentWorld = this.worldPath(parent);
		const childWorld = this.worldPath(child);
		if (parentWorld.distro !== childWorld.distro) return false;
		const parentPath = parentWorld.linuxPath;
		const childPath = childWorld.linuxPath;
		if (childPath === parentPath) return true;
		return parentPath === "/" ? true : childPath.startsWith(`${parentPath}/`);
	}
	/** One target's (distro, linuxPath) pair for containment; `undefined` distro = Windows world. */
	worldPath(target) {
		const key = String(target.targetKey);
		const unc = parseWslUnc(key);
		if (unc !== null) return {
			distro: unc.distro,
			linuxPath: unc.linuxPath
		};
		const mnt = windowsToMntPath(key);
		if (mnt !== null) return {
			distro: void 0,
			linuxPath: mnt
		};
		throw new FsError(`wsl-fs: target "${target.displayPath}" is outside the WSL execution world`, "FS_IO_ERROR");
	}
	async lstat(path, opts, signal) {
		if (signal?.aborted) throw new FsError("lstat aborted", "FS_ABORTED");
		if (path.trim().length === 0) throw new FsError("file_path must be a non-empty string", "FS_NOT_FOUND");
		const { input, cwd } = this.translate(path, opts?.cwd);
		const info = await super.lstat(input, { cwd }, signal).catch(() => void 0);
		if (info !== void 0) return info;
		const real = await this.linkAwarePath(input, input);
		if (real === void 0) return info;
		return super.lstat(real, { cwd }, signal);
	}
};
/** Whether a value is a usable file-effect policy. */
function isSandboxPolicy(value) {
	return value !== void 0 && typeof value.mode === "string" && value.mode !== "";
}
/** Strip a trailing separator (keeping the root separator itself). */
function trimTrailing(path) {
	return path.length > 1 ? path.replace(/[\\/]+$/, "") : path;
}
//#endregion
export { WslFileSystem, WslFileSystem as default };

//# sourceMappingURL=fs.js.map