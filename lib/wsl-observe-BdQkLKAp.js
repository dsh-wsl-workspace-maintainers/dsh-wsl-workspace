import { l as parseWslUnc, o as joinUnc, r as isAbsoluteLinuxPath } from "./paths-xbih0Auu.js";
import { i as execFileResult, o as textOf, s as wslExecutableCandidates, t as decodeWslOutput } from "./wsl-Bfy3HmMA.js";
import { rmdirSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
/** How long the distribution may take to answer one `readlink` call. */
const LINK_RESOLVE_TIMEOUT_MS = 1e4;
/**
* Resolve Linux symlinks through the distribution that owns them.
*
* Never throws: a link the distribution cannot resolve (a missing component, a
* stopped distribution, a `readlink` that fails) stays unresolved, and callers
* keep whatever behaviour they had before this fallback existed.
*
* @param uncPaths - the links to resolve, in UNC spelling.
* @param wslPath - the `wsl.exe` executable (absolute or PATH name).
* @returns one entry per input, in order: the resolved real path as a UNC
*   path, or `undefined` when the link or the distribution could not answer.
*/
async function resolveLinuxSymlinks(uncPaths, wslPath = "wsl.exe") {
	const resolved = uncPaths.map(() => void 0);
	let next = 0;
	const workers = Array.from({ length: Math.min(4, uncPaths.length) }, async () => {
		for (let index = next; index < uncPaths.length; index = next) {
			next += 1;
			resolved[index] = await resolveLinuxSymlink(uncPaths[index] ?? "", wslPath);
		}
	});
	await Promise.all(workers);
	return resolved;
}
/**
* Resolve one Linux symlink the share cannot follow.
* @param uncPath - the link, in UNC spelling.
* @param wslPath - the `wsl.exe` executable (absolute or PATH name).
* @returns the real path as a UNC path, or `undefined` when it does not resolve.
*/
async function resolveLinuxSymlink(uncPath, wslPath = "wsl.exe") {
	const unc = parseWslUnc(uncPath);
	if (unc === null || /[\r\n]/.test(unc.linuxPath)) return void 0;
	try {
		for (const candidate of wslExecutableCandidates(wslPath)) try {
			const output = await execFileResult(candidate, [
				"-d",
				unc.distro,
				"--",
				"readlink",
				"-f",
				unc.linuxPath
			], {
				encoding: "utf8",
				timeout: LINK_RESOLVE_TIMEOUT_MS,
				windowsHide: true
			});
			const target = textOf(output.stdout).trim();
			return isAbsoluteLinuxPath(target) ? joinUnc(unc.distro, target) : void 0;
		} catch {}
		return;
	} catch {
		return;
	}
}
//#endregion
//#region src/shared/wsl-observe.ts
/**
* One metadata channel per poll, scoped to an already-running WSL instance.
* The WSL service atomically refuses a stopped target. Neither a status reply
* nor a timer ever permits opening a UNC handle or launching wsl.exe -d.
*/
/** Check the private service ABI before using its method table. Unknown
* releases retain foreground reads and must never fall back to UNC polling. */
function supportsObserver(version) {
	const match = /^WSL[^\d\r\n]*(\d+)\.(\d+)\.(\d+)\.0\s*$/i.exec(version.trim().split(/\r?\n/)[0] ?? "");
	if (!match) return false;
	const release = match[1] + "." + match[2];
	const patch = Number(match[3]);
	switch (release) {
		case "2.5": return patch >= 8 && patch <= 10;
		case "2.6": return patch <= 3;
		case "2.7": return patch <= 14;
		case "2.8": return patch <= 12;
		case "2.9": return patch <= 13 && patch !== 2;
		case "3.0": return patch <= 5;
		default: return false;
	}
}
let ready;
let warned = false;
async function prepare() {
	if (process.platform !== "win32" || !process.env.SystemRoot) throw new Error("Windows required");
	const system = process.env.SystemRoot;
	const version = await execFileResult(join(system, "System32", "wsl.exe"), ["--version"], {
		windowsHide: true,
		encoding: "buffer",
		timeout: 1e4
	});
	if (!supportsObserver(decodeWslOutput(version.stdout))) throw new Error("Unverified WSL service ABI");
	const framework = join(system, "Microsoft.NET", "Framework64", "v4.0.30319");
	const base = import.meta.url.endsWith(".ts") ? "../../" : "../";
	const source = fileURLToPath(new URL(base + "native/wsl-observe.cs", import.meta.url));
	if (![source, tmpdir()].every((path) => /^[a-zA-Z]:[\\/]/.test(path))) throw new Error("Local helper paths required");
	const dir = await mkdtemp(join(tmpdir(), "dsh-wsl-observe-"));
	const file = join(dir, "observe.exe");
	const cleanup = () => {
		try {
			unlinkSync(file);
		} catch {}
		try {
			rmdirSync(dir);
		} catch {}
	};
	try {
		await execFileResult(join(framework, "csc.exe"), [
			"/nologo",
			"/noconfig",
			"/nostdlib+",
			"/reference:" + join(framework, "mscorlib.dll"),
			"/reference:" + join(framework, "System.dll"),
			"/target:exe",
			"/platform:anycpu",
			"/optimize+",
			"/out:" + file,
			source
		], {
			cwd: dir,
			windowsHide: true,
			timeout: 2e4
		});
	} catch (error) {
		cleanup();
		throw error;
	}
	process.once("exit", cleanup);
	return file;
}
/** Multiplex the 16-wide BFS on one ordered stream. A partial frame, exit
* or transport timeout suspends the entire sample, including queued reads. */
function metadataStream(child, signal) {
	let buffer = "";
	let closed = false;
	const pending = [];
	const stop = () => {
		if (closed) return;
		closed = true;
		signal.removeEventListener("abort", stop);
		clearTimeout(deadline);
		child.stdin.end();
		if (pending.length) child.kill();
		else if (child.exitCode === null) {
			const reap = setTimeout(() => child.kill(), 2e3);
			reap.unref?.();
			child.once("close", () => clearTimeout(reap));
		}
		for (const request of pending.splice(0)) request.reject(/* @__PURE__ */ new Error("WSL observation interrupted"));
	};
	const deadline = setTimeout(stop, 15e3);
	deadline.unref?.();
	signal.addEventListener("abort", stop, { once: true });
	child.on("error", stop);
	child.on("close", stop);
	child.stdin.on("error", stop);
	child.stdout.on("error", stop);
	child.stderr.resume();
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (data) => {
		if (closed) return;
		buffer += data;
		if (buffer.length > 8388608) return stop();
		let end;
		while ((end = buffer.indexOf("\0\0")) !== -1) {
			const request = pending.shift();
			if (!request) return stop();
			const fields = buffer.slice(0, end).split("\0");
			buffer = buffer.slice(end + 2);
			deadline.refresh();
			request.accept(fields);
		}
	});
	if (signal.aborted) stop();
	return (op, path) => new Promise((accept, reject) => {
		if (closed || !path.startsWith("/") || path.includes("\0")) return reject(/* @__PURE__ */ new Error("Unavailable WSL observation"));
		pending.push({
			accept,
			reject
		});
		child.stdin.write(op + "\0" + path + "\0");
	});
}
/** Each poll owns the returned stream until the caller aborts its scope. */
async function openObservation(distro, signal) {
	signal.throwIfAborted();
	const exe = await (ready ??= prepare()).catch(() => {
		if (!warned) {
			warned = true;
			console.warn("dsh-wsl-workspace: automatic WSL refresh unavailable. Check WSL version and .NET Framework compiler access.");
		}
		throw new Error("WSL observer unavailable");
	});
	signal.throwIfAborted();
	return metadataStream(spawn(exe, [distro], {
		windowsHide: true,
		stdio: "pipe"
	}), signal);
}
async function previewSignature(distro, path, signal) {
	const controller = new AbortController();
	try {
		const [kind, ...parts] = await (await openObservation(distro, AbortSignal.any([signal, controller.signal])))("preview", path);
		if (kind === "file" && parts.length === 1) return "f:" + parts[0];
		if (kind === "directory") return "d:" + parts.sort().join("\0");
		if (kind === "missing") return "-";
		return;
	} catch {
		return;
	} finally {
		controller.abort();
	}
}
//#endregion
export { resolveLinuxSymlinks as i, previewSignature as n, resolveLinuxSymlink as r, openObservation as t };

//# sourceMappingURL=wsl-observe-BdQkLKAp.js.map