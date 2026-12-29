import { i as isValidWslUsername, l as parseWslUnc, o as joinUnc, t as assertShareSpellable } from "./paths-xbih0Auu.js";
import { l as worktreeUsername } from "./wsl-credentials-DD70vnc9.js";
import { posix, win32 } from "node:path";
import { execFile } from "node:child_process";
import { FsError } from "@deepseek-ai/dsh-fs";
import WorktreeService from "@deepseek-ai/dsh-experimental-worktree";
import { PassThrough, Transform } from "node:stream";
//#region src/host/wsl-worktree-context.ts
function world(path) {
	const unc = parseWslUnc(path);
	if (unc === null) return void 0;
	if (!/^[a-z0-9][a-z0-9._ -]*$/i.test(unc.distro)) throw new Error("Invalid worktree distribution");
	const username = worktreeUsername(path) ?? (process.env.DSH_WSL_USER || void 0);
	if (username !== void 0 && !isValidWslUsername(username)) throw new Error("Invalid worktree user");
	return {
		...unc,
		username
	};
}
function sameWorld(left, right) {
	if (left.distro.toLowerCase() !== right.distro.toLowerCase() || left.username !== right.username) throw new Error("Worktree paths span different WSL distributions or users");
}
function launch(target, args) {
	return [
		"-d",
		target.distro,
		...target.username === void 0 ? [] : ["-u", target.username],
		"--cd",
		target.linuxPath,
		"--exec",
		...args
	];
}
function wslExe() {
	return win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "wsl.exe");
}
/** Fixed read-only helpers. Never evaluate repository or path text as code. */
function read(target, args, signal, maxBuffer = 65536) {
	return new Promise((accept, reject) => {
		execFile(wslExe(), launch({
			...target,
			linuxPath: "/"
		}, args), {
			windowsHide: true,
			encoding: "buffer",
			timeout: 1e4,
			signal,
			maxBuffer
		}, (error, bytes) => {
			if (error === null) accept(bytes);
			else if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") reject(new FsError("File too large", "FS_TOO_LARGE"));
			else reject(error);
		});
	});
}
function coordinate(input, cwd) {
	const base = cwd === void 0 ? void 0 : world(cwd);
	const direct = world(input);
	if (direct !== void 0) {
		if (base !== void 0) sameWorld(base, direct);
		return direct;
	}
	if (base === void 0) return void 0;
	assertShareSpellable(input);
	const linuxPath = posix.resolve(base.linuxPath, input);
	return {
		...base,
		linuxPath
	};
}
/** Paths returned by Git are absolute in the distro, even on Windows. */
function files(ctx) {
	const host = ctx.fs;
	return {
		async resolve(input, options) {
			const target = coordinate(input, options?.cwd);
			if (!target) return host.resolve(input, options);
			const path = (await read(target, [
				"/usr/bin/realpath",
				"-m",
				"-z",
				"--",
				target.linuxPath
			], options?.signal)).toString("utf8").replace(/\0$/, "");
			assertShareSpellable(path);
			if (path !== posix.normalize(target.linuxPath)) throw new Error("Worktree path is not canonical");
			const key = joinUnc(target.distro, path);
			return {
				targetKey: key,
				displayPath: key
			};
		},
		processPath(target) {
			const key = String(target.targetKey);
			return parseWslUnc(key) === null ? host.processPath(target) : key;
		},
		contains(parent, child) {
			const base = world(String(parent.targetKey));
			const target = world(String(child.targetKey));
			if (!base && !target) return host.contains(parent, child);
			if (!base || !target) return false;
			sameWorld(base, target);
			const relative = posix.relative(base.linuxPath, target.linuxPath);
			return relative !== ".." && !relative.startsWith("../");
		},
		async lstat(path, options, signal) {
			const target = coordinate(path, options?.cwd);
			if (!target) return host.lstat(path, options, signal);
			const result = await read(target, [
				linuxNode(),
				"-e",
				"try { const s = require(\"node:fs\").lstatSync(process.argv[1]); process.stdout.write(s.isDirectory() ? \"directory\" : \"file\") } catch (e) { if (e.code !== \"ENOENT\") throw e }",
				target.linuxPath
			], signal);
			return result.length ? { type: result.toString("utf8") } : void 0;
		},
		async readBytes(target, signal, maxBytes) {
			const file = world(String(target.targetKey));
			if (!file) return host.readBytes(target, signal, maxBytes);
			try {
				return await read(file, [
					"/bin/cat",
					"--",
					file.linuxPath
				], signal, maxBytes);
			} catch (error) {
				if (error instanceof FsError || signal?.aborted) throw error;
				if (await this.lstat(String(target.targetKey), {}, signal) === void 0) throw new FsError("Worktree file not found", "FS_NOT_FOUND");
				throw new FsError("Cannot read worktree file", "FS_IO_ERROR");
			}
		}
	};
}
function linuxNode() {
	const command = process.env.DSH_WSL_WORKTREE_NODE ?? "/usr/bin/node";
	if (!command.startsWith("/")) throw new Error("Expected an absolute WSL Node path");
	return command;
}
/** Translate only whole UNC operands, leaving refs, options and inline scripts untouched. */
function worktreeCommand(cwd, argv, env, policy) {
	const target = world(cwd);
	if (!target) throw new Error("Missing WSL worktree coordinate");
	const executable = argv[0] === "git" ? "/usr/bin/git" : argv[0] === "node" ? linuxNode() : void 0;
	if (!executable?.startsWith("/")) throw new Error("Expected native Git or Node in the WSL worktree profile");
	const args = argv.slice(1).map((arg) => {
		const path = world(arg);
		if (!path) return arg;
		sameWorld(target, path);
		return path.linuxPath;
	});
	const grants = [];
	if (policy) {
		const root = world(policy.workspaceRoot);
		if (!root || !["workspace-write", "read-only"].includes(policy.mode)) throw new Error("Unsupported WSL worktree sandbox policy");
		sameWorld(root, target);
		const runner = process.env.DSH_WSL_LANDLOCK;
		if (!runner?.startsWith("/")) throw new Error("WSL worktrees require an absolute DSH_WSL_LANDLOCK launcher for restricted access");
		grants.push(runner, "--ro", "/", "--rw", "/dev/null");
		if (policy.mode === "workspace-write") grants.push("--rw", root.linuxPath);
		grants.push("--");
	}
	const unset = [];
	const set = [];
	for (const [key, value] of Object.entries(env)) {
		if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(key)) throw new Error("Invalid worktree environment variable");
		if (value === void 0) unset.push("-u", key);
		else set.push(key + "=" + value);
	}
	return launch(target, [
		"/usr/bin/env",
		...unset,
		...set,
		...grants,
		executable,
		...args
	]);
}
/** @internal Exposed for the source-level contract test of Git 2.34 listings. */
function legacyListing() {
	let pending = "";
	return new Transform({
		transform(chunk, _encoding, done) {
			pending += chunk.toString("latin1");
			if (pending.length > 8388608) done(/* @__PURE__ */ new Error("Worktree listing too large"));
			else done();
		},
		flush(done) {
			if (!pending.split("\n\n").every((record) => {
				if (!record) return true;
				const [path, head, ref, ...annotations] = record.split("\n");
				return /^worktree \/[^\r\n]+$/.test(path ?? "") && /^HEAD [0-9a-f]{40,64}$/.test(head ?? "") && /^(branch refs\/heads\/[^\s]+|detached)$/.test(ref ?? "") && annotations.every((line) => /^(locked|prunable)( .*)?$/.test(line));
			})) return done(/* @__PURE__ */ new Error("Ambiguous legacy worktree listing. Upgrade Git in WSL"));
			done(null, Buffer.from(pending.replaceAll("\n", "\0"), "latin1"));
		}
	});
}
/**
* The host asks for an executable before supplying a cwd. Defer that lookup
* until spawn so even two concurrent calls to the same tool stay independent.
* These native consumers only stream stdout (NUL-delimited registration scan).
*/
function deferred(spec, start) {
	if (spec.stdio.stdin !== "ignore" || spec.stdio.stderr === "pipe") throw new Error("Unexpected worktree process streams");
	const stdout = spec.stdio.stdout === "pipe" ? new PassThrough() : void 0;
	let child;
	let stopped = false;
	const ready = start();
	const done = ready.then((handle) => {
		child = handle;
		if (stopped) handle.terminate();
		if (stdout !== void 0) {
			if (!handle.stdout) throw new Error("Missing worktree scan stream");
			handle.stdout.on("error", (error) => stdout.destroy(error)).pipe(stdout);
		}
		return handle.done;
	});
	done.catch(() => stdout?.end());
	return {
		stdin: void 0,
		stdout,
		stderr: void 0,
		control: void 0,
		done,
		get collected() {
			const output = child?.collected ?? {};
			const reader = output.stdout;
			const target = parseWslUnc(spec.cwd);
			if (!target || !reader || spec.argv.slice(-3).join(" ") !== "worktree list --porcelain") return output;
			return {
				...output,
				stdout: { readFrom(offset) {
					const result = reader.readFrom(offset);
					return {
						...result,
						text: result.text.replace(/^worktree (\/.*)$/gm, (_line, path) => "worktree " + joinUnc(target.distro, path))
					};
				} }
			};
		},
		terminate() {
			stopped = true;
			child?.terminate();
		},
		async waitForExit(signal) {
			const handle = await ready.catch(() => void 0);
			return handle === void 0 || handle.waitForExit(signal);
		}
	};
}
/** One private set of providers per native service, no process-wide routing state. */
function worktreeContext(ctx, scope = ctx.isolate("fs").isolate("sandbox").isolate("subprocess")) {
	const host = ctx.subprocess;
	const policies = /* @__PURE__ */ new WeakMap();
	const confined = "dsh-wsl-worktree:confined";
	scope.provide("fs", files(ctx));
	scope.provide("sandbox", { async confine(argv, policy) {
		const command = [confined, ...argv];
		policies.set(command, policy);
		return { argv: command };
	} });
	scope.provide("subprocess", {
		async resolveExecutable(command) {
			return command;
		},
		spawn(spec) {
			return deferred(spec, async () => {
				const { signal, cwd } = spec;
				const policy = policies.get(spec.argv);
				if (spec.argv[0] === confined && !policy) throw new Error("Missing worktree confinement policy");
				const requested = policy ? spec.argv.slice(1) : spec.argv;
				const target = world(cwd);
				if (!target) {
					if (policy && world(policy.workspaceRoot)) throw new Error("Expected a WSL worktree cwd");
					const command = [await host.resolveExecutable(requested[0], void 0, signal), ...requested.slice(1)];
					const argv = !policy ? command : (await ctx.sandbox.confine(command, policy, signal)).argv;
					signal?.throwIfAborted();
					return host.spawn({
						...spec,
						argv
					});
				}
				let legacy = false;
				if (requested[0] === "git" && requested.slice(-4).join(" ") === "worktree list --porcelain -z") {
					const version = await read(target, ["/usr/bin/git", "--version"], signal);
					const match = /^git version 2\.(\d+)\./.exec(version.toString("utf8"));
					legacy = match !== null && Number(match[1]) < 35;
				}
				const args = worktreeCommand(cwd, legacy ? requested.slice(0, -1) : requested, spec.env ?? {}, policy);
				if (policy) {
					if ((await read(target, [process.env.DSH_WSL_LANDLOCK, "--probe"], signal)).toString("utf8").trim() !== "landlock: fully enforced") throw new Error("Full WSL Landlock enforcement is required");
				}
				signal?.throwIfAborted();
				const handle = host.spawn({
					...spec,
					argv: [wslExe(), ...args],
					cwd: process.cwd(),
					env: { WSLENV: void 0 }
				});
				if (!legacy || !handle.stdout) return handle;
				const listing = legacyListing();
				handle.stdout.on("error", (error) => listing.destroy(error)).pipe(listing);
				return {
					...handle,
					stdout: listing,
					terminate: () => handle.terminate(),
					waitForExit: (s) => handle.waitForExit(s)
				};
			});
		}
	});
	return scope;
}
//#endregion
//#region src/host/wsl-worktree.ts
/** Replace the worktree row in place, retaining the host projection and reclamation owner. */
var WslWorktreeService = class extends WorktreeService {
	wslWorktrees = true;
	provideForgeServices;
	constructor(ctx, config) {
		super(worktreeContext(ctx), config);
		this.provideForgeServices = (scope) => {
			worktreeContext(ctx, scope);
		};
	}
};
//#endregion
export { WslWorktreeService as default };

//# sourceMappingURL=wsl-worktree.js.map