import { C as sameDistro, S as parseWslUnc, T as windowsToMntPath, d as worktreeUsername, f as assertShareSpellable, g as isValidWslUsername, v as joinUnc } from "./wsl-credentials-CL1m_TVq.js";
import { fileURLToPath } from "node:url";
import { posix, win32 } from "node:path";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { FsError } from "@deepseek-ai/dsh-fs";
import { PassThrough, Transform } from "node:stream";
//#region src/host/wsl-worktree-context.ts
function world(path) {
	const unc = parseWslUnc(path);
	if (unc === null) return void 0;
	if (!/^[a-z0-9][a-z0-9._ -]*$/i.test(unc.distro)) throw new Error("Invalid worktree distribution");
	const username = worktreeUsername(path);
	if (username !== void 0 && !isValidWslUsername(username)) throw new Error("Invalid worktree user");
	return {
		...unc,
		username
	};
}
function sameWorld(left, right) {
	if (!sameDistro(left.distro, right.distro) || left.username !== right.username) throw new Error("Worktree paths span different WSL distributions or users");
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
			env: {
				...process.env,
				WSLENV: ""
			},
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
				"/bin/sh",
				"-c",
				inspectFile,
				"stat",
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
const allocationDigest = "b8d90f585a55bccbb976a6725753fb88944de7a3c209338b33bcab7290d50e8a";
const allocateDirectory = [
	"set -euC",
	"pool=$1; destination=$2",
	"/usr/bin/mkdir -p -- \"$(/usr/bin/dirname -- \"$pool\")\"",
	"if /usr/bin/mkdir -- \"$pool\" 2>/dev/null; then",
	"  printf \"*\\n\" > \"$pool/.gitignore\"",
	"else",
	"  test -d \"$pool\" && test ! -L \"$pool\" || exit 1",
	"fi",
	"/usr/bin/mkdir -p -- \"$(/usr/bin/dirname -- \"$destination\")\"",
	"exec /usr/bin/mkdir -- \"$destination\""
].join("\n");
const inspectFile = [
	"export LC_ALL=C",
	"kind=$(/usr/bin/stat --format=%F -- \"$1\" 2>&1) || {",
	"  case \"$kind\" in *\": No such file or directory\") exit 0;; *) exit 1;; esac",
	"}",
	"if test \"$kind\" = directory; then printf directory; else printf file; fi"
].join("\n");
function linuxNode() {
	const command = process.env.DSH_WSL_WORKTREE_NODE ?? "/usr/bin/node";
	if (!command.startsWith("/")) throw new Error("Expected an absolute WSL Node path");
	return command;
}
const digests = {
	x64: "a752bc72f111fcc573c3e61fb90fa544541dac0ca498d2e279e1630d7c659b31",
	arm64: "f6ae2ad5893e3123f45329ade5518b33c3ac3b102978001ff1c6a6a8ebe2ad9b"
};
function launcher() {
	const custom = process.env.DSH_WSL_LANDLOCK;
	if (custom !== void 0) {
		if (!custom.startsWith("/")) throw new Error("Expected an absolute DSH_WSL_LANDLOCK path");
		return {
			path: custom,
			digest: ""
		};
	}
	const arch = process.env.PROCESSOR_ARCHITEW6432?.toLowerCase() === "arm64" || process.env.PROCESSOR_ARCHITECTURE?.toLowerCase() === "arm64" ? "arm64" : process.arch;
	if (arch !== "arm64" && arch !== "x64") throw new Error("Unsupported WSL Landlock architecture");
	const file = fileURLToPath(new URL("../vendor/landlock/linux-" + arch, import.meta.url));
	const path = windowsToMntPath(file);
	if (path === null) throw new Error("Set DSH_WSL_LANDLOCK to a trusted launcher accessible in WSL");
	return {
		path,
		digest: digests[arch]
	};
}
function writable(target, policy) {
	const root = world(policy.workspaceRoot);
	if (!root || !["workspace-write", "read-only"].includes(policy.mode)) throw new Error("Unsupported WSL worktree sandbox policy");
	sameWorld(root, target);
	if (policy.mode === "read-only") return [];
	const roots = /* @__PURE__ */ new Set([root.linuxPath]);
	for (const extra of policy.additionalWritableRoots ?? []) {
		const grant = world(extra);
		if (!grant) throw new Error("Expected a WSL writable root");
		sameWorld(target, grant);
		roots.add(grant.linuxPath);
	}
	for (const path of roots) if (posix.normalize(path) !== path || /[\r\n]/.test(path)) throw new Error("Non-canonical WSL writable root");
	return [...roots];
}
const validateGrants = [
	"set -eu",
	"runner=$1; expected=$2; shift 2",
	"test -x \"$runner\" && test \"$(/usr/bin/realpath -e -- \"$runner\")\" = \"$runner\" || exit 1",
	"for root do",
	"  test -d \"$root\" && test \"$(/usr/bin/realpath -e -- \"$root\")\" = \"$root\" || exit 2",
	"  case \"$runner\" in \"$root\"/*) exit 3;; esac",
	"  test \"$root\" != / || exit 3",
	"done",
	"if test -n \"$expected\"; then",
	"  actual=$(/usr/bin/sha256sum < \"$runner\")",
	"  test \"${actual%% *}\" = \"$expected\" || exit 4",
	"fi"
];
/** @internal Exposed for the spawn-layer contract test that identifies the probe call. */
const checkGrants = [...validateGrants, "exec \"$runner\" --probe"].join("\n");
/** Reports printed by the vendored launcher's `--probe`. */
const LANDLOCK_FULL_REPORT = "landlock: fully enforced";
const LANDLOCK_PARTIAL_REPORT = "landlock: partially enforced (older ABI)";
/** Printed by the REFER canary below, never by the launcher itself. */
const LANDLOCK_PARTIAL_PROOF = "landlock: partial enforcement proven (ABI >= 2)";
/**
* Format a failed launcher read as a named diagnostic carrying stdout,
* stderr, exit status, signal and the timeout marker. Returns undefined only
* for a clean exit with no signal. `execFile`'s raw "Command failed: …" text is
* never what reaches the host.
* @internal
*/
function landlockReadFailure(result) {
	if (!(result.timedOut || result.spawnError !== void 0 || result.signal !== null || result.exitCode !== 0)) return void 0;
	const heading = result.check === "landlock-probe" ? "WSL Landlock probe" : "WSL Landlock rename canary";
	const reasons = [];
	if (result.timedOut) reasons.push("timeout after 10s");
	if (result.spawnError !== void 0) reasons.push(`spawn error ${result.spawnError}`);
	if (result.exitCode !== null && result.exitCode !== 0) reasons.push(`exit ${result.exitCode}`);
	if (result.signal !== null) reasons.push(`signal ${result.signal}`);
	if (reasons.length === 0) reasons.push("unknown failure");
	const clip = (text) => {
		const value = text.trim();
		return value.length > 600 ? value.slice(0, 600) + "…" : value;
	};
	return /* @__PURE__ */ new Error(`${heading} failed (check=${result.check}, ${reasons.join(", ")}, timeout=${result.timedOut ? "after 10s" : "no"}, exit=${result.exitCode ?? "unknown"}, signal=${result.signal ?? "none"}, stdout=${JSON.stringify(clip(result.stdout))}, stderr=${JSON.stringify(clip(result.stderr))})`);
}
const LANDLOCK_CHECK_TIMEOUT_MS = 1e4;
/** Run one launcher check and reject with its named diagnostic on any non-clean outcome. */
function runLandlockCheck(target, args, check, signal) {
	return new Promise((resolve, reject) => {
		let timedOut = false;
		let timer;
		let settled = false;
		const child = execFile(wslExe(), launch({
			...target,
			linuxPath: "/"
		}, args), {
			windowsHide: true,
			env: {
				...process.env,
				WSLENV: ""
			},
			encoding: "buffer",
			maxBuffer: 65536,
			signal
		}, (error, stdout, stderr) => {
			if (timer !== void 0) clearTimeout(timer);
			if (settled) return;
			settled = true;
			if (error === null) {
				resolve(stdout.toString("utf8"));
				return;
			}
			if (signal?.aborted) {
				reject(error);
				return;
			}
			const details = error;
			reject(landlockReadFailure({
				check,
				stdout: stdout.toString("utf8"),
				stderr: stderr.toString("utf8"),
				exitCode: typeof details.code === "number" ? details.code : null,
				signal: details.signal ?? null,
				timedOut,
				...typeof details.code === "string" ? { spawnError: details.code } : {}
			}) ?? error);
		});
		timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGTERM");
		}, LANDLOCK_CHECK_TIMEOUT_MS);
		timer.unref?.();
	});
}
/**
* Decide whether the launcher's enforcement is enough for a restricted
* worktree command. Full enforcement is accepted as-is. A partial report does
* not name the kernel ABI, so it is accepted only with the canary proof that
* this kernel handles REFER (Landlock ABI 2+): a cross-directory hard link
* between two explicitly granted writable directories succeeds only when
* REFER is handled; ABI 1 always denies reparenting. ABI 2-4 still leave
* device ioctl outside the ruleset (added in ABI 5). ABI 3's TRUNCATE adds no
* boundary here because every writable root already grants WRITE_FILE for the
* same paths. Any other report, an empty one included, fails closed.
* @internal
*/
function landlockEnforcement(probe, proof) {
	const report = probe.trim();
	if (report === LANDLOCK_FULL_REPORT) return "full";
	if (report !== LANDLOCK_PARTIAL_REPORT) throw new Error(`Unsupported WSL Landlock probe report ${JSON.stringify(report)} (check=landlock-probe): restricted worktree commands require full enforcement or ABI 2+ partial enforcement (REFER)`);
	const evidence = proof?.trim();
	if (evidence !== LANDLOCK_PARTIAL_PROOF) throw new Error(`WSL Landlock partial enforcement is unproven (check=landlock-refer-canary, rename canary: ${JSON.stringify(evidence ?? "not run")}): restricted worktree commands require full enforcement or Landlock ABI 2+ (REFER); update the WSL kernel or use full access for this session`);
	return "partial";
}
/** @internal Exposed so the REFER canary's branches can be exercised directly. */
const checkRefer = [
	...validateGrants,
	"dir=$(/usr/bin/mktemp -d \"${TMPDIR:-/tmp}/dsh-wsl-landlock-XXXXXXXXXX\") || exit 5",
	"trap '/usr/bin/rm -rf -- \"$dir\"' 0",
	"/usr/bin/mkdir -- \"$dir/from\" \"$dir/to\" || exit 6",
	"printf canary > \"$dir/from/canary\"",
	"status=0",
	"report=$(\"$runner\" --ro / --rw /dev/null --rw \"$dir/from\" --rw \"$dir/to\" -- /bin/sh -c 'if /usr/bin/ln -- \"$1\" \"$2\" 2>/dev/null; then printf LINKED; fi; if test -f \"$2\"; then printf \":arrived\"; fi' sh \"$dir/from/canary\" \"$dir/to/canary\" 2>/dev/null) || status=$?",
	"if test \"$status\" -eq 0 && test \"$report\" = \"LINKED:arrived\"; then",
	"  printf \"%s\\n\" \"" + LANDLOCK_PARTIAL_PROOF + "\"",
	"else",
	"  printf \"landlock: partial enforcement unproven (status=%s report=%s)\\n\" \"$status\" \"$report\"",
	"fi"
].join("\n");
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
		const roots = writable(target, policy);
		grants.push(launcher().path, "--ro", "/", "--rw", "/dev/null");
		for (const path of roots) grants.push("--rw", path);
		grants.push("--");
	}
	const unset = [];
	const set = [];
	for (const [key, value] of Object.entries(env)) {
		if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(key)) throw new Error("Invalid worktree environment variable");
		if (value === void 0) unset.push("-u", key);
		else set.push(key + "=" + value);
	}
	if (argv[0] === "node" && process.env.DSH_WSL_WORKTREE_NODE === void 0 && args.length === 5 && args[0] === "--input-type=module" && args[1] === "-e" && createHash("sha256").update(args[2].replaceAll("\r\n", "\n")).digest("hex") === allocationDigest) return launch(target, [
		"/usr/bin/env",
		...unset,
		...set,
		...grants,
		"/bin/sh",
		"-c",
		allocateDirectory,
		"worktree",
		args[3],
		args[4]
	]);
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
function worktreeContext(ctx, scope = ctx.isolate("fs").isolate("sandbox").isolate("subprocess"), landlockRead = runLandlockCheck) {
	const host = ctx.subprocess;
	const policies = /* @__PURE__ */ new WeakMap();
	const confined = "dsh-wsl-worktree:confined";
	const landlockProofs = /* @__PURE__ */ new Map();
	const landlockWarned = /* @__PURE__ */ new Set();
	const landlockKey = (target, runner) => `${target.distro.toLowerCase()}\0${target.username ?? ""}\0${runner.digest || runner.path}`;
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
				if (policy) try {
					const runner = launcher();
					const report = await landlockRead(target, [
						"/bin/sh",
						"-c",
						checkGrants,
						"check",
						runner.path,
						runner.digest,
						...writable(target, policy)
					], "landlock-probe", signal);
					let proof;
					if (report.trim() === LANDLOCK_PARTIAL_REPORT) {
						const key = landlockKey(target, runner);
						let pending = landlockProofs.get(key);
						if (pending === void 0) {
							const started = landlockRead(target, [
								"/bin/sh",
								"-c",
								checkRefer,
								"check",
								runner.path,
								runner.digest
							], "landlock-refer-canary", signal);
							landlockProofs.set(key, started);
							started.catch(() => {
								if (landlockProofs.get(key) === started) landlockProofs.delete(key);
							});
							pending = started;
						}
						proof = await pending;
					}
					const key = landlockKey(target, runner);
					if (landlockEnforcement(report, proof) === "partial" && !landlockWarned.has(key)) {
						landlockWarned.add(key);
						console.warn("dsh-wsl-workspace: WSL worktree commands use partial Landlock enforcement (kernel ABI below 5; REFER is governed on the proven ABI 2+ tier). Path-based writes inside granted roots are enforced; device ioctl is not restricted; ABI 1 is refused. Update the WSL kernel for full enforcement.");
					}
				} catch (error) {
					console.error("dsh-wsl-workspace: restricted worktree Landlock check failed:", error instanceof Error ? error.message : String(error));
					throw error;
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
export { worktreeContext as t };

//# sourceMappingURL=wsl-worktree-context-Bo2mvaJZ.js.map