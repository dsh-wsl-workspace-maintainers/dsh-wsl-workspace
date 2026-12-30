import { S as parseWslUnc } from "./wsl-credentials-DpeVWtmr.js";
import { n as previewSignature } from "./wsl-observe-QiBevwZU.js";
import { lstat, readdir } from "node:fs/promises";
import { FsError } from "@deepseek-ai/dsh-fs";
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
//#region src/host/wsl-preview.ts
const previewInterval = 5e3;
async function watchTarget(intervalMs, signature, changed, signal) {
	const controller = new AbortController();
	const lifetime = AbortSignal.any([signal, controller.signal]);
	if (lifetime.aborted) throw new FsError("watch aborted", "FS_ABORTED");
	const stop = await pollWatch({
		intervalMs,
		signature: () => signature(lifetime),
		changed
	});
	const close = async () => {
		controller.abort();
		signal.removeEventListener("abort", close);
		await stop();
	};
	if (lifetime.aborted) {
		await close();
		throw new FsError("watch aborted", "FS_ABORTED");
	}
	signal.addEventListener("abort", close, { once: true });
	return close;
}
function previewFiles(native, observe = previewSignature) {
	const watch = (target, changed, signal) => {
		const unc = parseWslUnc(String(target.targetKey));
		if (!unc) return native.watch(target, changed, signal);
		return watchTarget(previewInterval, (lifetime) => observe(unc.distro, unc.linuxPath, lifetime), changed, signal);
	};
	return new Proxy({}, { get(_target, key) {
		if (key === "watch") return watch;
		if (typeof key !== "string") return void 0;
		const value = Reflect.get(native, key);
		return typeof value === "function" ? value.bind(native) : value;
	} });
}
//#endregion
export { fileSignature as i, watchTarget as n, directorySignature as r, previewFiles as t };

//# sourceMappingURL=wsl-preview-CUXsVIx2.js.map