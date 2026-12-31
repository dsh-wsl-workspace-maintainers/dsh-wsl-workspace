import { d as worktreeUsername, h as isAbsoluteLinuxPath, m as hostDirectory, u as workspaceTarget } from "./wsl-credentials-CL1m_TVq.js";
import { i as defaultDistroSync } from "./wsl-BrR8bNDb.js";
import { spawn } from "node:child_process";
import { Context } from "@deepseek-ai/cordis";
import { SubprocessRuntime, scrubbedParentEnv } from "@deepseek-ai/dsh-subprocess";
//#region src/host/wsl-subprocess.ts
/**
* The WSL world's `subprocess` capability.
*
* The host's providers all execute on the Windows side of the boundary. That is
* fine for a plain workspace and wrong for this world: a tool that runs `git`,
* `node` or any other executable against a workspace whose files live inside
* the distribution gets a Windows process looking at a Linux path — the spawn
* dies with `ENOENT` (the working directory cannot be opened), or, worse, it
* succeeds and writes metadata with Windows spellings that the distribution's
* own tools then refuse to read. Issue #146 is that shape: Windows git creates a
* worktree whose `.git` says `gitdir: //wsl.localhost/…`, and `git status`
* inside the distribution answers `fatal: not a git repository`.
*
* So the world declares its own runtime: every spawn is `wsl.exe -d <distro>
* --cd <linux cwd> -- <argv…>`, which makes the executable it runs, the paths it
* writes and the paths it reads all belong to one realm.
*
* What this provider does NOT do is allocate terminals: the world already
* mounts its own PTY door (`wsl_terminal` → `src/host/wsl-relay.ts`), and a
* second terminal primitive competing for the same registry would give two
* answers to "who owns this pty". `spawnTerminal` therefore refuses by name.
*
* @module dsh-wsl-workspace/host/wsl-subprocess
*/
/** A byte buffer that keeps only its tail, with offset-based reads over the whole stream. */
var TailCollector = class {
	retained = Buffer.alloc(0);
	/** Bytes dropped from the head of the stream so far. */
	dropped = 0;
	maxBytes;
	/** @param maxBytes - in-memory cap; 0 keeps nothing and only counts. */
	constructor(maxBytes) {
		this.maxBytes = maxBytes;
	}
	/** Append one chunk, trimming the head beyond the cap. @param chunk - bytes read. */
	push(chunk) {
		this.retained = this.retained.length === 0 ? chunk : Buffer.concat([this.retained, chunk]);
		if (this.retained.length > this.maxBytes) {
			const excess = this.retained.length - this.maxBytes;
			this.retained = this.retained.subarray(excess);
			this.dropped += excess;
		}
	}
	/** Total bytes ever seen. @returns the whole-stream length. */
	get length() {
		return this.dropped + this.retained.length;
	}
	/**
	* Read from a whole-stream offset.
	* @param fromByte - offset to resume from; a prior read's `nextOffset`, or 0.
	* @returns the delta (or the whole retained tail when the offset slid out).
	*/
	readFrom(fromByte) {
		if (fromByte < this.dropped) return {
			text: this.retained.toString("utf8"),
			nextOffset: this.length,
			lossy: true
		};
		const start = Math.min(fromByte - this.dropped, this.retained.length);
		return {
			text: this.retained.subarray(start).toString("utf8"),
			nextOffset: this.length,
			lossy: false
		};
	}
};
/**
* Translate a spawn cwd into the distribution that will run it.
* @param cwd - a `\\wsl.localhost\…` UNC path, a Windows drive path, or a Linux absolute path.
* @param fallbackDistro - the distro used when the path itself does not name one.
* @returns the distribution and its Linux working directory.
* @throws when no distribution can be established, rather than guessing.
*/
function launchTargetOf(cwd, fallbackDistro) {
	const host = hostDirectory(cwd);
	const linuxCwd = host?.linuxPath ?? (isAbsoluteLinuxPath(cwd) ? cwd : void 0);
	if (linuxCwd === void 0) throw new Error(`wsl-subprocess: ${cwd} is outside the WSL execution world`);
	const target = host?.distro ? {
		distro: host.distro,
		username: worktreeUsername(cwd)
	} : workspaceTarget(cwd, fallbackDistro);
	const distro = host?.distro ?? fallbackDistro ?? target.distro ?? defaultDistroSync();
	if (!distro) throw new Error(`wsl-subprocess: no distribution for ${cwd} — the workspace did not record one`);
	return target.username ? {
		distro,
		username: target.username,
		linuxCwd
	} : {
		distro,
		linuxCwd
	};
}
/**
* Build the `wsl.exe` argv for one spawn.
*
* Environment entries are NOT carried here: `wsl.exe` forwards the environment
* it is spawned with, so the provider hands the child a scrubbed base (see
* `childEnvironment`) and `argv` stays exactly what the caller asked for.
* @param wslPath - the `wsl.exe` to invoke.
* @param target - the distribution and Linux working directory.
* @param argv - the caller's program and arguments, already in distribution terms.
* @returns the full argv for `wsl.exe`.
*/
function buildWslArgv(wslPath, target, argv) {
	return [
		wslPath,
		"-d",
		target.distro,
		...target.username ? ["-u", target.username] : [],
		"--cd",
		target.linuxCwd,
		"--",
		...argv
	];
}
/**
* The environment `wsl.exe` hands to the distribution: the host's scrubbed base
* plus the caller's explicit entries, with `undefined` tombstones removed.
* @param explicit - the spawn spec's environment layer.
* @returns a fresh environment object for the `wsl.exe` child.
*/
function childEnvironment(explicit) {
	const environment = { ...scrubbedParentEnv() };
	for (const [name, value] of Object.entries(explicit ?? {})) if (value === void 0) delete environment[name];
	else environment[name] = value;
	return environment;
}
/** One collect-mode stream: the collector plus its reader surface. */
function collectReader(collector) {
	return { readFrom: (fromByte) => collector.readFrom(fromByte) };
}
/** The WSL subprocess realm: every child runs inside the distribution. */
var WslSubprocessRuntime = class extends SubprocessRuntime {
	/** Marks this runtime as the world's own, so a lookup cannot delegate to itself. */
	wslSubprocess = true;
	config;
	running = /* @__PURE__ */ new Set();
	context;
	constructor(ctx, config = {}) {
		super(ctx);
		this.config = config;
		this.context = ctx;
	}
	/** The `wsl.exe` this provider drives. @returns the configured path or the bare name. */
	get wslPath() {
		return this.config.wslPath ?? "wsl.exe";
	}
	/**
	* Resolve a command in the distribution's own PATH (or verify an absolute path there).
	* @param command - absolute Linux path or bare name.
	* @param env - explicit entries used for the lookup.
	* @param signal - aborts the lookup.
	* @returns the canonical Linux path as the distribution reports it.
	*/
	async resolveExecutable(command, env, signal) {
		if (command.includes("\\")) throw new Error(`wsl-subprocess: "${command}" is a Windows path; this world resolves Linux executables only`);
		const lookup = isAbsoluteLinuxPath(command) ? `test -x "$1" && command -v -- "$1"` : `command -v -- "$1"`;
		const argv = buildWslArgv(this.wslPath, {
			distro: this.distroFor(),
			linuxCwd: "/"
		}, [
			"sh",
			"-lc",
			lookup,
			"sh",
			command
		]);
		const child = spawn(argv[0], argv.slice(1), {
			stdio: [
				"ignore",
				"pipe",
				"pipe"
			],
			windowsHide: true,
			env: childEnvironment(env),
			signal
		});
		const chunks = [];
		child.stdout?.on("data", (chunk) => chunks.push(chunk));
		if (await new Promise((resolve, reject) => {
			child.once("error", reject);
			child.once("close", resolve);
		}) !== 0) throw new Error(`wsl-subprocess: "${command}" was not found in the distribution`);
		const resolved = Buffer.concat(chunks).toString("utf8").trim().split("\n").filter(Boolean).at(-1);
		if (resolved === void 0 || resolved === "") throw new Error(`wsl-subprocess: "${command}" resolved to nothing`);
		return resolved;
	}
	/**
	* The distribution is POSIX, so shell selection follows it rather than the host.
	* @returns platform and the login shell the distribution reports.
	*/
	async terminalEnvironment() {
		return {
			platform: "posix",
			defaultShell: "/bin/bash"
		};
	}
	/** Already wrapped launcher requests (including Bash helpers) belong to the Windows host. */
	spawnHost(spec) {
		const host = this.hostRuntime();
		if (!host) throw new Error("wsl-subprocess: the host subprocess service is required to launch WSL");
		return host.spawn(spec);
	}
	/**
	* Start one child inside the distribution.
	* @param spec - argv, cwd, stdio dispositions, grace, cancellation and environment.
	* @returns the live handle.
	*/
	spawn(spec) {
		if (spec.signal?.aborted === true) throw new Error("wsl-subprocess: spawn aborted before start");
		const target = launchTargetOf(spec.cwd, this.config.distro);
		const argv = buildWslArgv(this.wslPath, target, spec.argv);
		const stdinMode = spec.stdio.stdin;
		const child = spawn(argv[0], argv.slice(1), {
			stdio: [
				stdinMode === "ignore" ? "ignore" : "pipe",
				stdioFor(spec.stdio, "stdout"),
				stdioFor(spec.stdio, "stderr")
			],
			windowsHide: true,
			env: childEnvironment(spec.env)
		});
		this.running.add(child);
		if (stdinMode === "ignore") {} else if (typeof stdinMode === "object") child.stdin?.end(stdinMode.data);
		const stdoutCollector = collectorFor(spec.stdio.stdout);
		const stderrCollector = collectorFor(spec.stdio.stderr);
		if (stdoutCollector !== void 0) child.stdout?.on("data", (chunk) => stdoutCollector.push(chunk));
		if (stderrCollector !== void 0) child.stderr?.on("data", (chunk) => stderrCollector.push(chunk));
		const waiters = /* @__PURE__ */ new Set();
		let exited = false;
		const finish = () => {
			exited = true;
			for (const notify of waiters) notify();
			waiters.clear();
		};
		const done = new Promise((resolve, reject) => {
			child.once("error", (error) => {
				finish();
				reject(error);
			});
			child.once("close", (code, signal) => {
				this.running.delete(child);
				finish();
				resolve({
					exitCode: code,
					signal: signal ?? null
				});
			});
		});
		const collected = {
			...stdoutCollector === void 0 ? {} : { stdout: collectReader(stdoutCollector) },
			...stderrCollector === void 0 ? {} : { stderr: collectReader(stderrCollector) }
		};
		const terminate = () => {
			if (child.exitCode !== null || child.signalCode !== null) return;
			child.kill();
		};
		spec.signal?.addEventListener("abort", terminate, { once: true });
		done.finally(() => spec.signal?.removeEventListener("abort", terminate)).catch(() => {});
		return {
			stdin: spec.stdio.stdin === "pipe" ? child.stdin ?? void 0 : void 0,
			stdout: spec.stdio.stdout === "pipe" ? child.stdout ?? void 0 : void 0,
			stderr: spec.stdio.stderr === "pipe" ? child.stderr ?? void 0 : void 0,
			control: void 0,
			collected,
			done,
			terminate,
			waitForExit: async (signal) => {
				if (signal?.aborted === true) return false;
				if (exited) return true;
				const result = Promise.withResolvers();
				const notify = () => result.resolve(true);
				const cancel = () => result.resolve(false);
				waiters.add(notify);
				signal?.addEventListener("abort", cancel, { once: true });
				try {
					return await result.promise;
				} finally {
					waiters.delete(notify);
					signal?.removeEventListener("abort", cancel);
				}
			}
		};
	}
	/**
	* Terminal allocation stays with the host runtime.
	*
	* This world's terminals are the host's own PTY registry driving our relay
	* (`wsl_terminal` → `src/host/wsl-relay.ts`), and that relay is a Windows
	* process by design: node-pty allocates the pseudo-terminal on the Windows
	* side and hands it to `wsl.exe … bash -i`. Replacing that with a Linux-side
	* allocator would give two owners for one pty and break the terminal tab, so
	* the isolated realm delegates this one method back to the root runtime.
	* @param spec - the terminal spawn the caller asked for.
	* @returns the host runtime's terminal handle.
	*/
	async spawnTerminal(spec) {
		const host = this.hostRuntime();
		if (host === void 0) throw new Error("wsl-subprocess: terminal allocation is delegated to the host runtime, and no host `subprocess` service is reachable from this world (the PTY door mounts it)");
		return host.spawnTerminal(spec);
	}
	/**
	* The root scope's subprocess runtime, when it is not this one.
	* @returns the host runtime, or undefined when this world is the only one.
	*/
	hostRuntime() {
		const holder = this.context;
		const rootKey = Context.root;
		const candidate = ((rootKey === void 0 ? void 0 : holder[rootKey]) ?? holder.root ?? this.context).get("subprocess");
		if (candidate === void 0) return void 0;
		if (candidate.wslSubprocess === true) return void 0;
		return candidate;
	}
	/** The distribution this provider runs in when a cwd does not name one. @returns its name. */
	distroFor() {
		const distro = this.config.distro ?? defaultDistroSync();
		if (distro === void 0 || distro === "") throw new Error("wsl-subprocess: no distribution configured");
		return distro;
	}
};
/** Map one stdio disposition onto a Node child stdio entry. */
function stdioFor(stdio, stream) {
	return stdio[stream] === "inherit" ? "inherit" : "pipe";
}
/** Build a collector for a collect-mode disposition, or nothing for raw/inherited streams. */
function collectorFor(mode) {
	if (mode === "pipe" || mode === "inherit") return void 0;
	return new TailCollector(mode.maxBytes);
}
//#endregion
export { TailCollector, WslSubprocessRuntime, WslSubprocessRuntime as default, buildWslArgv, childEnvironment, launchTargetOf };

//# sourceMappingURL=wsl-subprocess.js.map