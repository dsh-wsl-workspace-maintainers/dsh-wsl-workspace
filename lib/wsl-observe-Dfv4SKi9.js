import { i as execFileResult, t as decodeWslOutput } from "./wsl-Bfy3HmMA.js";
import { rmdirSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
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
/** Share initialization across previews and skill scans. Only a rejected
* attempt can be retried. An unsupported ABI resolves to a permanent stop.
* A later poll drives each retry, never a timer or a guest launch. */
function observerLoader(build, now = () => performance.now()) {
	let ready;
	let retryAfter = 0;
	let delay = 3e3;
	return async () => {
		if (now() < retryAfter) return void 0;
		return ready ??= build().catch(() => {
			ready = void 0;
			retryAfter = now() + delay;
			delay = Math.min(delay * 2, 6e4);
		});
	};
}
const loadObserver = observerLoader(prepare);
let warned = false;
async function prepare() {
	if (process.platform !== "win32" || !process.env.SystemRoot) return void 0;
	const system = process.env.SystemRoot;
	const version = await execFileResult(join(system, "System32", "wsl.exe"), ["--version"], {
		windowsHide: true,
		encoding: "buffer",
		timeout: 1e4
	});
	if (!supportsObserver(decodeWslOutput(version.stdout))) return void 0;
	const framework = join(system, "Microsoft.NET", "Framework64", "v4.0.30319");
	const base = import.meta.url.endsWith(".ts") ? "../../" : "../";
	const source = fileURLToPath(new URL(base + "native/wsl-observe.cs", import.meta.url));
	if (![source, tmpdir()].every((path) => /^[a-zA-Z]:[\\/]/.test(path))) return void 0;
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
	const exe = await loadObserver();
	signal.throwIfAborted();
	if (!exe) {
		if (!warned) {
			warned = true;
			console.warn("dsh-wsl-workspace: automatic WSL refresh unavailable. Check WSL version and .NET Framework compiler access.");
		}
		throw new Error("WSL observer unavailable");
	}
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
export { previewSignature as n, openObservation as t };

//# sourceMappingURL=wsl-observe-Dfv4SKi9.js.map