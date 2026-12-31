import { S as parseWslUnc, T as windowsToMntPath, a as registerWindowsWorkspace, b as mntToWindowsPath, g as isValidWslUsername, h as isAbsoluteLinuxPath, i as listWorkspaceRecords, l as unregisterWorkspace, m as hostDirectory, p as canonicalWslUnc, r as listWorkspaceKeys, s as setWorkspaceUsername, t as getWindowsWorkspace, u as workspaceTarget, v as joinUnc, w as uncToLinux, x as normalizeLinuxPath } from "./wsl-credentials-CL1m_TVq.js";
import { a as execFileResult, c as wslExecutableCandidates, i as defaultDistroSync, n as decodeWslOutput, o as listDistros, r as defaultDistro, s as textOf } from "./wsl-BrR8bNDb.js";
import { a as waitForReferenceBinding, i as referenceBinding } from "./reference-world-D7srYc9l.js";
import { a as readinessContract, t as CONTROLLED_PROMPT } from "./wsl-env-C_ntRC5N.js";
import { a as buildSessionSpec, n as PROBE_CONFIG, s as probeWslBashSession } from "./wsl-bash-tool-CT32Msab.js";
import { n as resolveLinuxSymlinks } from "./links-CJz8gFbs.js";
import { t as openObservation } from "./wsl-observe-QiBevwZU.js";
import z from "@deepseek-ai/schemastery";
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, isAbsolute, join, posix } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
//#region src/shared/relay-node.ts
/**
* Which node executable runs the persistent-shell relay.
*
* The WSL world's `bash` is the host's persistent-shell stack, and this plugin
* hands its PTY backend a command of its own: `shellPath` is a node executable
* and `shellArgs[0]` is `lib/wsl-relay.js`, because only the relay can read the
* session's distribution and user at spawn time (see
* `src/host/wsl-relay.ts`). Everything in that stack is the host's — only the
* interpreter is this plugin's choice, and it has to be a real one.
*
* On `dsh web` it is: `process.execPath` is node. On DSH Desktop it is not. The
* Desktop's host process *is* the packaged Electron executable running in node
* mode (`ELECTRON_RUN_AS_NODE=1`; its shell writes
* `new DesktopHostProcess(resources.node, …)` with
* `resources.node = process.execPath`), and an Electron binary spawned under a
* ConPTY produces **no stdout at all**: the relay's `wsl.exe` child inherits a
* dead stream, the relay exits 0 without a byte, the backend's readiness probe
* never sees a prompt, and every persistent shell fails with
* `PTY shell exited during startup` (issue #40). Measured with the host's own
* node-pty on Desktop 0.2.0-rc.2 / Electron 38: the identical spec — same relay,
* same `\\wsl.localhost\…` cwd, same environment — reports 93 bytes and a bash
* prompt through a real node, and 0 bytes with an immediate exit 0 through the
* Electron executable.
*
* So the interpreter is resolved deliberately instead of trusted. Candidates,
* best first:
*
*  1. The Desktop's own runtime payload, located from the absolute
*     `…/resources/runtime/primary-runtime` path the Desktop passes to its host
*     process in `process.argv` (that payload carries a real node at
*     `dependencies/node/bin/`, per the `versions.json` beside it).
*  2. The same payload relative to the running executable, which is the layout
*     of an installed Desktop (`<install>/resources/runtime/…`).
*  3. `DSH_DESKTOP_NODE_EXECUTABLE`, but only when it really is node. The
*     Desktop sets that variable to `process.execPath` — the Electron binary:
*     its own `resources/runtime/bin/node.cmd` is
*     `set ELECTRON_RUN_AS_NODE=1` followed by `"%DSH_DESKTOP_NODE_EXECUTABLE%"`,
*     a shim around the Electron executable, not a node. The probe below
*     rejects it.
*  4. A `node.exe`/`node` on `PATH`.
*  5. `process.execPath` — the behaviour before this module existed, and the
*     correct one on any host that is not Electron.
*
* Every candidate is asked what it is rather than inferred from a version
* string, because `--version` cannot tell the two apart: an Electron binary
* answers `v38.4.0` on its own and answers with the *node* version when
* `ELECTRON_RUN_AS_NODE` is inherited — which it always is inside the Desktop
* host, so a `^v\d+\.\d+\.\d+` check would happily select the broken one.
*
* @module dsh-wsl-workspace/shared/relay-node
*/
/** How long one candidate probe may take. */
const PROBE_TIMEOUT_MS = 1e4;
/** The oldest node major the built `lib/` output is known to run on. */
const MINIMUM_NODE_MAJOR = 20;
/** Human text for an unknown rejection. */
function messageOf$1(value) {
	return value instanceof Error ? value.message : String(value);
}
/**
* Whether this process is an Electron host rather than plain node.
*
* `process.versions.electron` is set in both Electron modes — windowed and
* `ELECTRON_RUN_AS_NODE` — so this is the same fact the resolution itself
* turns on, and not a guess from the executable's name.
* @returns true when the host process is Electron (i.e. DSH Desktop).
*/
function isElectronHost() {
	return process.versions.electron !== void 0;
}
/** The bundled node executable name on one platform. */
function nodeExecutableName(platform) {
	return platform === "win32" ? "node.exe" : "node";
}
/**
* The candidate interpreters that do not need a lookup, best first.
*
* Pure on purpose: every fact it reads is a parameter, so a test (or a review)
* can describe a Desktop that is not the one running it.
* @param input - the host facts to derive candidates from.
* @returns candidates that exist, in preference order, without duplicates.
*/
function relayNodeCandidates(input) {
	const exists = input.exists ?? existsSync;
	const name = nodeExecutableName(input.platform);
	const payload = (root) => join(root, "dependencies", "node", "bin", name);
	const candidates = [];
	const add = (path, source) => {
		if (path === void 0 || path === "") return;
		if (candidates.some((candidate) => candidate.path === path)) return;
		candidates.push({
			path,
			source
		});
	};
	for (const arg of input.argv) if (/(^|[\\/])primary-runtime[\\/]?$/.test(arg)) add(payload(arg), `the runtime payload named in argv ("${arg}")`);
	const exeDir = dirname(input.execPath);
	add(payload(join(exeDir, "resources", "runtime", "primary-runtime")), "the runtime payload beside the running executable");
	add(payload(join(exeDir, "..", "Resources", "runtime", "primary-runtime")), "the runtime payload in the macOS bundle Resources directory");
	add(input.env.DSH_DESKTOP_NODE_EXECUTABLE, "DSH_DESKTOP_NODE_EXECUTABLE");
	return candidates.filter((candidate) => exists(candidate.path));
}
/**
* The candidate interpreters a `PATH` lookup finds, in `where`/`which` order.
*
* Windows is asked for `node.exe` specifically: the Desktop puts its
* `runtime/bin` on `PATH` for some children, and that directory holds `node.cmd`
* and `node`, both of which are shims around the Electron executable rather
* than node. A shim is not a usable `shellPath` anyway — `spawn` cannot run a
* `.cmd` without a shell — so leaving them out of the list is the honest
* answer, and the probe would reject them regardless.
* @param platform - the host platform.
* @returns the existing candidates, in the order the lookup reported them.
*/
async function pathNodeCandidates(platform) {
	const name = nodeExecutableName(platform);
	const command = platform === "win32" ? "where.exe" : "which";
	const args = platform === "win32" ? [name] : ["-a", "node"];
	try {
		const result = await execFileResult(command, args, {
			encoding: "utf8",
			timeout: PROBE_TIMEOUT_MS
		});
		return textOf(result.stdout).split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "").map((path) => ({
			path,
			source: `"${name}" on PATH`
		}));
	} catch {
		return [];
	}
}
/**
* Judge one probe's output.
*
* Split out from the spawn so the discriminator is testable on its own: the
* strings below are what the two binaries actually print, and no version-shaped
* check can separate them (see the module comment).
* @param stdout - the candidate's captured stdout.
* @returns whether it is a usable node, and either its version or the reason.
*/
function classifyNodeProbe(stdout) {
	let parsed;
	try {
		parsed = JSON.parse(stdout.trim());
	} catch {
		return {
			ok: false,
			reason: "did not report a node version"
		};
	}
	if (!Array.isArray(parsed) || typeof parsed[0] !== "string" || parsed[1] !== null && typeof parsed[1] !== "string") return {
		ok: false,
		reason: "did not report a node version"
	};
	if (parsed[1] !== null) return {
		ok: false,
		reason: `is the Electron ${parsed[1]} executable, not node`
	};
	const major = Number(/^(\d+)\./.exec(parsed[0])?.[1] ?? "0");
	if (!Number.isFinite(major) || major < MINIMUM_NODE_MAJOR) return {
		ok: false,
		reason: `is node ${parsed[0]}, older than the ${MINIMUM_NODE_MAJOR} this build needs`
	};
	return {
		ok: true,
		version: parsed[0]
	};
}
/**
* Ask one candidate what it is, by running it once.
*
* The script prints `[process.versions.node, process.versions.electron ?? null]`
* as JSON, so a single spawn answers both questions: whether this is node at
* all, and whether it is the Electron executable that merely answers to node
* mode. `-e` rather than `-p`: `-p` prints the expression's value as well, and
* `process.stdout.write` returns `true`, which would append a stray `true` to
* the JSON. A candidate that cannot be started is reported with the reason
* instead of being accepted on faith.
* @param candidate - absolute path to the executable to ask.
* @returns whether it is a usable node, and either its version or the reason.
*/
async function probeRelayNode(candidate) {
	const script = "process.stdout.write(JSON.stringify([process.versions.node, process.versions.electron ?? null]))";
	try {
		const result = await execFileResult(candidate, ["-e", script], {
			encoding: "utf8",
			timeout: PROBE_TIMEOUT_MS
		});
		return classifyNodeProbe(textOf(result.stdout));
	} catch (error) {
		return {
			ok: false,
			reason: messageOf$1(error)
		};
	}
}
/**
* Resolve the interpreter the persistent-shell relay must be started with.
*
* A host that is not Electron already runs on a real node, so it is returned
* untouched and nothing is spawned — `dsh web` behaves exactly as before.
* @returns the chosen executable, why it was chosen, and what was rejected.
*/
async function resolveRelayNode() {
	if (!isElectronHost()) return {
		path: process.execPath,
		source: "the host process is not Electron, so it is already a real node",
		rejected: [],
		fallback: false
	};
	const candidates = [...relayNodeCandidates({
		argv: process.argv,
		execPath: process.execPath,
		env: process.env,
		platform: process.platform
	}), ...await pathNodeCandidates(process.platform)];
	const rejected = [];
	const seen = /* @__PURE__ */ new Set();
	for (const candidate of candidates) {
		if (seen.has(candidate.path)) continue;
		seen.add(candidate.path);
		const probe = await probeRelayNode(candidate.path);
		if (probe.ok) return {
			path: candidate.path,
			source: `node ${probe.version} from ${candidate.source}`,
			rejected,
			fallback: false
		};
		rejected.push(`${candidate.path} (${probe.reason})`);
	}
	return {
		path: process.execPath,
		source: "no real node executable was found; the Electron host executable is the last resort, and a PTY child started from it produces no output",
		rejected,
		fallback: true
	};
}
/**
* Whether the world may mount the persistent (PTY) shell, given the substrate
* probe's answer and the interpreter the relay would be started with.
*
* A `fallback: true` resolution is not a degraded-but-usable answer: what it
* resolved to is the Electron executable, and `resolveRelayNode()` says in its
* own words that a PTY child started from it produces no output. Mounting the PTY
* world on top of that turns every `bash` call into issue #40's
* `PTY shell exited during startup`, which is what issue #51 reported from a
* Desktop whose payload layout matched none of the candidates. Demoting costs the
* session its shell state — the one-shot executor needs no PTY, so the model
* still gets a working `bash`.
* @param probeSaysYes - what `supportsPersistentShell` answered.
* @param relay - the resolution for the chosen interpreter, absent when the probe already said no.
* @returns true only when both halves agree the shell can start.
*/
function persistentShellAllowed(probeSaysYes, relay) {
	return probeSaysYes && relay !== void 0 && relay.fallback !== true;
}
//#endregion
//#region src/host/pty-readiness.ts
/**
* Boot-time readiness probe for the persistent (PTY) shell.
*
* `supportsPersistentShell` answers a narrow question — can this host build a
* terminal inspector at all — and issue #51 showed what a narrow answer costs: a
* Desktop that passed it mounted a PTY world whose every `bash` call failed,
* because nothing checked whether a WSL shell under that host actually reaches
* the state the host's own completion check looks for. This probe asks the
* second question end to end, once, before the world is published: start the real
* relay the way the backend will start it, send one command through the real
* terminal seam, and require the three facts the backend needs to call the shell
* ready.
*
* What it proves, and what it does not. A pass means the relay interpreter runs,
* the distribution starts, the command round-trips, and the readiness contract
* arrived in the distribution — which is the failure class issue #51 reported as
* a shell that never settles. A pass does NOT prove the host's process-group
* inspection works inside WSL: that lives in `@deepseek-ai/dsh-win32-process`,
* behind a predicate this plugin cannot call. The probe is deliberately honest
* about that limit rather than quietly claiming the whole path.
*
* @module dsh-wsl-workspace/host/pty-readiness
*/
/**
* The ceiling for one probe. Derived from a measurement, not tuned to pass:
* 2026-10-04 on a Windows 10 19045 / WSL 3.0.1.0 machine, the relay's first prompt
* landed at 1087 ms warm and 3962 ms cold (the cold figure is the distro
* auto-starting underneath the first access), and a command round-tripped within
* 3998 ms of spawn. 15 s sits about 3.75x above the slowest legitimate boot here,
* which is margin for a slower disk or a cold Hyper-V host, not headroom for a
* broken one — a host that cannot answer inside 15 s should not be handed a PTY
* world it will fail every call in.
*/
const READINESS_PROBE_BUDGET_MS = 15e3;
/**
* Strip the escape sequences a terminal emulator interprets rather than prints.
*
* The prompt test must not require a trailing space to arrive as a space: measured
* on this machine, ConPTY can render the trailing space of `dsh> ` as a cursor-forward
* sequence (`ESC [ 1 C`), which would fail a byte-for-byte check while the shell is
* in fact sitting at the controlled prompt.
* @param text - raw bytes seen on the wire.
* @returns the printable remainder.
*/
function stripTerminalEscapes(text) {
	return text.replace(/\u001b\][^\u0007]*\u0007/g, "").replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, "");
}
/**
* Run one readiness probe against a live terminal seam.
*
* The `cwd` argument is not a detail: the persistent shell is spawned with the
* SESSION's workspace path, and for a WSL workspace that is a
* `\\wsl.localhost\<distro>\…` UNC path. Probing from a Windows directory cannot see a
* startup failure that only happens on a UNC cwd, so the caller passes a registered
* workspace path when one exists and a Windows fallback is reported as the partial
* check it is rather than counted as verifying the UNC case.
* @param face - the `subprocess` service face, or undefined when there is none.
* @param paths - the relay script and the interpreter the backend would start it with.
* @param cwd - the directory to start the relay in, ideally a real workspace path.
* @param budgetMs - the ceiling; defaults to {@link READINESS_PROBE_BUDGET_MS}.
* @returns whether the shell reached the state the host's completion check needs.
*/
async function probePersistentShellReadiness(face, paths, cwd, budgetMs = READINESS_PROBE_BUDGET_MS) {
	if (face === void 0) return {
		ready: true,
		detail: "no subprocess service to probe with; unchanged from the probe that ran before this one",
		unverifiable: true
	};
	const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
	const env = {
		SystemRoot: systemRoot,
		PATH: [join(systemRoot, "System32"), process.env.PATH ?? ""].filter(Boolean).join(";"),
		TERM: "dumb",
		...readinessContract()
	};
	const seed = 1e6 + Math.floor(Math.random() * 9e6);
	const expected = `dshwslprobe${seed * 2}`;
	const command = `echo dshwslprobe$(( ${seed} * 2 ))`;
	let handle;
	const started = Date.now();
	try {
		handle = await face.spawnTerminal({
			argv: [paths.nodePath, paths.relayPath],
			cwd,
			rows: 24,
			cols: 80,
			terminalType: "dumb",
			graceMs: 1e3,
			env
		});
	} catch (error) {
		return {
			ready: false,
			detail: `spawnTerminal rejected the relay: ${String(error).slice(0, 160)}`
		};
	}
	const stream = handle?.output;
	if (typeof stream?.on !== "function" || typeof handle?.write !== "function") {
		await Promise.resolve(handle?.terminate?.()).catch(() => {});
		return {
			ready: true,
			detail: "the terminal handle exposes no output stream or write; readiness was NOT verified",
			unverifiable: true
		};
	}
	let wire = "";
	stream.setEncoding?.("utf8");
	stream.on("data", (chunk) => {
		wire += chunk;
	});
	let exitObserved;
	handle.done?.then((outcome) => {
		exitObserved = `resolved ${JSON.stringify(outcome)}`;
	}, (error) => {
		exitObserved = `rejected ${String(error).slice(0, 80)}`;
	});
	let wrote = false;
	let markerSeen = false;
	let promptSeen = false;
	let answerSeen = false;
	try {
		while (Date.now() - started < budgetMs) {
			await new Promise((resolve) => setTimeout(resolve, 100));
			markerSeen ||= wire.includes("]133;D;");
			promptSeen ||= stripTerminalEscapes(wire).includes(CONTROLLED_PROMPT.trimEnd());
			if (!wrote && (markerSeen || promptSeen || wire.length > 0)) {
				wrote = true;
				await handle.write(`${command}\r`);
			}
			answerSeen ||= wire.includes(expected);
			if (exitObserved !== void 0) break;
			if (answerSeen && markerSeen && promptSeen) return {
				ready: true,
				detail: `command round-tripped with the readiness contract in ${Date.now() - started}ms at cwd ${JSON.stringify(cwd)}${parseWslUnc(cwd) !== null ? "" : " (NOT a WSL UNC path, so the UNC startup shape is unverified)"}`
			};
		}
		const missing = [
			...answerSeen ? [] : ["the probe command never produced its computed answer"],
			...markerSeen ? [] : ["no OSC 133;D marker"],
			...promptSeen ? [] : [`no ${JSON.stringify(CONTROLLED_PROMPT.trimEnd())} prompt`]
		];
		return {
			ready: false,
			detail: `${exitObserved !== void 0 ? `the shell ${exitObserved}` : "no ready shell within the budget"} after ${Date.now() - started}ms: ${missing.join(", ") || "unknown"}`
		};
	} finally {
		await Promise.resolve(handle.terminate?.()).catch(() => {});
	}
}
//#endregion
//#region src/host/wsl-connection.ts
const MARKER = "dsh-wsl-connection-ok";
const PROBE = `printf '%s\\n' '${MARKER}'`;
/** No user input is inserted into shell text; the target is passed as argv. */
async function checkWslConnection(distro, username = "", options = {}) {
	if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(distro)) throw new Error("distro must be a valid WSL distribution name");
	if (username !== "" && !isValidWslUsername(username)) throw new Error("username must be a valid Linux username");
	const target = {
		distro,
		...username === "" ? {} : { username }
	};
	const args = [
		"--distribution",
		distro,
		...username === "" ? [] : ["--user", username],
		"--cd",
		"/",
		"--exec",
		"/bin/sh",
		"-c",
		PROBE
	];
	const run = options.run ?? execFileResult;
	for (const executable of wslExecutableCandidates(options.wslPath ?? "wsl.exe")) try {
		const result = await run(executable, args, {
			encoding: "buffer",
			timeout: 12e3,
			maxBuffer: 8192,
			windowsHide: true,
			cwd: process.env.SystemRoot ?? process.cwd()
		});
		return decodeWslOutput(result.stdout).trim() === MARKER ? {
			...target,
			status: "connected"
		} : {
			...target,
			status: "failed",
			reason: "connection-failed"
		};
	} catch (error) {
		const failure = error;
		if (failure.code === "ENOENT") continue;
		return {
			...target,
			status: "failed",
			reason: failure.killed === true || failure.code === "ETIMEDOUT" ? "timeout" : "connection-failed"
		};
	}
	return {
		...target,
		status: "failed",
		reason: "unavailable"
	};
}
//#endregion
//#region src/host/wsl-run-code-guard.ts
/**
* The WSL world's answer for `run_code` when the host's Windows sandbox cannot be started at all.
*
* Issue #78, measured on the maintainer machine 2026-10-13 in a real session with a real model:
*   · `wsl-ptc` + `workspace-write` + a `\\wsl.localhost\…` root — 83 ms,
*     `code run failed (worker-exit): GetNamedSecurityInfoW failed (Win32 1)`;
*   · the same program under `read-only` — 826 ms, answers `1`, and the host itself says
*     `File sandbox enforcement is partial on this host.`;
*   · the same program under `danger-full-access` — 558 ms, answers `1`;
*   · and with this plugin entirely absent, a plain host `ptc` session over the same UNC root fails
*     with the same sentence, so the fault is not the world this plugin mounts.
*
* Why the host reaches here: the Windows sandbox grants write by reading the workspace root's security
* descriptor (`GetNamedSecurityInfoW`) and setting it back. A `\\wsl.localhost\…` root is a 9P share,
* which carries no Windows security descriptor, so that read answers `ERROR_INVALID_FUNCTION` and the
* worker dies before the program runs. Only `workspace-write` asks for the grant, which is why the other
* two modes answer.
*
* What this module does NOT do: it does not make the sandbox work. A real confinement for this world
* would have to be enforced inside the distribution (the shape discussion
* deepseek-ai/deepseek-harness#8644 reports for `dsh-plugin-wsl-env`: `wsl.exe … --exec bwrap`). Until
* someone builds that, the honest options were "let it run under a no-op sandbox" and "say plainly that
* it cannot run, with the ways out". The first is a door that looks closed and is open; this file takes
* the second. The guard fires only in the exact shape that was measured to fail, and the sentence names
* the settings that do work.
*/
/** The tool the PTC runtime registers; a guard sees every call, so this is the only name it speaks for. */
const RUN_CODE_NAME = "run_code";
/** The one mode whose grant path is the failing one. */
const WRITE_MODE = "workspace-write";
/**
* A root the Windows ACL runner cannot read a security descriptor from: the per-distribution 9P shares
* (`\\wsl.localhost\<distro>\…` and the legacy `\\wsl$\<distro>\…`). Deliberately narrower than "any UNC",
* because an ordinary SMB share does have a security descriptor and does not fail.
* @param root - an absolute path as the policy resolved it.
*/
function isWsl9pRoot(root) {
	const lowered = root.toLowerCase();
	return lowered.startsWith("\\\\wsl.localhost\\") || lowered.startsWith("\\\\wsl$\\");
}
/**
* The refusal. Four sentences, in the order a reader needs them: what was asked, why it cannot start,
* that this is not a problem with their program, and the three settings that do run.
* @param root - the session's workspace root, quoted back so the reader sees which path was tested.
*/
function refusalForRoot(root) {
	return `run_code cannot start in this session: the Windows file sandbox grants write access by reading the workspace root's security descriptor, and the root here is a WSL 9P share (${root}), which has none — the host reports \`GetNamedSecurityInfoW failed (Win32 1)\` before any program runs, so this is not a problem with the code asked for. Three settings do run: switch this session to read-only (the host reports enforcement as partial), switch it to danger-full-access, or use the world's own tools (\`bash\`, \`wsl_terminal\`, \`read\`, \`write\`, \`edit\`, \`grep\`, \`glob\`), which run inside the distribution. A sandbox enforced inside the distribution itself is the open work tracked as issue #78.`;
}
/**
* The decision, kept away from the registration so a test can drive all six shapes without a host.
* @param exec - the tool execution the guard was asked about.
* @param policy - the session's resolved sandbox policy, or undefined when it cannot be read.
* @returns the refusal sentence, or undefined to let the call proceed.
*/
function denyRunCodeOn9p(exec, policy) {
	if (exec.name !== RUN_CODE_NAME || policy === void 0) return void 0;
	if (typeof exec.arguments?.sandbox_permissions === "string") return void 0;
	if (policy.mode !== WRITE_MODE) return void 0;
	const root = policy.workspaceRoot;
	if (typeof root !== "string" || !isWsl9pRoot(root)) return void 0;
	return refusalForRoot(root);
}
/**
* Register the guard. It goes through `ctx.get`, not an injected proxy property — the host loader hands
* out `exports.default ?? exports`, so module-level `inject` never reaches the fiber (the same reason
* recorded for the shell at `src/host/wsl-bash-tool.ts:456-466` and for the image read in
* `src/host/wsl-image-tool.ts:213-216`).
* @param ctx - the plugin's own context; the guard is registered where the tool registry lives.
*/
function applyRunCodeGuard(ctx) {
	const tools = ctx.get("tools");
	if (typeof tools?.guard !== "function") return;
	const policy = ctx.get("sandboxPolicy");
	tools.guard((exec) => denyRunCodeOn9p(exec, policy === void 0 ? void 0 : policy.resolve({ ...exec.agent?.session === void 0 ? {} : { session: exec.agent.session } })));
}
//#endregion
//#region src/host/wsl-worktree-guard.ts
/**
* The WSL world's answer for `create_worktree` before the host worktree runtime can write a broken
* repository record.
*
* Issue #146 / #153, measured on the maintainer machine 2026-12-10 in a real session:
*   · the host's `dsh-experimental-worktree` resolves `fs` / `sandbox` / `subprocess` from its own
*     mount scope (profile level), not from the calling agent's WSL world;
*   · so `git worktree add` is run by Windows git over the 9P share, and the worktree it creates
*     records `gitdir: //wsl.localhost/<distro>/…` inside `.git`. The distribution's own git then
*     answers `fatal: not a git repository: //wsl.localhost/…`, and the parent repository lists
*     the worktree as `prunable`.
*
* Unless the profile mounts our routed worktree service, refuse the
* host tool in the one shape that writes unusable metadata — a `\\wsl.localhost\…` (or legacy
* `\\wsl$\…`) workspace root — and point the caller at `git worktree add` inside the distribution,
* where the distribution's git writes Linux-spelled metadata. The WSL
* subprocess setting alone does not change the host worktree service.
*/
/** The host worktree tools this guard speaks for: 0.2.x names `create_worktree`, 0.3.x folds create-into-enter. */
const WORKTREE_TOOL_NAMES = /* @__PURE__ */ new Set(["create_worktree", "enter_worktree"]);
/**
* The refusal. One paragraph, in the order a reader needs it: what was asked, why the result would
* be unusable, the working alternative inside the distribution, and where the real fix lives.
* @param root - the session's workspace root, quoted back so the reader sees which path was tested.
*/
function worktreeRefusalForRoot(root) {
	return `the worktree tool cannot create a usable worktree in this session: the host worktree runtime runs Windows git from its own scope (issue #153), so a worktree under this WSL workspace (${root}) would record a Windows UNC path in .git (gitdir: a wsl.localhost UNC path), which git inside the distribution rejects with "fatal: not a git repository" and the parent lists as prunable. Create it inside the distribution with the bash tool instead: cd <repo> && git worktree add ../<name> -b <branch> — git inside the distribution writes Linux-spelled metadata and the checkout is fully usable (it will not appear in the host change-request tree until the host resolves worktrees through the session execution world: deepseek-ai/deepseek-harness#16831).`;
}
/**
* The decision, kept away from the registration so a test can drive every shape without a host.
* @param exec - the tool execution the guard was asked about.
* @param policy - the session's resolved sandbox policy, or undefined when it cannot be read.
* @returns the refusal sentence, or undefined to let the call proceed.
*/
function denyWorktreeOn9p(exec, policy) {
	if (exec.name === void 0 || !WORKTREE_TOOL_NAMES.has(exec.name) || policy === void 0) return void 0;
	const root = policy.workspaceRoot;
	if (typeof root !== "string" || !isWsl9pRoot(root)) return void 0;
	return worktreeRefusalForRoot(root);
}
/**
* Register the guard beside the host tools registry; goes through `ctx.get` because the host
* loader's `exports.default ?? exports` never delivers module-level `inject` to the fiber.
* @param ctx - the plugin's own context; the guard is registered where the tool registry lives.
*/
function applyWorktreeGuard(ctx) {
	const tools = ctx.get("tools");
	if (typeof tools?.guard !== "function") return;
	const policy = ctx.get("sandboxPolicy");
	tools.guard((exec) => {
		if (exec.name === void 0 || !WORKTREE_TOOL_NAMES.has(exec.name)) return void 0;
		const mounted = ctx.get("worktrees");
		const router = ctx.get("wslWorktreeRouting");
		if (mounted && (mounted.wslWorktrees === true || router?.active())) return void 0;
		return denyWorktreeOn9p(exec, policy?.resolve({ ...exec.agent?.session === void 0 ? {} : { session: exec.agent.session } }));
	});
}
//#endregion
//#region src/host/variants.ts
/**
* WSL preset-variant generator. For every healthy source preset the roster
* supplies, a `wsl-<id>` variant is materialized under the roster's user
* root: the source composition with its shell/filesystem world replaced by
* the WSL providers, so any mode (standard, minimal, code, cordis, user
* presets) can run on top of a WSL execution world. The execution world is
* therefore orthogonal to the mode instead of a mode itself.
*
* The transformation is text-level on the top-level rows of the composition
* (the shape all shipped presets share), with surgical edits for the known
* special groups; unknown shapes are kept verbatim where possible.
* @module dsh-wsl-workspace/host/variants
*/
/** Top-level rows that name the execution world and are replaced by the variant's own. */
const WORLD_ROWS = /* @__PURE__ */ new Set([
	"tool-bash",
	"tool-pwsh",
	"tool-fs",
	"tool-fs-search",
	"str-replace-editor",
	"tool-str-replace-editor",
	"wsl-world",
	"filesystem",
	"persistent-shell",
	"persistent-bash",
	"bash-wsl",
	"persistent-pwsh",
	"terminal-bash",
	"terminal-pwsh",
	"custom-bash",
	"bootstrap-filesystem"
]);
/** Execution-world rows that register the model-facing editor tool. */
const EDITOR_ROWS = /* @__PURE__ */ new Set(["str-replace-editor", "tool-str-replace-editor"]);
/**
* The package the copied delegation row mounts.
*
* A shipped preset carries one top-level row naming `@deepseek-ai/dsh-tool-subagent` (with
* `modelSelectionSettings: true`), and this generator used to keep it verbatim like every other
* non-world row — which is how a Desktop host came to hold one live `tool-subagent` composition
* per preset. Upstream's own registration gate is missing (deepseek-ai/deepseek-harness
* discussion #6751): without `belongsToComposition` on the `agent/created` install path, six
* live compositions — the three shipped presets plus this generator's three variants — make
* every new session fail with `tool "subagent" is already registered in this scope` (issue
* #60). While the host family lacks the gate ({@link hostLacksSubagentGate}) the variant drops
* the copied row, so this generator adds no second composition and sessions keep working; a
* variant without the row has no `subagent`/`list_subagent_models` tools, which is a missing
* feature where the alternative was a missing session.
*/
const SUBAGENT_DELEGATION_PACKAGE = "@deepseek-ai/dsh-tool-subagent";
/** The row ids this generator mounts inside its own world group. */
const WSL_WORLD_PROVIDER_IDS = ["shell-wsl", "fs-wsl"];
/**
* The row id of the world's own image read.
*
* A preset copied from a generated variant carries it *inside* the `wsl-world` group, so
* {@link isWslWorldGroup} retires the copied group wholesale and this generator re-emits exactly
* one image row; the id is named here because the row it mounts is the answer to issue #54 (see
* {@link wslWorldGroup}).
*/
const IMAGE_ROW_ID = "read-image-wsl";
/**
* How long the door's terminal backend may see no output before it returns control
* without having recognised a prompt — the host's `idleSilenceMs`, default 3000.
*
* The number comes from a measurement, not from taste (2026-10-06, real ConPTY, real
* distribution, a local measurement report): a send whose prompt the backend
* recognises settles in 75–136 ms, while every send whose prompt it does not recognise
* costs the full default — 3.0–3.6 s, measured across seven sends — which is what a
* whole keyboard conversation would be made of. The recognition path is what a caller
* gets whenever the previous prompt's tail arrived intact; this knob only bounds the
* fallback, so lowering it trades the host default's patience for the agent's. 1200 ms
* stays ~9x above the measured recognition cost and ~2.5x below the default, and the
* one case it cuts short — a program that is quiet *and* still working — is exactly
* what the send's own note reports as unresolved instead of claiming a prompt.
*/
const TERMINAL_QUIET_MS = 1200;
/**
* Whether a top-level row is this generator's own WSL world group.
*
* A preset copied from a generated variant (a user renaming `wsl-standard` to
* their own mode, say) carries the group under whatever id the copy kept, so
* the mounted provider ids identify it even when the row id changed. Without
* that check the variant would carry two world groups and the loader refuses
* the whole preset with `duplicate loader entry id: wsl-world`.
* @param block - the row's lines.
* @returns true when the row mounts this generator's WSL providers.
*/
function isWslWorldGroup(block) {
	const text = block.join("\n");
	return WSL_WORLD_PROVIDER_IDS.some((id) => new RegExp(`^\\s+- id: ${id}$`, "m").test(text));
}
/**
* The persistent-shell rows: the host's own PTY registry and its config-driven
* backend, told to run this plugin's relay (so the shell is a WSL one), plus
* the persistent tool that consumes them.
*
* Two shapes matter here. The registry is an agent-owned service — the shipped
* `persistent-shell` group keeps it in its own `terminals` realm for that
* reason — so this is a nested group of the world rather than three flat rows.
* And the persistent tool registers the tool name **`bash`**, exactly like the
* one-shot `dsh-tool-bash` row it replaces: both cannot be mounted (the tools
* registry rejects the duplicate and the whole preset fails to load), which is
* also why DSH's own Minimal mode describes itself as "a single-tool agent with
* a persistent shell". So a world with the relay paths swaps the shell tool
* instead of adding one, and a world without them keeps the one-shot row.
*
* The session tier mounts the same registry and backend for a different
* consumer: the keyboard door (`wsl_terminal`), which is the only thing in this
* world that drives a PTY. It must NOT mount the host's persistent tool — that
* tool's completion check is what issue #51 is about, and it would collide with
* the session `bash` row over the `bash` name.
*/
function persistentShellRows(relayPath, nodePath, bashPath, terminalToolPath, terminalServicePath, terminalBackendPath, mode) {
	if (mode === "session") return [
		"    # Persistent shell: this plugin drives one long-lived `bash` over",
		"    # pipes and ends each command with a record carrying its own nonce,",
		"    # so completion is an event rather than a match against a terminal the",
		"    # shell is allowed to repaint (issue #51 point 3: three calls hung",
		"    # 303.8 s in a real Desktop session before the host wiped the shell).",
		"    - id: bash-wsl",
		`      name: '${bashPath.replace(/'/g, "''")}'`,
		"      config:",
		"        timeoutMs: 120000",
		"        bootTimeoutMs: 20000",
		"    # The keyboard door: the host terminal registry and its backend, pointed",
		"    # at this plugin's relay, so an interactive `wsl_terminal` session is a",
		"    # real `wsl.exe … bash -i` under a real PTY. Mounted beside the pipe",
		"    # shell, not instead of it: the pipe carries every byte and is the",
		"    # default; this is only for what a pipe cannot answer (a password, a",
		"    # fingerprint, a REPL, a TUI).",
		"    - id: terminal-door",
		"      name: cordis:group",
		"      group: true",
		"      isolate:",
		"        terminals: true",
		"      config:",
		"        - id: pty",
		`          name: '${(terminalServicePath ?? "@deepseek-ai/dsh-terminal").replace(/'/g, "''")}'`,
		"        - id: terminal-wsl",
		`          name: '${(terminalBackendPath ?? "@deepseek-ai/dsh-terminal-bash").replace(/'/g, "''")}'`,
		"          config:",
		"            backendType: wsl",
		"            shellDialect: bash",
		`            shellPath: '${nodePath.replace(/'/g, "''")}'`,
		"            shellArgs:",
		`              - '${relayPath.replace(/'/g, "''")}'`,
		`            idleSilenceMs: ${TERMINAL_QUIET_MS}`,
		"        - id: terminal-door-tool",
		`          name: '${terminalToolPath.replace(/'/g, "''")}'`,
		"          config:",
		`            quietMs: ${TERMINAL_QUIET_MS}`
	];
	return [
		"    # Persistent shell: the host PTY registry and its backend, running",
		"    # this plugin's relay, which hands the PTY to `wsl.exe … bash`",
		"    # (distribution and user come from the session). It registers the",
		"    # `bash` tool, so it takes the place of the one-shot row above.",
		"    - id: persistent-shell",
		"      name: cordis:group",
		"      group: true",
		"      isolate:",
		"        terminals: true",
		"      config:",
		"        - id: pty",
		"          name: '@deepseek-ai/dsh-terminal'",
		"        - id: terminal-wsl",
		`          name: '${(terminalBackendPath ?? "@deepseek-ai/dsh-terminal-bash").replace(/'/g, "''")}'`,
		"          config:",
		"            backendType: wsl",
		"            shellDialect: bash",
		`            shellPath: '${nodePath.replace(/'/g, "''")}'`,
		"            shellArgs:",
		`              - '${relayPath.replace(/'/g, "''")}'`,
		"        - id: persistent-bash",
		"          name: '@deepseek-ai/dsh-tool-bash-persistent'",
		"          config:",
		"            backendType: wsl",
		...SHELL_DESCRIPTION_ROWS
	];
}
/**
* The persistent tool's model-facing description, replacing the host default.
*
* The host tool's default says only that state persists, and its own Minimal
* preset goes further in the wrong direction by suggesting `sleep 10 &`. Both
* facts a WSL session needs are missing, and both were learned the hard way:
*
*  - The shell is one process for the whole Agent, so a `cd` in one call decides
*    where the *next* call starts. A model that read the one-shot tool's contract
*    ("each call runs in a fresh shell — pass `workdir` instead of using `cd`")
*    will be surprised, and a probe left in `/tmp` makes every later relative path
*    resolve somewhere it never named.
*  - The host wraps each command as `eval -- $'…'`. A trailing `&` therefore
*    backgrounds the *whole* wrapped command: the tool's completion marker is
*    printed before the work runs, so the call reports no output and exit code 0
*    while the real output arrives later and can land inside the next call's
*    output window. `( … ) &` on its own line keeps the `&` on the subshell and
*    leaves the wrapper's sequencing intact.
*
* `description` is a supported key on every declared release (its `Config` schema
* carries it from 0.1.0-rc.7 on), so the override is version-safe.
*/
const SHELL_DESCRIPTION_ROWS = [
	"            description: |-",
	"              Run commands in a persistent bash shell inside this WSL distribution. State, including",
	"              the current directory and exported environment variables, persists across calls: use",
	"              absolute paths or an explicit `cd` at the start of a command instead of relying on where",
	"              the previous call left the shell. The shell runs as the workspace's Linux user; Windows",
	"              files are reachable as /mnt/<drive>, and no toolchain install is required.",
	"              * This tool takes `command` only. It has no `run_in_background` parameter, and passing",
	"              one is ignored - use the `bash_background` tool when the mode provides it, or background",
	"              a subshell as below.",
	"              * To leave work running without a tracked job, put it in a subshell with the `&` on its",
	"              own line: `( long-job > log 2>&1 ) &`. Then poll the log file in a later call.",
	"              * Never end a `&&` chain with `&`. That backgrounds the whole command, so the call",
	"              returns immediately with no output and exit code 0, and the real output arrives later,",
	"              possibly inside the next call's output.",
	"              * Avoid commands that wait for stdin: an interactive foreground child can run until the",
	"              command timeout, and a timeout resets the shell and discards its state."
];
/** The injected WSL world group: providers + the bash/fs consumers, entry-local. */
function wslWorldGroup(shellPath, fsPath, includeEditor, persistent, searchPath, jobsPath, sawJobs = false, imagePath, subprocessPath) {
	return [
		"# ── WSL execution world (dsh-wsl-workspace variant) ─────────────────────",
		"# The shell and fs services are provided entry-locally (the isolate",
		"# realm); host services (tools registry, shell-env, jobs) fall through.",
		"- id: wsl-world",
		"  name: cordis:group",
		"  group: true",
		"  isolate:",
		"    shell: true",
		"    fs: true",
		...persistent === void 0 ? [] : ["    sandbox: true"],
		...subprocessPath === void 0 ? [] : ["    subprocess: true"],
		"  config:",
		`    - id: shell-wsl`,
		`      name: '${shellPath.replace(/'/g, "''")}'`,
		"    - id: fs-wsl",
		`      name: '${fsPath.replace(/'/g, "''")}'`,
		...subprocessPath === void 0 ? [] : ["    - id: subprocess-wsl", `      name: '${subprocessPath.replace(/'/g, "''")}'`],
		...persistent === void 0 ? [] : ["    - id: sandbox-wsl", `      name: '${persistent.sandboxPath.replace(/'/g, "''")}'`],
		...persistent === void 0 ? ["    - id: tool-bash", "      name: '@deepseek-ai/dsh-tool-bash'"] : [],
		"    - id: tool-fs",
		"      name: '@deepseek-ai/dsh-tool-fs'",
		"      config:",
		"        readImage: false",
		...imagePath === void 0 ? [] : [`    - id: ${IMAGE_ROW_ID}`, `      name: '${imagePath.replace(/'/g, "''")}'`],
		...searchPath === void 0 ? [] : ["    - id: search-wsl", `      name: '${searchPath.replace(/'/g, "''")}'`],
		...jobsPath === void 0 || persistent === void 0 || !sawJobs ? [] : ["    - id: jobs-wsl", `      name: '${jobsPath.replace(/'/g, "''")}'`],
		...includeEditor ? [
			"    - id: str-replace-editor",
			"      name: '@deepseek-ai/dsh-tool-str-replace-editor'",
			"      config:",
			"        maxOutputChars: 16000"
		] : [],
		...persistent === void 0 ? [] : persistentShellRows(persistent.relayPath, persistent.nodePath, persistent.bashPath, persistent.terminalTool, persistent.terminalService, persistent.terminalBackend, persistent.mode),
		""
	].join("\n");
}
/**
* The sentence appended to a standard-like persona when the variant runs in WSL.
*
* It carries no `{{…}}` group on purpose. A persona is a template, and
* `dsh-system-prompt` resolves every group against the variables registered for
* that assembly, throwing `unknown prompt variable` before any model request
* when one is missing. DSH 0.2.x registers only `provider` and `model` — the
* working directory moved to the working-directory service, which supplies the
* path as literal user context — so a `{{cwd}}` here killed every `wsl-*`
* session at turn 1 step 1 (issue #87). The path is still the model's to learn;
* it just arrives from the service that owns it, not from a template group this
* plugin would have to keep in sync with someone else's registry.
*/
const PERSONA_APPEND = " Your working directory is inside a WSL (Windows Subsystem for Linux) distribution: the bash tool and the file read/write/edit tools use Linux paths, and the Windows filesystem is reachable as /mnt/<drive> for file migration.";
/** The upstream local-skill provider row, whose watcher cannot watch a UNC share. */
const SKILL_FILESYSTEM_ROW = "skill-filesystem";
/**
* Turn the local skill provider's watcher off inside a WSL variant.
*
* `@deepseek-ai/dsh-skill-filesystem` reports an INCOMPLETE observation when
* its watcher fails to start, and `dsh-tool-skill` withholds the whole catalog
* while a snapshot is incomplete. chokidar cannot watch
* `\\wsl.localhost\<distro>\...`, so in a WSL session the model never sees the
* catalog at all - `skill` still loads one by name, but nothing tells the model
* which skills exist. With the watcher off the discovery completes (the
* plugin's own provider rescans the share on demand, and the next session gets
* a fresh catalog); the price is no live refresh inside one running session,
* which never worked on this substrate anyway.
* @param block - the row's lines.
* @returns the row's lines with `watch: false` merged into its config.
*/
function disableSkillWatch(block) {
	const lines = [...block];
	if (lines.some((line) => /^\s*watch:/.test(line))) return lines;
	const configIndex = lines.findIndex((line) => /^\s*config:\s*$/.test(line));
	if (configIndex >= 0) {
		const childIndent = `${/^(\s*)/.exec(lines[configIndex] ?? "")?.[1] ?? "  "}  `;
		lines.splice(configIndex + 1, 0, `${childIndent}watch: false`);
		return lines;
	}
	const rowIndent = /^(\s*)/.exec(lines[0] ?? "")?.[1] ?? "";
	let insertAt = lines.length;
	while (insertAt > 0 && (lines[insertAt - 1] ?? "").trim() === "") insertAt -= 1;
	lines.splice(insertAt, 0, `${rowIndent}  config:`, `${rowIndent}    watch: false`);
	return lines;
}
/** The top-level rows of one composition, as (startLine, endLineExclusive) spans. */
function topLevelSpans(lines) {
	const spans = [];
	let start = -1;
	for (let index = 0; index < lines.length; index++) if (lines[index]?.startsWith("- id: ") === true) {
		if (start >= 0) spans.push({
			start,
			end: index
		});
		start = index;
	}
	if (start >= 0) spans.push({
		start,
		end: lines.length
	});
	return spans;
}
/** The row id of a top-level span, or undefined when the first line is malformed. */
function spanId(lines, span) {
	return /^- id: ([A-Za-z0-9_.-]+)/.exec(lines[span.start] ?? "")?.[1];
}
/** Persona config scalars that carry model-facing text, in append preference order. */
const PERSONA_TARGET_FIELDS = [
	"suffix",
	"text",
	"prefix"
];
/** Strip one layer of YAML quoting so a value can move into a block scalar. */
function unquoteScalar(value) {
	const single = /^'(.*)'$/s.exec(value);
	if (single !== null) return (single[1] ?? "").replace(/''/g, "'");
	const double = /^"(.*)"$/s.exec(value);
	return double !== null ? double[1] ?? "" : value;
}
/**
* Locate the persona scalar this transform amends.
*
* DSH moved the model-facing prompt text across releases: `text` up to
* v0.1.2-rc.1, and `prefix` + `suffix` from v0.1.3-alpha.2 on. `suffix` wins
* when both exist because it carries the working-directory sentence, so the
* appended note lands exactly where the legacy `text` block put it; `prefix`
* is the last resort for a composition that has neither. A known field with an
* empty value is not amendable.
* @param block - the persona row's lines.
* @returns the target scalar, or undefined when the row carries none.
*/
function personaTarget(block) {
	for (const field of PERSONA_TARGET_FIELDS) for (let index = 0; index < block.length; index += 1) {
		const match = new RegExp(`^(\\s*)${field}:\\s*(.*)$`).exec(block[index] ?? "");
		if (match === null) continue;
		const indent = match[1]?.length ?? 0;
		const rest = (match[2] ?? "").trim();
		if (rest === "" || /^[|>][+-]?$/.test(rest)) return {
			index,
			field,
			indent,
			header: rest,
			inline: ""
		};
		return {
			index,
			field,
			indent,
			header: "",
			inline: unquoteScalar(rest)
		};
	}
}
/**
* Index of the last line belonging to the block scalar whose header is at
* `headerIndex`. A non-blank line at or above the header's indentation is the
* next sibling key and ends the scalar — without that stop a persona carrying
* both `suffix` and `prefix` blocks would take the note in the wrong one.
* @param block - the persona row's lines.
* @param headerIndex - index of the `field: >-` header line.
* @param indent - the header's own indentation.
* @returns the last content line's index, or -1 when the scalar is empty.
*/
function lastBlockLine(block, headerIndex, indent) {
	let last = -1;
	for (let index = headerIndex + 1; index < block.length; index += 1) {
		const line = block[index] ?? "";
		if (line.trim() === "") continue;
		if ((/^(\s*)/.exec(line)?.[1]?.length ?? 0) <= indent) break;
		last = index;
	}
	return last;
}
/** Whether a top-level span is a `persona` row this transform may amend. */
function appendablePersona(lines, span) {
	const block = lines.slice(span.start, span.end);
	if (block.join("\n").includes("complete: true")) return false;
	const target = personaTarget(block);
	if (target === void 0) return false;
	return target.header === "" ? target.inline !== "" : lastBlockLine(block, target.index, target.indent) >= 0;
}
/**
* Append the WSL sentence to a persona row's model-facing scalar, in place.
*
* A block scalar takes the sentence as a sibling line, which is what the
* legacy `text: >-` form always did. An inline scalar cannot: it is folded into
* a block scalar first, so the sentence joins it the same way (and the model
* sees the same text it saw before v0.1.3-alpha.2).
* @param lines - the whole composition's lines.
* @param span - the persona row's span.
* @returns the persona row's lines, amended when a target was found.
*/
function appendPersona(lines, span) {
	const block = [...lines.slice(span.start, span.end)];
	const target = personaTarget(block);
	if (target === void 0) return block;
	const pad = " ".repeat(target.indent);
	if (target.header !== "") {
		const last = lastBlockLine(block, target.index, target.indent);
		if (last < 0) return block;
		const textIndent = /^(\s*)/.exec(block[last] ?? "")?.[1] ?? `${pad}  `;
		block.splice(last + 1, 0, `${textIndent}${PERSONA_APPEND}`);
		return block;
	}
	const child = `${pad}  `;
	block.splice(target.index, 1, `${pad}${target.field}: >-`, `${child}${target.inline}`, `${child}${PERSONA_APPEND.trim()}`);
	return block;
}
/**
* Drop the complete top-level entry carrying a delegation mount. The filesystem channel predates
* parsed declarations, so it walks loader-group `config:` rows by indentation; prompts and ordinary
* plugin config can mention the package name without mounting it.
*/
function mountsSubagentDelegation(block) {
	const scalarAt = (lines, indent, key) => {
		const prefix = `${" ".repeat(indent)}${key}:`;
		for (const line of lines) {
			if (!line.startsWith(prefix)) continue;
			return unquoteScalar(line.slice(prefix.length).trim());
		}
	};
	const topName = scalarAt(block, 2, "name");
	if (topName === SUBAGENT_DELEGATION_PACKAGE) return true;
	if (!(topName === "cordis:group" || scalarAt(block, 2, "group") === "true")) return false;
	const groupConfigMounts = (lines, configIndent) => {
		const configPrefix = `${" ".repeat(configIndent)}config:`;
		const configIndex = lines.findIndex((line) => {
			if (!line.startsWith(configPrefix)) return false;
			const rest = line.slice(configPrefix.length).trim();
			return rest === "" || /^&[^\s#]+(?:\s+#.*)?$/.test(rest);
		});
		if (configIndex < 0) return lines.some((line) => line.startsWith(`${configPrefix} *`));
		let cursor = configIndex + 1;
		while (cursor < lines.length && lines[cursor]?.trim() === "") cursor += 1;
		const first = /^( *)- /.exec(lines[cursor] ?? "");
		if (first === null) return false;
		const rowIndent = first[1]?.length ?? 0;
		let rowStart = cursor;
		while (rowStart < lines.length) {
			let rowEnd = rowStart + 1;
			while (rowEnd < lines.length) {
				const line = lines[rowEnd] ?? "";
				if (line.trim() === "") {
					rowEnd += 1;
					continue;
				}
				const indent = /^ */.exec(line)?.[0].length ?? 0;
				if (indent < rowIndent || indent === rowIndent && /^\s*-\s/.test(line)) break;
				rowEnd += 1;
			}
			const row = lines.slice(rowStart, rowEnd);
			const firstLine = row[0] ?? "";
			const inlineName = /^\s*-\s+name:\s*(.+)$/.exec(firstLine)?.[1];
			const rowName = inlineName === void 0 ? scalarAt(row, rowIndent + 2, "name") : unquoteScalar(inlineName.trim());
			const rowGroup = rowName === "cordis:group" || scalarAt(row, rowIndent + 2, "group") === "true" || /^\s*-\s+group:\s*true\s*$/.test(firstLine);
			if (rowName === SUBAGENT_DELEGATION_PACKAGE) return true;
			if (rowGroup && groupConfigMounts(row, rowIndent + 2)) return true;
			rowStart = rowEnd;
		}
		return false;
	};
	return groupConfigMounts(block, 2);
}
/**
* Drop the complete top-level entry carrying a delegation mount. In shipped 0.2.x
* presets the group also mounts tools that require the subagents service, so
* removing only the subagent rows leaves an inactive group (#132).
*
* Walk only loader groups. Prompts and ordinary plugin config can mention the
* package name without mounting it. Filtering the parsed list also preserves
* references from kept entries to data originally anchored inside a removed group.
*/
function withoutSubagentDelegation(rows) {
	function mounts(row, seen) {
		if (row === null || typeof row !== "object" || seen.has(row)) return false;
		seen.add(row);
		const entry = row;
		if (entry.name === SUBAGENT_DELEGATION_PACKAGE) return true;
		return (entry.group === true || entry.name === "cordis:group") && Array.isArray(entry.config) && entry.config.some((child) => mounts(child, seen));
	}
	return rows.filter((row) => !mounts(row, /* @__PURE__ */ new Set()));
}
/**
* Transform one source preset composition into its WSL variant: drop the
* execution-world rows, keep everything else verbatim, and append the WSL
* world group. A row id that appears twice in the source is kept once, and a
* world group the source already carries (a preset copied from a generated
* variant) is replaced rather than duplicated, so the variant always mounts
* exactly one world pointing at this installation's providers.
*
* The source's own persistent-shell group is not re-added as such: it registers
* the same `bash` tool name as the WSL world's `dsh-tool-bash`, and the tools
* registry rejects duplicates within one preset layer — the whole variant fails
* to mount and the session falls back to another preset. Its PTY *backend*, on
* the other hand, is exactly what a stateful WSL shell needs, and it is
* config-driven: given the relay in {@link persistentShellRows} it runs
* `wsl.exe … bash` under the host's PTY, and its tool registers the separate
* `persistent-bash` name, so the one-shot `bash` above stays as it is.
* @param source - the source composition text.
* @param shellPath - absolute path of the plugin's built WSL shell provider.
* @param fsPath - absolute path of the plugin's built WSL fs provider.
* @param persistent - the relay, interpreter and sandbox provider a stateful
*   shell needs; omit to generate a world without the persistent-shell rows.
* @param searchPath - absolute path of the plugin's built in-distribution
*   `grep`/`glob` tools; mounted only for a source that had `tool-fs-search`.
* @param jobsPath - absolute path of the plugin's built background-job producer
*   for the persistent shell; mounted only alongside that shell.
* @param imagePath - absolute path of the plugin's built image read, which answers for
*   `read_image` inside this realm; mounted only when a build is supplied for it.
* @param options - `dropSubagentDelegation`: drop the source's copied delegation row instead of
*   keeping it verbatim (issue #60, see {@link SUBAGENT_DELEGATION_PACKAGE}).
* @returns the variant composition text.
*/
function transformPresetForWsl(source, shellPath, fsPath, persistent, searchPath, jobsPath, imagePath, options) {
	const lines = source.split("\n");
	const spans = topLevelSpans(lines);
	const kept = [];
	const seen = /* @__PURE__ */ new Set();
	let sawEditor = false;
	let sawSearch = false;
	let sawJobs = false;
	let personaAppended = false;
	for (const span of spans) {
		const id = spanId(lines, span);
		if (id === void 0) {
			kept.push(...lines.slice(span.start, span.end));
			continue;
		}
		if (seen.has(id)) continue;
		seen.add(id);
		const block = lines.slice(span.start, span.end);
		if (WORLD_ROWS.has(id) || isWslWorldGroup(block)) {
			if (EDITOR_ROWS.has(id)) sawEditor = true;
			if (id === "tool-fs-search") sawSearch = true;
			continue;
		}
		if (options?.dropSubagentDelegation === true && mountsSubagentDelegation(block)) continue;
		if (id === SKILL_FILESYSTEM_ROW) {
			kept.push(...disableSkillWatch(block));
			continue;
		}
		if (id === "persona" && !personaAppended && appendablePersona(lines, span)) {
			kept.push(...appendPersona(lines, span));
			personaAppended = true;
			continue;
		}
		kept.push(...block);
	}
	if (source.includes("str-replace-editor")) sawEditor = true;
	if (source.includes("tool-fs-search")) sawSearch = true;
	if (source.includes("tool-jobs")) sawJobs = true;
	const result = [...kept];
	if (result.length > 0 && result[result.length - 1] !== "") result.push("");
	result.push(wslWorldGroup(shellPath, fsPath, sawEditor, persistent, sawSearch ? searchPath : void 0, jobsPath, sawJobs, imagePath, options?.subprocessPath));
	return result.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\n+$/, "\n");
}
/** Whether an id is one of this plugin's own preset directories. */
function isWslVariantId(id) {
	return id === "wsl" || /^wsl-[a-z0-9-]+$/.test(id);
}
/**
* The first host family release whose `tool-subagent` carries the registration gate.
*
* `@deepseek-ai/dsh-tool-subagent` used to install itself from a bare
* `ctx.on('agent/created', …)` with no `belongsToComposition` gate on that path, and to dedupe
* `scopedInstalls` by **Agent object identity**, so one live copy of the delegation row per
* preset was one more composition: at six (three shipped presets plus this generator's three
* variants) every new Desktop session failed with `tool "subagent" is already registered in
* this scope` (issue #60; deepseek-ai/deepseek-harness discussion #6751).
*
* Upstream removed that whole path in commit `764a51d5` ("refactor(subagent): expose model
* selection only on settings-owning tools", 2026-10-12, +353/−2380). The rewrite deletes the
* `agent/created` listener, `scopedInstalls`, `installing`, `belongsToComposition` and
* `installScoped`: `apply()` now registers one definition per composition, and every preset
* mounts under its own registry-owned `createScope()`, so the tool registry's per-scope
* `ToolLayer` is the only dedupe that is still needed.
*
* Measured by unpacking each published `@deepseek-ai/dsh-tool-subagent` `lib/index.js` and
* counting the four removed identifiers — 0.2.1-rc.5 still carries all four, 0.2.2-alpha.2 and
* every later 0.2.2 release carry none. The umbrella `@deepseek-ai/dsh` publishes in lockstep
* with it, so the family version is a sound discriminator at this boundary.
*/
const SUBAGENT_GATE_RELEASE = "0.2.2-alpha.2";
/**
* Compare two release strings by the family's ordering rules (numeric core, then prerelease
* identifiers, a prerelease sorting before its own release).
*
* Deliberately not semver's full grammar: the host family only ever publishes
* `<major>.<minor>.<patch>` with optional dot-separated `[alpha|rc].<n>` identifiers, and a
* dependency-free parse keeps the pure-node test bucket free of a package it does not declare.
* @param left - a release string.
* @param right - a release string.
* @returns negative, zero or positive as `left` sorts before, with or after `right`.
*/
function compareReleases(left, right) {
	const parse = (value) => {
		const [core = "", pre = ""] = (value.trim().replace(/^v/, "").split("+")[0] ?? "").split("-", 2);
		return {
			core: core.split(".").map((part) => {
				const n = Number.parseInt(part, 10);
				return Number.isFinite(n) ? n : 0;
			}),
			pre: pre === "" ? [] : pre.split(".")
		};
	};
	const a = parse(left);
	const b = parse(right);
	for (let i = 0; i < Math.max(a.core.length, b.core.length); i += 1) {
		const diff = (a.core[i] ?? 0) - (b.core[i] ?? 0);
		if (diff !== 0) return diff;
	}
	if (a.pre.length === 0 && b.pre.length === 0) return 0;
	if (a.pre.length === 0) return 1;
	if (b.pre.length === 0) return -1;
	for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
		const x = a.pre[i];
		const y = b.pre[i];
		if (x === void 0) return -1;
		if (y === void 0) return 1;
		const nx = Number.parseInt(x, 10);
		const ny = Number.parseInt(y, 10);
		const xNumeric = Number.isFinite(nx) && String(nx) === x;
		const yNumeric = Number.isFinite(ny) && String(ny) === y;
		if (xNumeric && yNumeric && nx !== ny) return nx - ny;
		if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
		if (x !== y) return x < y ? -1 : 1;
	}
	return 0;
}
/**
* Whether the host family still carries the upstream duplicate-registration defect.
*
* The predicate is keyed to the release that removed it ({@link SUBAGENT_GATE_RELEASE}); see
* that constant for the measurement. An unreadable version still leans fail-closed — a host
* this plugin cannot name is more likely to lack the gate than to carry it, and the cost
* asymmetry is a missing `subagent` tool against a missing session — but the probe that feeds
* it must therefore be able to read a packaged host (see {@link hostFamilyVersion}), not fall
* back to `undefined` on every Desktop install.
* @param version - the host family's release string, when it could be read.
* @returns true when the generator must not let the copied delegation row through.
*/
function hostLacksSubagentGate(version) {
	if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-(?:alpha|rc)\.\d+)?(?:\+[\w.-]+)?$/.test(version)) return true;
	return compareReleases(version, SUBAGENT_GATE_RELEASE) < 0;
}
/** The variant id for one source preset id. */
function variantIdFor(sourceId) {
	return `wsl-${sourceId.toLowerCase()}`;
}
//#endregion
//#region src/host/variant-directory.ts
/** Legacy on-disk presets. A matching name alone never authorizes replacement or removal. */
const MANIFEST = ".dsh-wsl-variant.json";
function entry(path) {
	return lstatSync(path, { throwIfNoEntry: false });
}
/** Include nested assets, empty directories and their names. Never follow links. */
function fingerprint(root) {
	const hash = createHash("sha256");
	function visit(dir, prefix) {
		for (const name of readdirSync(dir).sort()) {
			if (!prefix && name === MANIFEST) continue;
			const path = join(dir, name);
			const item = lstatSync(path);
			const key = prefix + name;
			if (item.isDirectory()) {
				hash.update(JSON.stringify([key, "dir"]));
				visit(path, key + "/");
			} else if (item.isFile()) {
				const bytes = readFileSync(path);
				hash.update(JSON.stringify([key, bytes.length])).update(bytes);
			} else throw new Error("Cannot verify a linked or special preset file");
		}
	}
	visit(root, "");
	return hash.digest("hex");
}
function owned(dir, id) {
	try {
		const file = join(dir, MANIFEST);
		if (!entry(dir)?.isDirectory() || !entry(file)?.isFile()) return false;
		const manifest = JSON.parse(readFileSync(file, "utf8"));
		return manifest?.version === 1 && manifest.id === id && manifest.sha256 === fingerprint(dir);
	} catch {
		return false;
	}
}
/** Only remove unchanged outputs. A broken source may still need its previous good version. */
function sweepVariants(root, keep) {
	if (!entry(root)?.isDirectory()) return;
	for (const item of readdirSync(root, { withFileTypes: true })) {
		const id = item.name;
		if (!item.isDirectory() || !isWslVariantId(id) || keep.has(id)) continue;
		const dir = join(root, id);
		if (!owned(dir, id)) {
			console.warn(`dsh-wsl-workspace: kept unverified or modified preset ${id}`);
			continue;
		}
		rmSync(dir, { recursive: true });
	}
}
/** Stage in a fresh directory and roll back a failed publish. Never reuse an unverified backup. */
function publishVariant(root, id, source, composition, metadata) {
	if (!isWslVariantId(id)) throw new Error("Invalid WSL preset directory name");
	mkdirSync(root, { recursive: true });
	if (!entry(root)?.isDirectory()) throw new Error("Cannot publish to a linked preset root");
	const dest = join(root, id);
	const previous = dest + ".previous";
	if (entry(previous)) {
		if (!owned(previous, id)) throw new Error(`Preserved unverified backup of ${id}`);
		if (!entry(dest)) renameSync(previous, dest);
		else if (owned(dest, id)) rmSync(previous, { recursive: true });
	}
	if (entry(dest) && !owned(dest, id)) throw new Error(`Preserved unverified or modified preset ${id}`);
	const staging = mkdtempSync(dest + ".staging-");
	try {
		cpSync(source, staging, {
			recursive: true,
			filter(path) {
				const item = lstatSync(path);
				if (!item.isFile() && !item.isDirectory()) throw new Error("Cannot mirror a linked or special preset file");
				return true;
			}
		});
		writeFileSync(join(staging, "agent.cordis.yml"), composition);
		writeFileSync(join(staging, "preset.yml"), metadata);
		const manifest = {
			version: 1,
			id,
			sha256: fingerprint(staging)
		};
		writeFileSync(join(staging, MANIFEST), JSON.stringify(manifest), { flag: "wx" });
		if (entry(dest)) {
			if (!owned(dest, id)) throw new Error(`Preserved changed preset ${id}`);
			renameSync(dest, previous);
		}
		try {
			renameSync(staging, dest);
		} catch (error) {
			if (!entry(dest) && owned(previous, id)) renameSync(previous, dest);
			throw error;
		}
		if (owned(previous, id)) rmSync(previous, { recursive: true });
	} finally {
		rmSync(staging, {
			recursive: true,
			force: true
		});
	}
}
//#endregion
//#region src/host/host-version.ts
/**
* The host family's release, read from wherever this plugin is actually installed.
*
* The variant generator needs the family release to decide whether the upstream
* `tool-subagent` registration gate is present ({@link hostLacksSubagentGate}). Before this
* module existed the probe was one `import.meta.resolve('@deepseek-ai/dsh-tools')` followed by a
* walk up for the manifest, which answers only when the host packages sit on a filesystem the
* plugin's own resolver can walk. On DSH Desktop they do not: the host lives inside
* `app.asar`, and the plugin is loaded from the profile, so that resolve throws
* `ERR_MODULE_NOT_FOUND` and the probe returns `undefined` on every Desktop install. Because the
* predicate is fail-closed, `undefined` reads as "the gate is missing" — which is why narrowing
* the predicate alone would still have stripped the delegation row from every Desktop session.
*
* Strategy order depends on the host:
*
*  1. **Electron/Desktop reads the packaged archive first.** The running executable's `app.asar`
*     is authoritative; a profile-local `dsh-tools` copy may belong to another host release.
*  2. **Plain node resolves and walks.** Correct and cheap where it works (`dsh web`, a dev tree,
*     any profile whose closure is on disk). Unchanged from the pre-existing behaviour.
*  3. **Packaged archive fallback.** A DSH Desktop ships its host at
*     `<resources>/app.asar/dsh/node_modules/@deepseek-ai/dsh-tools`. The archive is a
*     small header (a pickle: two lengths, then a JSON directory) followed by the file data at
*     a 4-byte-aligned offset, so one manifest can be read with plain `node:fs` and two small
*     reads — no Electron API, no `asar` dependency, and no 200 MB slurp.
*
* An archive that cannot be found or parsed returns `undefined`, which keeps the caller's
* fail-closed reading. This module deliberately imports nothing but `node:` builtins: it is
* loaded during boot and is covered by the pure-node test bucket, which must not drag a host
* package in (see `scripts/check-unit-closure.mjs`).
* @module dsh-wsl-workspace/host/host-version
*/
/** The package whose manifest names the host family's release. */
const FAMILY_PACKAGE = "@deepseek-ai/dsh-tools";
/** Where the host family package sits inside a packaged Desktop archive, most likely first. */
const ARCHIVE_MEMBER_CANDIDATES = [`dsh/node_modules/${FAMILY_PACKAGE}/package.json`, `node_modules/${FAMILY_PACKAGE}/package.json`];
/** The pickle header's byte length: two length fields, then the payload length. */
const PICKLE_HEADER_BYTES = 16;
/** Round up to the 4-byte alignment the archive pads its directory to. */
function align4(value) {
	return Math.ceil(value / 4) * 4;
}
/**
* Read one text member out of an asar archive.
*
* The container is Electron's, and its shape is small enough to read directly: 16 bytes of
* pickle header whose third `uint32` is the JSON directory's length, that directory, then the
* member data at a 4-byte-aligned offset. Every member is described by a `size` and an `offset`
* counted from that data base.
* @param archive - absolute path to the `.asar` file.
* @param member - slash-separated path inside the archive, with no leading slash.
* @returns the member's text, or `undefined` when it is absent, unpacked, or unreadable.
*/
function readArchiveMember(archive, member) {
	let fd;
	try {
		if (!existsSync(archive) || !statSync(archive).isFile()) return void 0;
		fd = openSync(archive, "r");
		const head = Buffer.alloc(PICKLE_HEADER_BYTES);
		if (readSync(fd, head, 0, PICKLE_HEADER_BYTES, 0) < PICKLE_HEADER_BYTES) return void 0;
		const directorySize = head.readUInt32LE(12);
		if (directorySize === 0 || directorySize > statSync(archive).size) return void 0;
		const directoryText = Buffer.alloc(directorySize);
		if (readSync(fd, directoryText, 0, directorySize, PICKLE_HEADER_BYTES) < directorySize) return void 0;
		let node = JSON.parse(directoryText.toString("utf8"));
		for (const part of member.split("/")) {
			const files = node.files;
			node = files === void 0 ? void 0 : files[part];
			if (node === void 0) return void 0;
		}
		const entry = node;
		if (entry.files !== void 0 || entry.unpacked === true) return void 0;
		const size = Number(entry.size);
		const offset = Number(entry.offset);
		if (!Number.isSafeInteger(size) || !Number.isSafeInteger(offset) || size <= 0 || offset < 0) return void 0;
		const start = align4(PICKLE_HEADER_BYTES + directorySize) + offset;
		const fileSize = statSync(archive).size;
		if (!Number.isSafeInteger(start) || start < 0 || start > fileSize || size > fileSize - start) return void 0;
		const bytes = Buffer.alloc(size);
		if (readSync(fd, bytes, 0, size, start) < size) return void 0;
		return bytes.toString("utf8");
	} catch {
		return;
	} finally {
		if (fd !== void 0) closeSync(fd);
	}
}
/**
* The archive paths a DSH Desktop install of this process could be running from.
*
* Pure on purpose: every fact is a parameter, so a test can describe a Desktop that is not the
* one running it. `resourcesPath` is Electron's own answer and comes first; the derivation from
* the executable covers a host that launches before that property is set (and keeps the check
* meaningful when a test passes only an `execPath`).
* @param input - the facts to derive candidates from.
* @returns candidate archive paths, without duplicates, most likely first.
*/
function archiveCandidates(input) {
	const found = [];
	const add = (value) => {
		if (value === void 0 || value === "") return;
		if (!found.includes(value)) found.push(value);
	};
	if (input.resourcesPath !== void 0 && input.resourcesPath !== "") add(join(input.resourcesPath, "app.asar"));
	if (input.execPath !== void 0 && input.execPath !== "") {
		const dir = dirname(input.execPath);
		add(join(dir, "resources", "app.asar"));
		if (input.platform === "darwin" || dir.includes("Contents")) add(join(dir, "..", "Resources", "app.asar"));
	}
	return found;
}
/**
* Walk up from one resolved module URL until a manifest names the family package.
*
* A manifest at the package root names the package; the walk stops there rather than trusting
* whatever a hoisted parent claims.
* @param entry - the module URL the resolver returned.
* @returns the version it declares, or `undefined` when no manifest on the way names it.
*/
function versionFromResolvedEntry(entry) {
	const start = entry.startsWith("file:") ? fileURLToPath(entry) : entry;
	let dir = dirname(start);
	for (let depth = 0; depth < 8; depth += 1) {
		const manifestPath = join(dir, "package.json");
		if (existsSync(manifestPath)) {
			const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
			if (manifest.name === FAMILY_PACKAGE && typeof manifest.version === "string") return manifest.version;
		}
		const parent = dirname(dir);
		if (parent === dir) return void 0;
		dir = parent;
	}
}
/**
* The host family's release, when it can be named.
*
* @param probe - the host facts; defaults to this process.
* @returns the version string, or `undefined` when neither strategy names it.
*/
function hostFamilyVersion(probe = {}) {
	const archives = archiveCandidates({
		resourcesPath: probe.resourcesPath ?? process.resourcesPath,
		execPath: probe.execPath ?? process.execPath,
		platform: probe.platform ?? process.platform
	});
	const versionFromArchive = (archive) => {
		for (const member of ARCHIVE_MEMBER_CANDIDATES) {
			const text = readArchiveMember(archive, member);
			if (text === void 0) continue;
			try {
				const manifest = JSON.parse(text);
				if (manifest.name === FAMILY_PACKAGE && typeof manifest.version === "string") return manifest.version;
			} catch {}
		}
	};
	if (probe.electron === true) for (const archive of archives) {
		if (!existsSync(archive)) continue;
		return versionFromArchive(archive);
	}
	if (probe.resolve !== void 0) try {
		const version = versionFromResolvedEntry(probe.resolve(FAMILY_PACKAGE));
		if (version !== void 0) return version;
	} catch {}
	for (const archive of archives) {
		const version = versionFromArchive(archive);
		if (version !== void 0) return version;
	}
}
/**
* The resolver `hostFamilyVersion` should be given for this runtime.
* @returns the default resolver bound to this module, or `undefined` when the runtime has none.
*/
function defaultResolver() {
	const resolve = import.meta.resolve;
	if (typeof resolve !== "function") return void 0;
	return (specifier) => resolve.call(import.meta, specifier);
}
//#endregion
//#region src/host/wsl-skills.ts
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
function readablePath(distro, linuxPath) {
	return mntToWindowsPath(linuxPath) ?? joinUnc(distro, linuxPath);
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
function workspaceOf(cwd) {
	if (cwd === void 0 || cwd === "") return null;
	const host = hostDirectory(cwd);
	if (!host) return null;
	const { linuxPath } = host;
	if (host.distro) return {
		distro: host.distro,
		linuxPath
	};
	const stored = getWindowsWorkspace(cwd);
	if (stored === void 0) return null;
	const distro = stored.distro ?? process.env.DSH_WSL_DISTRO ?? defaultDistroSync();
	if (distro === void 0 || distro === "") return null;
	return {
		distro,
		linuxPath
	};
}
/** Project ranks copied from @deepseek-ai/dsh-skill-filesystem so WSL and host entries interleave identically. */
const PROJECT_DSH_RANK = 100;
const PROJECT_AGENTS_RANK = 200;
/** How many directory levels below the workspace root are scanned. */
const MAX_SCAN_DEPTH = 4;
/** Maximum distinct skill directories published per lookup. */
const MAX_SKILL_ROOTS = 64;
/** Maximum directories visited per lookup (an absolute blast-radius cap). */
const MAX_VISITED_DIRECTORIES = 4096;
/**
* How many Linux symlinks one lookup may hand to the distribution (a second
* blast-radius cap, and a latency cap: each resolution is a short `wsl.exe`
* call, so a tree with hundreds of links cannot stall the catalog).
*/
const MAX_LINK_RESOLUTIONS = 32;
/** How many parent levels above the session cwd are searched for a `.git` project marker. */
const MAX_ANCESTOR_WALK = 64;
/**
* How many directories one discovery layer may probe at once.
*
* A `readdir` over the `\\wsl.localhost\…` share measured 15.6 ms against 1.6 ms
* for a `stat`, and a budget-sized walk is 4096 directories: probing one
* directory at a time costs 20-30 s, which is what a turn in a large workspace
* used to wait for. The layer stays bounded so the share is never flooded; node's
* own filesystem thread pool is what ultimately caps the real parallelism.
*/
const WALK_CONCURRENCY = 16;
/** Maximum cached lookups (one entry per distinct scan root across sessions). */
const CACHE_MAX_ENTRIES = 32;
/**
* How often a served scan root is re-checked for catalog changes: the skills
* directories it published, plus one modification stamp per skill file. This is
* the pass that makes a skill added — or a description edited — mid-session
* visible on the model's next request.
*/
const REFRESH_POLL_MS = 3e3;
/**
* How often the full re-discovery walk runs for a served scan root. Only a walk
* can find a skills directory that did not exist before (a new nested project,
* say), and it costs one `readdir` per visited directory, so it runs on its own
* slower cadence instead of on every poll. It used to be the only pass, at
* {@link REFRESH_POLL_MS}'s old value of 10 s.
*/
const DISCOVERY_POLL_MS = 3e4;
/** Kebab-case skill names, matching the host grammar. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Directory names that never contain project skill roots (safe to prune while walking). */
const PRUNED_DIRECTORY_NAMES = /* @__PURE__ */ new Set([
	".git",
	".hg",
	".svn",
	".bzr",
	"node_modules",
	".venv",
	"venv",
	".tox",
	".pants.d",
	".next",
	".nuxt",
	"dist",
	"build",
	"out",
	"coverage",
	"__pycache__",
	".mypy_cache",
	".pytest_cache",
	".ruff_cache",
	".cache",
	".idea",
	".vscode",
	".serverless",
	".terraform",
	".yarn",
	".pnpm-store"
]);
/** The node:fs/promises implementation the provider uses in production. */
const nodeSkillIo = {
	readdir: async (path, options) => readdir(path, options),
	readFile: async (path, options) => readFile(path, options),
	stat: async (path) => stat(path),
	resolveLinks: async (uncPaths) => resolveLinuxSymlinks(uncPaths),
	observe: openObservation
};
/** A production walk has a single guest connection. Never fall back from
* a broken channel to the share, even if WSL reported Running earlier. */
function backgroundIo(io, distro, scan, active) {
	let suspended = false;
	const current = () => !suspended && !scan.aborted && active();
	const suspend = () => {
		suspended = true;
		throw new Error("WSL skill poll suspended");
	};
	let stream;
	const observe = async (operation, path) => {
		if (!current() || !io.observe) return suspend();
		try {
			const read = await (stream ??= io.observe(distro, scan));
			if (!current()) return suspend();
			return await read(operation, path);
		} catch {
			return suspend();
		}
	};
	const metadata = async (op, path) => {
		const unc = parseWslUnc(path);
		if (!unc || unc.distro !== distro) return suspend();
		const fields = await observe(op, unc.linuxPath);
		if (fields[0] === "error" || fields[0] === "missing") throw new Error("Unavailable entry");
		return fields;
	};
	return {
		guarded: {
			async readdir(path, options) {
				if (!current()) return suspend();
				if (!io.observe || windowsToMntPath(path)) return io.readdir(path, options);
				const [kind, ...children] = await metadata("list", path);
				if (kind !== "directory") return suspend();
				return children.map((item) => ({
					name: item.slice(1),
					isDirectory: () => item[0] === "d",
					isFile: () => item[0] === "f",
					isSymbolicLink: () => item[0] === "l"
				}));
			},
			async stat(path) {
				if (!current()) return suspend();
				if (!io.observe || windowsToMntPath(path)) return io.stat(path);
				const [kind, stamp] = await metadata("stat", path);
				if (kind === "directory" || kind === "link") return { isDirectory: () => kind === "directory" };
				const [time, size] = stamp?.split("|") ?? [];
				if (kind !== "file" || !time || !size || !Number.isFinite(Date.parse(time)) || !Number.isFinite(Number(size))) return suspend();
				return {
					isDirectory: () => false,
					mtimeMs: Date.parse(time),
					size: Number(size)
				};
			},
			readFile: async () => suspend(),
			...io.resolveLinks === void 0 ? {} : { async resolveLinks(paths) {
				if (!current()) return suspend();
				if (!io.observe) return io.resolveLinks(paths);
				return Promise.all(paths.map(async (path) => {
					const [kind, real] = await metadata("link", path);
					if (kind !== "target") return suspend();
					return real ? joinUnc(distro, real) : void 0;
				}));
			} }
		},
		current
	};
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
async function nearestGitAncestor(distro, linuxDir, io) {
	let current = linuxDir;
	for (let levels = 0; levels <= MAX_ANCESTOR_WALK; levels += 1) {
		try {
			await io.stat(readablePath(distro, posix.join(current, ".git")));
			return current;
		} catch {}
		const parent = posix.dirname(current);
		if (parent === current) return void 0;
		current = parent;
	}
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
async function probeDirectory(distro, dir, depth, io) {
	let entries;
	if (depth < MAX_SCAN_DEPTH) try {
		entries = await io.readdir(readablePath(distro, dir), { withFileTypes: true });
	} catch {}
	const listed = entries ?? [];
	const allMarkers = PROJECT_SKILL_MARKERS.map(([marker]) => marker);
	const roots = await skillRootsOfDirectory(distro, dir, io, entries === void 0 ? allMarkers : allMarkers.filter((marker) => listed.some((entry) => entry.name === marker)));
	const children = [];
	const links = [];
	for (const entry of listed) {
		if (PRUNED_DIRECTORY_NAMES.has(entry.name)) continue;
		if (entry.name.startsWith(".") && entry.name !== ".dsh" && entry.name !== ".agents") continue;
		if (entry.name === ".dsh" || entry.name === ".agents") continue;
		const childPath = posix.join(dir, entry.name);
		if (entry.isDirectory()) {
			children.push([childPath, depth + 1]);
			continue;
		}
		if (!entry.isSymbolicLink()) continue;
		try {
			if ((await io.stat(readablePath(distro, childPath))).isDirectory()) {
				children.push([childPath, depth + 1]);
				continue;
			}
		} catch {}
		links.push([childPath, depth + 1]);
	}
	return {
		roots,
		children,
		links
	};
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
async function discoverSkillRoots(distro, linuxRoot, io) {
	const roots = [];
	const visited = /* @__PURE__ */ new Set();
	const truncated = /* @__PURE__ */ new Set();
	let linksResolved = 0;
	let frontier = [[linuxRoot, 0]];
	while (frontier.length > 0 && roots.length < MAX_SKILL_ROOTS) {
		const layer = [];
		let cutByVisitBudget = false;
		for (const item of frontier) {
			if (visited.has(item[0])) continue;
			if (visited.size >= MAX_VISITED_DIRECTORIES) {
				cutByVisitBudget = true;
				continue;
			}
			visited.add(item[0]);
			layer.push(item);
		}
		if (layer.length === 0) break;
		const probes = new Array(layer.length);
		let next = 0;
		await Promise.all(Array.from({ length: Math.min(WALK_CONCURRENCY, layer.length) }, async () => {
			for (let index = next; index < layer.length; index = next) {
				next += 1;
				const [dir, depth] = layer[index];
				probes[index] = await probeDirectory(distro, dir, depth, io);
			}
		}));
		const nextLayer = [];
		const links = [];
		for (const probe of probes) {
			if (probe === void 0) continue;
			const room = MAX_SKILL_ROOTS - roots.length;
			if (probe.roots.length > room) truncated.add("roots");
			roots.push(...probe.roots.slice(0, room));
			nextLayer.push(...probe.children);
			links.push(...probe.links);
		}
		if (links.length > 0 && io.resolveLinks !== void 0) {
			const roomForLinks = MAX_LINK_RESOLUTIONS - linksResolved;
			const batch = links.slice(0, Math.max(0, roomForLinks));
			linksResolved += batch.length;
			if (links.length > batch.length) truncated.add("links");
			const resolved = await io.resolveLinks(batch.map(([path]) => joinUnc(distro, path)));
			for (let index = 0; index < batch.length; index += 1) {
				const real = resolved[index];
				if (real === void 0) continue;
				try {
					if ((await io.stat(real)).isDirectory()) nextLayer.push([uncToLinux(real), batch[index][1]]);
				} catch {}
			}
		}
		const unvisitedRemain = nextLayer.some(([path]) => !visited.has(path));
		if (visited.size >= MAX_VISITED_DIRECTORIES && (cutByVisitBudget || unvisitedRemain)) {
			truncated.add("visited");
			break;
		}
		if (roots.length >= MAX_SKILL_ROOTS && (cutByVisitBudget || unvisitedRemain)) {
			truncated.add("roots");
			break;
		}
		frontier = nextLayer;
	}
	return {
		roots,
		truncated: [...truncated].sort()
	};
}
/** The two project skill markers, with the source and rank each publishes. */
const PROJECT_SKILL_MARKERS = [[
	".dsh",
	"project-dsh",
	PROJECT_DSH_RANK
], [
	".agents",
	"project-agents",
	PROJECT_AGENTS_RANK
]];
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
async function skillRootsOfDirectory(distro, linuxDir, io, markers = PROJECT_SKILL_MARKERS.map(([marker]) => marker)) {
	const result = [];
	for (const [marker, source, rank] of PROJECT_SKILL_MARKERS) {
		if (!markers.includes(marker)) continue;
		const path = readablePath(distro, posix.join(linuxDir, marker, "skills"));
		try {
			if ((await io.stat(path)).isDirectory()) result.push({
				path,
				source,
				rank
			});
		} catch {}
	}
	return result;
}
/** List one skills directory's entries (directory bundles and flat `.md` skills). */
async function listSkillEntries(root, io) {
	let dirents;
	try {
		dirents = await io.readdir(root.path, { withFileTypes: true });
	} catch {
		return [];
	}
	const entries = [];
	for (const entry of dirents) if (entry.isDirectory()) entries.push({
		name: entry.name,
		kind: "bundle",
		path: join(root.path, entry.name, "SKILL.md")
	});
	else if (entry.isFile() && entry.name.endsWith(".md")) entries.push({
		name: entry.name.slice(0, -3),
		kind: "flat",
		path: join(root.path, entry.name)
	});
	return entries.sort((a, b) => a.name.localeCompare(b.name));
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
async function shapeOfRoot(root, entries, io) {
	const stamps = await Promise.all(entries.map(async (entry) => {
		try {
			const info = await io.stat(entry.path);
			return `${entry.name}:${entry.kind}:${Math.trunc(info.mtimeMs ?? 0)}:${info.size ?? 0}`;
		} catch {
			return `${entry.name}:${entry.kind}:gone`;
		}
	}));
	return `${root.path}\u0001${stamps.sort().join(",")}`;
}
/** Read and parse one skill file; `undefined` when missing or unparsable. */
async function readSkill(path, io, signal) {
	signal?.throwIfAborted();
	let raw;
	try {
		raw = await io.readFile(path, { encoding: "utf8" });
	} catch {
		return;
	}
	signal?.throwIfAborted();
	return parseSkillFrontmatter(raw);
}
/**
* Parse the frontmatter subset skill files use: `---` fenced YAML with
* `name` / `description` / `whenToUse` / `user-invocable` /
* `disable-model-invocation`. Single-line scalars and block scalars
* (`|` literal, `>` folded) are understood; anything else is skipped,
* matching the shipped provider's leniency: a bad file must not fail
* the catalog.
*/
function parseSkillFrontmatter(raw) {
	if (raw.charCodeAt(0) === 65279) raw = raw.slice(1);
	const firstLineEnd = raw.indexOf("\n");
	if (firstLineEnd < 0) return void 0;
	if (raw.slice(0, firstLineEnd).replace(/\r$/, "") !== "---") return void 0;
	const start = firstLineEnd + 1;
	const closing = findFrontmatterEnd(raw, start);
	if (closing === void 0) return void 0;
	const lines = raw.slice(start, closing).split("\n");
	const fields = /* @__PURE__ */ new Map();
	for (let index = 0; index < lines.length; index += 1) {
		const line = (lines[index] ?? "").replace(/\r$/, "");
		const block = /^([A-Za-z0-9-]+):\s*([|>])[+-]?\s*$/.exec(line);
		if (block !== null) {
			const value = parseBlockScalar(lines, index, block[2] === ">");
			index = value.nextLineIndex;
			if (value.text !== "") fields.set(block[1] ?? "", value.text);
			continue;
		}
		const match = /^([A-Za-z0-9-]+):\s*(.*)$/.exec(line);
		if (match === null) continue;
		const value = match[2]?.trim() ?? "";
		if (value !== "") fields.set(match[1] ?? "", unquote(value));
	}
	const name = fields.get("name") ?? "";
	const description = fields.get("description") ?? "";
	if (!SKILL_NAME.test(name) || description === "") return;
	const whenToUse = fields.get("whenToUse");
	return {
		name,
		description,
		...whenToUse !== void 0 && whenToUse !== "" ? { whenToUse } : {},
		invocation: {
			modelInvocable: !frontmatterBoolean(fields, "disable-model-invocation"),
			userInvocable: frontmatterBoolean(fields, "user-invocable", true)
		},
		content: raw.slice(closing).trim()
	};
}
/**
* Collect a YAML block scalar (`key: |` literal or `key: >` folded) starting
* at `startIndex`'s following lines. The block runs until the first
* non-indented, non-blank line; its common indentation is stripped.
* @returns the scalar text and the index of the last consumed line.
*/
function parseBlockScalar(lines, startIndex, folded) {
	const collected = [];
	let indent;
	let index = startIndex;
	while (index + 1 < lines.length) {
		index += 1;
		const next = (lines[index] ?? "").replace(/\r$/, "");
		if (next.trim() === "") {
			collected.push("");
			continue;
		}
		const indented = /^([ \t]+)(.*)$/.exec(next);
		if (indented === null) {
			index -= 1;
			break;
		}
		const lead = indented[1] ?? "";
		const rest = indented[2] ?? "";
		indent ??= lead;
		collected.push(lead.startsWith(indent) ? rest : lead.replace(/^[ \t]+/, "") + rest);
	}
	while (collected.length > 0 && collected[collected.length - 1] === "") collected.pop();
	return {
		text: (folded ? collected.filter((line) => line !== "").join(" ") : collected.join("\n")).trim(),
		nextLineIndex: index
	};
}
/** Locate the closing `---` line of a frontmatter block. */
function findFrontmatterEnd(raw, start) {
	let lineStart = start;
	while (lineStart <= raw.length) {
		const nextNewline = raw.indexOf("\n", lineStart);
		const lineEnd = nextNewline < 0 ? raw.length : nextNewline;
		if (raw.slice(lineStart, lineEnd).replace(/\r$/, "") === "---") return lineEnd + 1;
		if (nextNewline < 0) return void 0;
		lineStart = nextNewline + 1;
	}
}
/** Strip one level of matching quotes from a scalar value. */
function unquote(value) {
	if (value.length >= 2) {
		const first = value[0];
		const last = value[value.length - 1];
		if (first === "\"" && last === "\"" || first === "'" && last === "'") return value.slice(1, -1);
	}
	return value;
}
/** Boolean semantics for `user-invocable` / `disable-model-invocation` (matches the host parser). */
function frontmatterBoolean(fields, key, dflt = false) {
	const value = fields.get(key);
	if (value === void 0) return dflt;
	switch (value.toLowerCase()) {
		case "true":
		case "yes":
		case "on":
		case "1": return true;
		case "false":
		case "no":
		case "off":
		case "0": return false;
		default: return dflt;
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
var WslSkillsProvider = class {
	name = "wsl-workspace";
	control;
	io;
	refreshMs;
	/** Cheap polls between two full discovery walks (at least one). */
	walkEveryPolls;
	/** The published catalog per scan root, served until its detector drops it. */
	cache = /* @__PURE__ */ new Map();
	/** A deterministic budget cut would otherwise repeat on every lookup and every background walk. */
	truncationWarned = false;
	/** One change detector per served scan root, keyed like {@link cache}. */
	detectors = /* @__PURE__ */ new Map();
	constructor(control, io = nodeSkillIo, refreshMs = REFRESH_POLL_MS, discoveryMs = DISCOVERY_POLL_MS) {
		this.control = control;
		this.io = io;
		this.refreshMs = refreshMs;
		this.walkEveryPolls = Math.max(1, Math.round(discoveryMs / refreshMs));
		control.signal.addEventListener("abort", () => {
			for (const detector of this.detectors.values()) clearInterval(detector.timer);
			this.detectors.clear();
			this.cache.clear();
		}, { once: true });
	}
	/**
	* Name a budget-truncated catalog once per provider lifetime. A deterministic cap produces
	* the same partial list on every turn and background walk, so repeating it would turn a real
	* omission into log noise; one sentence names which budget cut the walk short.
	* @param truncated - budgets that left part of the tree unvisited in this walk.
	*/
	warnIfTruncated(truncated) {
		if (this.truncationWarned || truncated.length === 0 || this.control.warn === void 0) return;
		this.truncationWarned = true;
		const labels = {
			visited: `directory visit budget (${MAX_VISITED_DIRECTORIES})`,
			roots: `skill root budget (${MAX_SKILL_ROOTS})`,
			links: `symlink resolution budget (${MAX_LINK_RESOLUTIONS})`
		};
		this.control.warn(`dsh-wsl-workspace: WSL skill catalog is partial — hit ${truncated.map((kind) => labels[kind]).join(" and ")}; this is a bounded view, not the whole tree. Narrow the workspace or raise the scan budget.`);
	}
	/**
	* Discover nested project skills for a WSL UNC session workspace.
	* @param options - lookup options; `cwd` selects the WSL workspace.
	* @returns candidates for every `.dsh/skills` / `.agents/skills` under the
	*   session's scan root — the nearest `.git` ancestor of the cwd, else the
	*   cwd itself — or an empty array for non-WSL lookups.
	*/
	async list(options) {
		this.control.signal.throwIfAborted();
		options.signal?.throwIfAborted();
		const workspace = workspaceOf(options.cwd);
		if (workspace === null) return [];
		const unc = {
			distro: workspace.distro,
			linuxPath: workspace.linuxPath
		};
		const scanRoot = await nearestGitAncestor(unc.distro, unc.linuxPath, this.io) ?? unc.linuxPath;
		const cacheKey = `${unc.distro}\u0000${scanRoot}`;
		const cached = this.cache.get(cacheKey);
		if (cached !== void 0 && !this.detectors.get(cacheKey)?.suspended) {
			this.cache.delete(cacheKey);
			this.cache.set(cacheKey, cached);
			return [...cached];
		}
		const discovery = await discoverSkillRoots(unc.distro, scanRoot, this.io);
		this.warnIfTruncated(discovery.truncated);
		const roots = discovery.roots;
		const candidates = [];
		const seenSkills = /* @__PURE__ */ new Set();
		const signature = [];
		for (const root of roots) {
			const entries = await listSkillEntries(root, this.io);
			signature.push(await shapeOfRoot(root, entries, this.io));
			for (const entry of entries) {
				options.signal?.throwIfAborted();
				const parsed = await readSkill(entry.path, this.io, options.signal);
				if (parsed === void 0) continue;
				const fingerprint = `${parsed.name}\u0000${parsed.content}`;
				if (seenSkills.has(fingerprint)) continue;
				seenSkills.add(fingerprint);
				candidates.push({
					name: parsed.name,
					description: parsed.description,
					...parsed.whenToUse !== void 0 ? { whenToUse: parsed.whenToUse } : {},
					invocation: parsed.invocation,
					source: root.source,
					provider: this.name,
					rank: root.rank,
					locator: {
						path: entry.path,
						directory: entry.kind === "bundle" ? join(entry.path, "..") : root.path
					},
					path: entry.path
				});
			}
		}
		this.control.signal.throwIfAborted();
		options.signal?.throwIfAborted();
		this.cache.set(cacheKey, candidates);
		while (this.cache.size > CACHE_MAX_ENTRIES) {
			const oldest = this.cache.keys().next().value;
			if (oldest === void 0) break;
			this.cache.delete(oldest);
			const old = this.detectors.get(oldest);
			if (old !== void 0) clearInterval(old.timer);
			this.detectors.delete(oldest);
		}
		this.watch(cacheKey, unc.distro, scanRoot, signature.join(""), roots);
		return [...candidates];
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
	watch(cacheKey, distro, scanRoot, signature, roots) {
		const existing = this.detectors.get(cacheKey);
		if (existing !== void 0) clearInterval(existing.timer);
		const detector = {
			timer: setInterval(() => void this.detect(cacheKey, distro, scanRoot), this.refreshMs),
			signature,
			roots,
			polls: 0,
			busy: false,
			suspended: false
		};
		if (typeof detector.timer.unref === "function") detector.timer.unref();
		this.detectors.set(cacheKey, detector);
	}
	/** One poll: the cheap pass always, the discovery walk on its own cadence. */
	async detect(cacheKey, distro, scanRoot) {
		const detector = this.detectors.get(cacheKey);
		if (detector === void 0 || this.control.signal.aborted) return;
		if (detector.busy) return;
		detector.busy = true;
		const scan = new AbortController();
		const scope = AbortSignal.any([this.control.signal, scan.signal]);
		const { guarded, current } = backgroundIo(this.io, distro, scope, () => !this.control.signal.aborted && this.detectors.get(cacheKey) === detector);
		try {
			const walk = detector.suspended || ++detector.polls >= this.walkEveryPolls;
			let signature;
			try {
				const discovered = walk ? await discoverSkillRoots(distro, scanRoot, guarded) : void 0;
				if (!current()) return;
				signature = await this.shape(discovered?.roots ?? detector.roots, guarded);
				if (!current()) return;
				this.warnIfTruncated(discovered?.truncated ?? []);
				if (discovered !== void 0) {
					detector.roots = discovered.roots;
					detector.polls = 0;
				}
			} catch {
				return;
			}
			if (signature === detector.signature) return;
			clearInterval(detector.timer);
			this.detectors.delete(cacheKey);
			this.cache.delete(cacheKey);
			this.control.invalidate();
		} finally {
			detector.suspended = !current();
			scan.abort();
			detector.busy = false;
		}
	}
	/** The shape of one root set: paths, entry names, kinds and file stamps. */
	async shape(roots, io) {
		const parts = [];
		for (const root of roots) parts.push(await shapeOfRoot(root, await listSkillEntries(root, io), io));
		return parts.join("");
	}
	/**
	* Load a complete skill body for a previously listed candidate.
	* @param candidate - the candidate this provider returned.
	* @param options - lookup options whose signal cancels the read.
	* @returns the full skill, or `undefined` if the file disappeared.
	*/
	async get(candidate, options) {
		this.control.signal.throwIfAborted();
		const parsed = await readSkill(candidate.locator.path, this.io, options.signal);
		if (parsed === void 0 || parsed.name !== candidate.name) return void 0;
		return {
			name: parsed.name,
			description: parsed.description,
			...parsed.whenToUse !== void 0 ? { whenToUse: parsed.whenToUse } : {},
			invocation: parsed.invocation,
			source: candidate.source,
			provider: candidate.provider,
			rank: candidate.rank,
			locator: candidate.locator,
			path: candidate.path,
			content: parsed.content
		};
	}
};
//#endregion
//#region src/index.ts
/** The HTTP route this plugin serves (a relative, same-origin path). */
const DEFAULT_ROUTE = "/wsl-workspace/api";
/**
* Bilingual display labels for the shipped source modes, matching the app's
* own built-in copy in each language — note the `code` preset is "PTC 模式"
* in the Chinese copy but "Code mode" in English. The DSH picker localizes
* only the four built-in ids itself; `wsl-*` variant ids render the
* preset.yml text verbatim, so the plugin writes one bilingual string so
* both locales can identify each variant. Custom presets keep their own
* name.
*
* This table is consulted before anything the release publishes, so every id
* the mode has ever carried needs an entry. `code` was the id up to
* `0.1.0-rc.8` and `ptc` is the id from `0.1.1` on; without the `ptc` entry the
* lookup returned undefined and the variant fell through to the release's own
* display name — which `0.1.7` does not publish at all, leaving the mode named
* `WSL · ptc` with the generic description `WSL execution world for ptc: …`.
*/
const MODE_DISPLAY_LABELS = {
	standard: {
		en: "Standard mode",
		zh: "标准模式"
	},
	code: {
		en: "Code mode",
		zh: "PTC 模式"
	},
	ptc: {
		en: "PTC mode",
		zh: "PTC 模式"
	},
	minimal: {
		en: "Minimal mode",
		zh: "极简模式"
	},
	cordis: {
		en: "Creator mode",
		zh: "创造模式"
	}
};
/**
* Quote a value as a single-line YAML single-quoted scalar. Plain scalars
* cannot contain `: ` (colon + space), which plain English sentences do —
* written unquoted they make the whole preset.yml unparsable, dropping the
* name, description and order together.
*/
function yamlScalar(value) {
	return `'${value.replace(/'/g, "''")}'`;
}
/** The variant name for one shipped mode (bilingual) or a custom preset. */
function variantName(presetId, sourceName) {
	const labels = MODE_DISPLAY_LABELS[presetId];
	return labels === void 0 ? `WSL · ${sourceName}` : `WSL · ${labels.en}（${labels.zh}）`;
}
/**
* The variant description, shown as the mode menu's second line.
*
* Deliberately the SAME line for every variant, and it does not name the mode:
* the row's own title already reads `WSL · PTC mode（PTC 模式）`, so an earlier
* draft that repeated that inside the description made eight rows read as eight
* copies of one sentence. Chinese carries the copy because the product copy is
* Chinese; the mode names stay bilingual in the title.
*/
function variantDescription() {
	return "bash 与文件工具在发行版内运行 · 退出：模式选择器（单会话）／工作区菜单（整个工作区）";
}
const MAX_BODY_BYTES = 1048576;
/** Valid WSL distribution names: one path-safe segment (no separators, no dot-dirs). */
const DISTRO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/;
/** The loopback hostnames the data route answers to (DNS-rebinding fence). */
const LOOPBACK_HOSTNAMES = /* @__PURE__ */ new Set([
	"localhost",
	"127.0.0.1",
	"::1",
	"::ffff:127.0.0.1"
]);
/** True when a socket address is loopback (any IPv4/IPv6 spelling). */
function isLoopback(address) {
	return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}
/** The hostname part of a `Host` header value (port and IPv6 brackets stripped). */
function hostNameOf(host) {
	if (host.startsWith("[")) {
		const end = host.indexOf("]");
		return end >= 0 ? host.slice(1, end) : host;
	}
	return host.split(":")[0] ?? "";
}
/** True when the request's `Host` header names a loopback host. */
function isLoopbackHost(host) {
	return host !== void 0 && LOOPBACK_HOSTNAMES.has(hostNameOf(host).toLowerCase());
}
/**
* Validate a wire-supplied distribution name before it becomes a UNC segment:
* an attacker-controlled segment containing separators or `..` would escape
* the `\\wsl.localhost\` share structure into arbitrary UNC paths.
* @param value - the raw wire value.
* @returns the validated distro name.
*/
function requireDistro(value) {
	if (typeof value !== "string" || !DISTRO_PATTERN.test(value) || value === "." || value === "..") throw new Error("distro must be a valid WSL distribution name");
	return value;
}
/** Human text for an unknown rejection. */
function messageOf(value) {
	return value instanceof Error ? value.message : String(value);
}
/** Write one JSON envelope. */
function json(res, status, body) {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"x-content-type-options": "nosniff"
	});
	res.end(JSON.stringify(body));
}
/** Collect and parse the request body, bounded. */
async function readBody(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += buffer.length;
		if (size > MAX_BODY_BYTES) throw new Error("request body is too large");
		chunks.push(buffer);
	}
	const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("request body must be a JSON object");
	return parsed;
}
/** Normalize a Linux path for the wire (rejecting non-absolute input). */
function requireLinuxPath(value, label) {
	if (typeof value !== "string" || !isAbsoluteLinuxPath(value)) throw new Error(`${label} must be an absolute Linux path`);
	return normalizeLinuxPath(value);
}
/** Validate a wire-supplied workspace path and return its canonical UNC form. */
function requireWslUnc(value) {
	if (typeof value !== "string") throw new Error("path must be a string");
	const canonical = canonicalWslUnc(value);
	if (canonical === null) throw new Error("path must be a WSL UNC workspace path");
	return canonical;
}
/**
* Validate a wire-supplied workspace path in **either** key shape the store
* uses: a WSL UNC path, or the Windows drive path a `/mnt/<drive>` workspace is
* registered under. `requireWslUnc` cannot serve the second, and folding it into
* a `{exists:false}`-style answer is exactly what made issue #129 unrecoverable.
*/
function requireWorkspacePath(value) {
	if (typeof value !== "string" || value.trim() === "") throw new Error("path must be a workspace path");
	return value;
}
/**
* Resolve one directory listing for the dialog. The 9P share (`\\wsl.localhost\…`)
* serves only the ext4 volume: `/mnt/<drive>` (drvfs) reads return Access
* denied, so drvfs paths are read through their Windows drive spelling and
* `/mnt` itself is synthesized from the drives present on the host.
*/
function listWslDir(distro, linuxPath) {
	if (linuxPath === "/mnt") {
		const entries = [];
		for (let i = 0; i < 26; i++) {
			const letter = String.fromCharCode(65 + i);
			try {
				if (statSync(`${letter}:\\`).isDirectory()) entries.push({
					name: letter.toLowerCase(),
					kind: "directory"
				});
			} catch {}
		}
		return {
			path: "/mnt",
			parent: "/",
			entries
		};
	}
	const winPath = mntToWindowsPath(linuxPath);
	const readPath = winPath !== null ? winPath : joinUnc(distro, linuxPath);
	const entries = readdirSync(readPath, { withFileTypes: true }).slice(0, 1e3).map((dirent) => {
		const kind = dirent.isDirectory() ? "directory" : dirent.isFile() ? "file" : "other";
		return {
			name: dirent.name,
			kind
		};
	}).sort((a, b) => {
		if (a.kind === "directory" && b.kind !== "directory") return -1;
		if (a.kind !== "directory" && b.kind === "directory") return 1;
		return a.name.localeCompare(b.name);
	});
	return {
		path: linuxPath,
		parent: linuxPath === "/" ? null : linuxPath.split("/").slice(0, -1).join("/") || "/",
		entries
	};
}
/** Cached self-description for the dialog's help panel. */
let selfDescription;
/**
* Bounded because the host process is long-lived: a roster that fails every apply
* must not grow this record without end. `truncated` carries what the cap dropped,
* so the dialog can say so rather than quietly under-report.
*/
const MAX_VARIANT_FAILURES = 16;
const MAX_VARIANT_REASON_CHARS = 300;
/**
* The boot counter. Incremented once per effect run and once per dispose, so a
* reader can tell a stale outcome from this boot's without trusting `at` alone.
*/
let variantGeneration = 0;
/** The outcome the `variantStatus` method serves. Boot lines stay the log's copy; this is the route's. */
let variantOutcome = {
	state: "pending",
	produced: 0,
	sources: 0,
	failed: [],
	truncated: 0,
	generation: 0,
	at: 0
};
/**
* Record how this boot's generation ended, in the shape the route serves.
*
* The reason is truncated BY CODE POINT: `String.prototype.slice` cuts by code
* unit, so a reason ending in an astral character (an emoji lifted out of a
* filesystem error, say) would be cut through the middle of its surrogate pair
* and the route would answer invalid UTF-8. `src/host/wsl-search.ts` has the same
* trap already paid for.
*/
function writeVariantOutcome(next) {
	const kept = next.failed.slice(0, MAX_VARIANT_FAILURES);
	variantOutcome = {
		state: next.state,
		produced: next.produced,
		sources: next.sources,
		failed: kept.map((failure) => ({
			id: failure.id,
			source: failure.source,
			reason: Array.from(failure.reason).slice(0, MAX_VARIANT_REASON_CHARS).join("")
		})),
		truncated: next.failed.length - kept.length,
		generation: next.generation,
		at: Math.floor(Date.now() / 1e3)
	};
}
/**
* Stable marker for "which bytes am I actually running": grep it in the
* installed `lib/index.js`. A version string cannot answer that (a `file:` copy
* goes stale silently), so this literal is the install proof.
*/
const INSTALL_MARKER = "wsl-workspace:methods-v1";
/**
* The one method table. `dispatch` implements exactly these names and
* `scripts/check-discoverability.mjs` fails when the two disagree, so
* `describe` cannot advertise a method the switch does not serve.
*/
const METHOD_TABLE = [
	{
		name: "listDistros",
		mutates: false,
		params: {},
		returns: "string[] — installed distributions, default first"
	},
	{
		name: "listDir",
		mutates: false,
		params: {
			distro: "string",
			path: "linux path"
		},
		returns: "directory listing entries"
	},
	{
		name: "check",
		mutates: false,
		params: {
			distro: "string",
			path: "linux path"
		},
		returns: "{ exists: boolean, isDirectory: boolean }"
	},
	{
		name: "wslConnectionCheck",
		mutates: false,
		params: {
			distro: "string",
			username: "optional linux user"
		},
		returns: "fresh WSL command-channel status for the selected distribution and user"
	},
	{
		name: "registerWindows",
		mutates: true,
		params: {
			distro: "string",
			linuxPath: "/mnt/<drive>/…",
			username: "optional linux user"
		},
		returns: "null"
	},
	{
		name: "listWorkspaces",
		mutates: false,
		params: {},
		returns: "string[] — registered workspace paths"
	},
	{
		name: "removeWorkspace",
		mutates: true,
		params: {
			path: "WSL UNC or registered Windows drive path",
			disableAutoBind: "optional boolean for explicit UNC exit"
		},
		returns: "{ removed: string }"
	},
	{
		name: "listWorkspaceRecords",
		mutates: false,
		params: { includeDisabled: "optional boolean" },
		returns: "workspace records (path, distro, username) and requested UNC opt-outs (path, autoBind: false)"
	},
	{
		name: "setUser",
		mutates: true,
		params: {
			path: "WSL UNC workspace",
			username: "linux user, or \"\" to clear"
		},
		returns: "null"
	},
	{
		name: "variantStatus",
		mutates: false,
		params: {},
		returns: "preset-variant registration outcome for this process"
	},
	{
		name: "referenceSession",
		mutates: false,
		params: {
			sessionId: "source session id",
			wait: "optional boolean: await world readiness"
		},
		returns: "source execution world: bound, unknown, or ambiguous"
	},
	{
		name: "describe",
		mutates: false,
		params: {},
		returns: "this object"
	}
];
/**
* What another agent needs before it can drive this plugin. The long form is
* `docs/driving.md` / `docs/driving.zh.md`; this card exists so the facts travel
* with the HTTP surface even when nobody opens the docs.
*/
const DRIVING = {
	start: {
		command: "DSH_HOME=<temp dir outside the real profile> \"<exe>\" --expose-internals \"<exe dir>/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js\" web --no-open --host 127.0.0.1 --port <port>",
		mustUnset: ["ELECTRON_RUN_AS_NODE"],
		whyUnset: "With ELECTRON_RUN_AS_NODE=1 inherited, that exe runs as Node: a bare launch exits 0 with zero output and zero processes, which reads exactly like a held single-instance lock. `\"<exe>\" -v` printing a node version is the tell.",
		notes: ["DSH_HOME must point outside the real profile", "the CLI prints `dsh web: http://…/?token=…` on stdout"]
	},
	login: {
		where: "stdout line `dsh web: http://127.0.0.1:<port>/?token=<t>`",
		use: "GET that URL once; it answers 303 + set-cookie for a dsh-auth-* cookie and the page continues authenticated",
		reuse: "measured: the token is NOT consumed — for the life of that process every GET with it answers 303 and the same cookie (a wrong token gets 401 + the official sentence). Treat it as a process-lifetime secret: do not log it, and restart the instance to invalidate it"
	},
	composer: {
		element: "[contenteditable][data-lexical-editor]",
		event: "one beforeinput with inputType \"insertText\" and data",
		then: "click the send control: the one button[aria-label] that became enabled after the insert (its disabled flag flips). Do not match a translated label — the UI ships more than one language",
		doNot: [
			"document.execCommand(\"insertText\") — returns false on Lexical, the text stays empty",
			"dispatching input in addition to beforeinput — the text doubles",
			"assuming an enabled composer before a workspace is selected (contenteditable is \"false\")"
		],
		viewport: "innerWidth/innerHeight 0 and visibilityState \"hidden\" do not block this JS path; they only block trusted click/hover/screenshots"
	},
	provider: {
		file: "<DSH_HOME>/profiles/web/cordis.patch.yml",
		entries: ["- id: llm-pi-ai → config.providers.<name>.{api, baseURL, apiKeyEnv, models[], retryPolicy}", "- id: agent-default-model → config.{provider, model}"],
		keyOffDisk: "the key lives in the environment variable named by apiKeyEnv; the patch carries only that name",
		appliesTo: "sessions created after the patch — an already-created session keeps its recorded model",
		symptomOfDefault: "a fresh isolated home falls back to deepseek-official and every turn ends with MISSING_CREDENTIAL / 401"
	},
	docs: {
		zh: "docs/driving.zh.md",
		en: "docs/driving.md"
	}
};
/** The route this process actually serves; set from Config in `apply`. */
let servedRoute = DEFAULT_ROUTE;
/**
* Read this plugin's own `package.json` for the dialog's help panel (version and
* the declared compatibility matrix), and append the driving card: route,
* loopback fence, method table, install proof and the five operational answers.
* A plugin directory that cannot be read reports empty values rather than
* failing the dialog, and the package facts are cached for the process lifetime.
* @param route - the route this process actually serves (from Config).
* @returns the self-description served by the `describe` method.
*/
function describeSelf(route = servedRoute) {
	if (selfDescription === void 0) try {
		const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
		const parsed = JSON.parse(raw);
		selfDescription = {
			version: typeof parsed.version === "string" ? parsed.version : "unknown",
			releases: Object.entries(parsed.dsh?.compatibility?.dshReleases ?? {}).map(([id, status]) => ({
				id,
				status: String(status)
			}))
		};
	} catch {
		selfDescription = {
			version: "unknown",
			releases: []
		};
	}
	return {
		...selfDescription,
		route: {
			method: "POST",
			path: route,
			body: "{ \"method\": \"<name>\", \"params\": { … } }",
			response: "{ ok: true, value } | { ok: false, error }",
			auth: "none — loopback only (403 for a non-loopback socket address or Host header)",
			discover: "call this method (\"describe\") for the method table; there is no separate index route"
		},
		loopbackOnly: {
			enforced: true,
			hosts: [...LOOPBACK_HOSTNAMES],
			detail: "a non-loopback remoteAddress or Host header is rejected with 403 loopback-only (DNS-rebinding fence)"
		},
		installProof: {
			marker: INSTALL_MARKER,
			grep: `grep -c "${INSTALL_MARKER}" <installed>/lib/index.js`,
			note: "count > 0 proves the loaded copy carries this method table; a version string alone cannot (file: copies go stale silently)"
		},
		methods: METHOD_TABLE,
		driving: DRIVING
	};
}
/** Route one method dispatch. */
async function dispatch(method, params) {
	switch (method) {
		case "referenceSession": {
			const id = params.sessionId;
			if (typeof id !== "string" || id.length === 0 || id.length > 512) throw new Error("sessionId is required (at most 512 characters)");
			if (params.wait !== void 0 && typeof params.wait !== "boolean") throw new Error("wait must be boolean");
			return params.wait === true ? waitForReferenceBinding(id, AbortSignal.timeout(8e3)) : referenceBinding(id);
		}
		case "listDistros": {
			const distros = await listDistros();
			const fallback = await defaultDistro();
			if (fallback !== void 0 && distros.includes(fallback)) return [fallback, ...distros.filter((name) => name !== fallback)];
			return distros;
		}
		case "listDir": return listWslDir(requireDistro(params.distro), requireLinuxPath(params.path, "path"));
		case "wslConnectionCheck": {
			const distro = requireDistro(params.distro);
			if (params.username !== void 0 && typeof params.username !== "string") throw new Error("username must be a string");
			return checkWslConnection(distro, params.username ?? "");
		}
		case "check": {
			const distro = requireDistro(params.distro);
			const path = requireLinuxPath(params.path, "path");
			const winPath = mntToWindowsPath(path);
			const readPath = winPath !== null ? winPath : joinUnc(distro, path);
			try {
				return {
					exists: true,
					isDirectory: statSync(readPath).isDirectory()
				};
			} catch (error) {
				if (error?.code === "ENOENT") return {
					exists: false,
					isDirectory: false
				};
				throw error;
			}
		}
		case "registerWindows": {
			const distro = requireDistro(params.distro);
			const linuxPath = requireLinuxPath(params.linuxPath, "path");
			const winPath = mntToWindowsPath(linuxPath);
			if (winPath === null) throw new Error("registerWindows requires a /mnt/<drive> Linux path");
			const username = typeof params.username === "string" ? params.username : void 0;
			registerWindowsWorkspace(winPath, distro, username);
			return null;
		}
		case "listWorkspaces": return listWorkspaceKeys();
		case "removeWorkspace": {
			const path = requireWorkspacePath(params.path);
			const removed = unregisterWorkspace(path, params.disableAutoBind === true);
			if (removed === null) throw new Error("path must be a registered WSL or Windows-drive workspace path");
			return { removed };
		}
		case "listWorkspaceRecords": return listWorkspaceRecords(params.includeDisabled === true);
		case "describe": return describeSelf(servedRoute);
		case "setUser": {
			const path = requireWslUnc(params.path);
			const username = params.username;
			if (username === void 0 || username === "") setWorkspaceUsername(path, void 0);
			else {
				if (typeof username !== "string" || !isValidWslUsername(username)) throw new Error("username must match the Linux username pattern [A-Za-z_][A-Za-z0-9_.-]*");
				setWorkspaceUsername(path, username);
			}
			return null;
		}
		case "variantStatus": return variantOutcome;
		default: throw new Error(`unknown method "${method}"`);
	}
}
/**
* Read one preset's declared composition across both roster generations.
* @param agentPresets - the roster face.
* @param preset - the roster entry to read.
* @returns the composition text, plus the display name when the face publishes it.
*/
async function readPresetComposition(agentPresets, preset) {
	if (typeof agentPresets.readDocument === "function") {
		const document = await agentPresets.readDocument(preset.id);
		return document.name === void 0 ? { content: document.content } : {
			content: document.content,
			name: document.name
		};
	}
	if (typeof agentPresets.read === "function") return { content: await agentPresets.read(preset.id) };
	throw new Error(`agentPresets: this DSH release exposes neither readDocument() nor read() (preset "${preset.id}")`);
}
/**
* Name the copy of a bare specifier this file is standing on.
*
* Issue #47 was invisible for as long as it existed because the failure it produced
* named nothing: `state.schema.lookupSequenceTag is not a function` says neither
* which package, nor which version, nor from where. Every dialect failure below
* therefore carries this line, and it is measured rather than asserted — a hoisted
* wrong major, a nested copy that was never installed, and a bundler that inlined a
* different release all answer differently here.
* @param specifier - the bare specifier the loader was asked for.
* @returns `name version at path`, or why it could not be said.
*/
function describeResolvedCopy(specifier) {
	const resolve = import.meta.resolve;
	if (typeof resolve !== "function") return `${specifier} (this runtime exposes no resolver)`;
	try {
		let dir = dirname(fileURLToPath(resolve.call(import.meta, specifier)));
		for (let depth = 0; depth < 8; depth += 1) {
			const manifestPath = join(dir, "package.json");
			if (existsSync(manifestPath)) {
				const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
				if (manifest.name === specifier) return `${specifier} ${manifest.version ?? "version-unknown"} at ${dir}`;
			}
			const parent = dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
		return `${specifier} resolved to ${dir}, above which no manifest names it`;
	} catch (error) {
		return `${specifier} did not resolve (${messageOf(error)})`;
	}
}
/**
* Build the entry-list dialect from the engine namespace that will parse with it.
*
* `@deepseek-ai/cordis-plugin-include` exports an `entryListSchema` precisely so
* config tooling can round-trip this dialect, and this plugin used to borrow it at
* call time. That borrow cost the plugin its core feature on any host that packages
* itself as an archive: a bare `import()` walks the filesystem upward, and an
* archive-backed host's tree is not on it (issue #47). Only the load half of that
* schema is ever used here — `predicate` and `represent` serve a dump path this
* plugin does not take — so the dialect is ~six lines, and building it from the same
* namespace that supplies `load()` is what makes it impossible for the schema and
* the engine to come from different majors.
* @param ns - the js-yaml namespace the same call parses with.
* @returns the schema, or undefined when this copy cannot express the dialect.
*/
function entryListSchemaFrom(ns) {
	const Type = ns.Type ?? ns.default?.Type;
	const JsonSchema = ns.JSON_SCHEMA ?? ns.default?.JSON_SCHEMA;
	if (typeof Type !== "function" || JsonSchema?.extend === void 0) return void 0;
	const jsExpr = new Type("tag:yaml.org,2002:js", {
		kind: "scalar",
		resolve: (data) => typeof data === "string",
		construct: (data) => ({ __jsExpr: data })
	});
	return JsonSchema.extend(jsExpr);
}
/**
* Parse one transformed composition back into declaration rows.
*
* The composition is the entry-list YAML dialect, whose `!!js` scalars are
* expression nodes the Loader evaluates when the row activates; parsing the text
* back is what lets the (text-level) WSL transform keep working now that a variant
* is a declaration row instead of a directory of YAML.
*
* The engine is still resolved at call time rather than at module load: a release
* that ever loses it must fail the variants and not refuse to load the whole plugin.
* What it no longer borrows is the dialect, so the only thing to be reachable is one
* package this plugin now declares for itself.
* @param content - the variant composition text.
* @param dropSubagentDelegation - whether the host duplicates delegation mounts.
* @returns the declaration's plugin rows.
*/
async function parseVariantComposition(content, dropSubagentDelegation) {
	const specifier = "js-yaml";
	const ns = await import(specifier);
	const load = ns.load ?? ns.default?.load;
	if (typeof load !== "function") throw new Error(`${specifier}: no load() export (${describeResolvedCopy(specifier)})`);
	const schema = entryListSchemaFrom(ns);
	if (schema === void 0) throw new Error(`${specifier}: this copy cannot express the entry-list dialect, which needs the 4.x Type / JSON_SCHEMA.extend API (${describeResolvedCopy(specifier)})`);
	const probe = load("- id: probe\n  disabled: !!js true\n", { schema });
	if ((Array.isArray(probe) ? probe[0] : void 0)?.disabled?.__jsExpr !== "true") throw new Error(`${specifier}: the entry-list dialect did not round-trip (${describeResolvedCopy(specifier)})`);
	const rows = load(content, { schema });
	if (!Array.isArray(rows)) throw new Error("the transformed composition did not parse as an entry list");
	return toImportableSpecifiers(dropSubagentDelegation ? withoutSubagentDelegation(rows) : rows);
}
/**
* Rewrite every absolute local module specifier as a `file:` URL.
*
* The generated world names THIS package's built providers (`shell.js`,
* `fs.js`, …) by absolute path. That is what the directory mechanism needed:
* those rows sat in an Include-backed tree, and the boot-time Include
* translates an absolute path into a `file:` URL before importing it. A preset
* mounted from a *declaration* is loaded by the registry's own entry tree,
* which has no such translation — handing it `C:/…/lib/shell.js` leaves those
* rows without a fiber, the audit reports them "never started", and the whole
* variant is refused. Rewriting the specifier is therefore part of adapting to
* the declaration mechanism, not a change to what the variant mounts.
*
* Only `name` is touched: config values (the relay path handed to the PTY
* backend, the interpreter path in `shellPath`) must stay native filesystem
* paths. Group rows carry their children in a `config` array, so those are
* walked too.
* @param rows - the parsed declaration rows.
* @returns the same rows with their module specifiers made importable.
*/
function toImportableSpecifiers(rows) {
	const rewrite = (row) => {
		if (row === null || typeof row !== "object") return row;
		const entry = row;
		if (typeof entry.name === "string" && isAbsolute(entry.name)) entry.name = pathToFileURL(entry.name).href;
		if (Array.isArray(entry.config)) entry.config = entry.config.map(rewrite);
		return row;
	};
	return rows.map(rewrite);
}
/**
* The directory the readiness probe should start the relay in.
*
* The backend spawns the persistent shell with the session's workspace path, which
* for a WSL workspace is a UNC path — so a probe that always starts in a Windows
* directory can certify a shell shape no session will ever use. The registered
* workspaces are the closest thing to that path available at profile boot; with none
* stored yet, the Windows fallback is used and the probe says it did not verify the
* UNC case rather than implying it did.
* @returns a canonical UNC workspace path when one is registered, else a Windows directory.
*/
function readinessCwd() {
	for (const key of listWorkspaceKeys()) {
		const canonical = canonicalWslUnc(key);
		if (canonical !== null) return canonical;
	}
	return process.env.SystemRoot ?? process.cwd();
}
/**
* Whether a host's terminal stack can allocate a PTY process *on this platform*.
*
* The world's `bash` is the host's persistent-shell stack, and on Windows that
* stack needs a platform process inspector. `@deepseek-ai/dsh-subprocess-local`
* only grew one in `0.1.0-rc.8`: in `0.1.0-rc.7` `spawnTerminal` throws
* `subprocess-local: terminal inspection is unsupported on platform win32`
* before the process is started, so *every* persistent shell fails there — a
* real session shows the model getting that error for each `bash` call while
* grep/glob (which never touch the PTY) keep working. The host itself ships the
* same gap: that release's Minimal preset mounts `persistent-bash` with no
* `disabled:` guard for Windows.
*
* The probe asks the substrate the question directly instead of pattern-matching
* a version: `spawnTerminal` builds its inspector before `node-pty` starts the
* program, so handing it a program that cannot exist reaches that check and
* nothing else — no process is created either way, and the failure message says
* which half failed. A release that can build the inspector reports an ordinary
* spawn failure instead, which is the "supported" answer.
* @param ctx - plugin context; the `subprocess` service is looked up with `get`
*   and waited for briefly, because the world is generated during profile boot.
* @returns whether the persistent shell may be mounted, and the service face the
*   readiness stage probes with (undefined when there was nothing to probe).
*/
async function supportsPersistentShell(ctx) {
	if (process.platform !== "win32") return {
		ok: true,
		subprocess: void 0
	};
	const subprocess = await waitForSubprocess(ctx);
	if (subprocess?.spawnTerminal === void 0) return {
		ok: true,
		subprocess
	};
	try {
		await (await subprocess.spawnTerminal({
			argv: ["dsh-wsl-workspace-pty-probe-does-not-exist"],
			cwd: process.cwd(),
			rows: 24,
			cols: 80,
			graceMs: 1e3
		}))?.terminate?.();
		return {
			ok: true,
			subprocess
		};
	} catch (error) {
		return {
			ok: !isTerminalInspectionUnsupported(error),
			subprocess
		};
	}
}
/**
* Whether one spawn failure is the missing-platform-inspector error.
* @param error - the rejection from `spawnTerminal`.
* @returns true when the host cannot inspect terminal processes here.
*/
function isTerminalInspectionUnsupported(error) {
	return /terminal inspection is unsupported on platform/i.test(messageOf(error));
}
/**
* Look up the `subprocess` service, giving profile boot a moment to publish it.
*
* Bounded: the world is generated in a fire-and-forget effect, so this wait never
* blocks profile boot, and the service is normally already published by the base
* bundles the web app mounts before this plugin's own injection resolves. An
* absent service is answered as "supported" by the caller, which is the
* behaviour this plugin shipped before the probe existed.
* @param ctx - plugin context.
* @returns the service, or undefined when this deployment has none yet.
*/
async function waitForSubprocess(ctx) {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		const service = ctx.get("subprocess");
		if (service !== void 0) return service;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}
/**
* Materialize one WSL variant per healthy source preset.
*
* The outcome is recorded even when the roster itself cannot be read: a boot that
* produced nothing must be able to say why, and `n/m` is unknowable then, so the
* counts stay 0 rather than being invented.
* @param agentPresets - the roster face.
* @param dshHome - the DSH home the variants live under.
* @param paths - this installation's built provider files.
* @param persistentShell - whether the world may mount the host PTY stack.
* @param track - hand a registration's disposer to the effect that owns it.
* @param generation - this boot's counter, stamped on the outcome so a reader can
*                     tell it from the previous boot's.
*/
async function materializeVariants(agentPresets, dshHome, paths, persistentShell, track, generation) {
	const current = () => generation === variantGeneration;
	const presets = await agentPresets.list().catch((error) => {
		if (!current()) throw error;
		writeVariantOutcome({
			state: "failed",
			produced: 0,
			sources: 0,
			failed: [],
			generation
		});
		variantOutcome = {
			...variantOutcome,
			error: messageOf(error)
		};
		throw error;
	});
	if (!current()) return;
	const userRoot = join(dshHome, ".agent-presets");
	const generated = /* @__PURE__ */ new Set();
	const sources = presets.filter((preset) => preset.broken === void 0 && !isWslVariantId(preset.id));
	let produced = 0;
	const retained = /* @__PURE__ */ new Map();
	const familyVersion = hostFamilyVersion({
		resolve: defaultResolver(),
		electron: isElectronHost()
	});
	const dropSubagentDelegation = hostLacksSubagentGate(familyVersion);
	if (dropSubagentDelegation) console.log(`dsh-wsl-workspace: host ${familyVersion ?? "unidentified host"}; WSL variants drop their copied delegation row (upstream gate absent, see #60)`);
	else console.log(`dsh-wsl-workspace: host ${familyVersion}; WSL variants keep their copied delegation row (upstream gate present, see #144)`);
	const publisher = createVariantPublisher(agentPresets, userRoot, track, generated, dropSubagentDelegation, current);
	for (const preset of sources) try {
		const composition = await readPresetComposition(agentPresets, preset);
		if (!current()) return;
		const variant = prepareVariant(preset, composition, paths, persistentShell, publisher.dropDelegationInText);
		await publisher.publish(variant);
		if (!current()) return;
		produced += 1;
	} catch (error) {
		if (!current()) return;
		const variantId = variantIdFor(preset.id);
		retained.set(variantId, {
			id: variantId,
			source: preset.id,
			reason: messageOf(error)
		});
		console.error(`dsh-wsl-workspace: WSL variant ${variantId} was not published — ${messageOf(error)}`);
	}
	writeVariantOutcome({
		state: retained.size === 0 ? "ok" : produced > 0 ? "partial" : "failed",
		produced,
		sources: sources.length,
		failed: [...retained.values()],
		generation
	});
	console.log(retained.size === 0 ? `dsh-wsl-workspace: WSL preset variants: ${produced}/${sources.length} registered` : `dsh-wsl-workspace: WSL preset variants: ${produced}/${sources.length} registered, ${retained.size} not`);
	const keep = /* @__PURE__ */ new Set([...generated, ...retained.keys()]);
	for (const preset of presets) if (preset.broken !== void 0) keep.add(isWslVariantId(preset.id) ? preset.id : variantIdFor(preset.id));
	sweepVariants(userRoot, keep);
}
/**
* Select the host publication channel once per boot.
*
* Declarations own registry lifetimes. Only the final sweep touches a retired user root. The
* legacy channel owns the staging/rename protocol and never knows about a registry disposer. Keeping
* those effects behind one publisher prevents the transformation path from accidentally performing
* both kinds of publication when a host exposes both faces during a compatibility transition.
*/
function createVariantPublisher(agentPresets, userRoot, track, generated, dropSubagentDelegation, current) {
	if (typeof agentPresets.register === "function") {
		const register = agentPresets.register.bind(agentPresets);
		return {
			dropDelegationInText: false,
			async publish(variant) {
				const plugins = await parseVariantComposition(variant.content, dropSubagentDelegation);
				if (!current()) return;
				track(await register({
					id: variant.id,
					name: variant.name,
					description: variantDescription(),
					...variant.source.order === void 0 ? {} : { order: variant.source.order },
					plugins
				}));
			}
		};
	}
	return {
		dropDelegationInText: dropSubagentDelegation,
		async publish(variant) {
			const sourcePath = variant.source.path;
			if (sourcePath === void 0) throw new Error(`agentPresets: roster entry "${variant.source.id}" carries no path on this release`);
			const labels = MODE_DISPLAY_LABELS[variant.source.id];
			let name = variantName(variant.source.id, variant.source.id);
			let orderLine = "";
			try {
				const meta = readFileSync(join(dirname(sourcePath), "preset.yml"), "utf8");
				if (labels === void 0) {
					const match = /^name:\s*(.+)$/m.exec(meta);
					if (match?.[1] !== void 0 && match[1].trim() !== "") name = variantName(variant.source.id, unquoteScalar(match[1].trim()));
				}
				const orderMatch = /^order:\s*(\d+)\s*$/m.exec(meta);
				if (orderMatch?.[1] !== void 0) orderLine = `order: ${orderMatch[1]}\n`;
			} catch {}
			const metadata = `name: ${yamlScalar(name)}\n` + orderLine + `description: ${yamlScalar(variantDescription())}\n`;
			publishVariant(userRoot, variant.id, dirname(sourcePath), variant.content, metadata);
			generated.add(variant.id);
		}
	};
}
/** Transform one source without registering services or touching the legacy directory. */
function prepareVariant(preset, composition, paths, persistentShell, dropDelegationInText) {
	const transformed = transformPresetForWsl(composition.content, paths.shell, paths.fs, persistentShell ? {
		relayPath: paths.relay,
		nodePath: paths.node,
		sandboxPath: paths.sandbox,
		bashPath: paths.bashTool,
		terminalTool: paths.terminalTool,
		terminalService: paths.terminalService,
		terminalBackend: paths.terminalBackend,
		mode: paths.shellMode
	} : void 0, paths.search, paths.jobs, paths.image, {
		dropSubagentDelegation: dropDelegationInText,
		subprocessPath: process.env.DSH_WSL_SUBPROCESS === "1" ? paths.subprocess : void 0
	});
	return {
		id: variantIdFor(preset.id),
		source: preset,
		content: transformed,
		name: variantName(preset.id, composition.name ?? preset.name ?? preset.id)
	};
}
/** The preset effect alone owns host probing, publication and registration cleanup. */
function registerPresetVariants(ctx) {
	const dshHome = process.env.DSH_HOME ?? join(homedir(), ".dsh");
	const packageRoot = fileURLToPath(new URL("..", import.meta.url));
	const shellPath = join(packageRoot, "lib", "shell.js").replace(/\\/g, "/");
	const fsPath = join(packageRoot, "lib", "fs.js").replace(/\\/g, "/");
	const relayPath = join(packageRoot, "lib", "wsl-relay.js").replace(/\\/g, "/");
	const bashToolPath = join(packageRoot, "lib", "wsl-bash-tool.js").replace(/\\/g, "/");
	const terminalToolPath = join(packageRoot, "lib", "wsl-terminal-tool.js").replace(/\\/g, "/");
	const terminalServicePath = join(packageRoot, "lib", "wsl-terminal-service.js").replace(/\\/g, "/");
	const terminalBackendPath = join(packageRoot, "lib", "wsl-terminal-backend.js").replace(/\\/g, "/");
	const sandboxPath = join(packageRoot, "lib", "wsl-sandbox.js").replace(/\\/g, "/");
	const searchPath = join(packageRoot, "lib", "wsl-search.js").replace(/\\/g, "/");
	const jobsPath = join(packageRoot, "lib", "wsl-jobs.js").replace(/\\/g, "/");
	const imagePath = join(packageRoot, "lib", "wsl-image-tool.js").replace(/\\/g, "/");
	const subprocessPath = join(packageRoot, "lib", "wsl-subprocess.js").replace(/\\/g, "/");
	const agentPresets = ctx.get("agentPresets");
	if (agentPresets !== void 0) ctx.effect(() => {
		let stopped = false;
		const disposers = [];
		const myGeneration = ++variantGeneration;
		const current = () => !stopped && myGeneration === variantGeneration;
		const track = (dispose) => {
			if (typeof dispose !== "function") return;
			const retire = dispose;
			if (!current()) {
				Promise.resolve(retire()).catch(() => {});
				return;
			}
			disposers.push(retire);
		};
		(async () => {
			const probe = await supportsPersistentShell(ctx);
			if (!current()) return;
			const relay = probe.ok ? await resolveRelayNode() : void 0;
			if (!current()) return;
			let persistentShell = persistentShellAllowed(probe.ok, relay);
			const shellMode = process.env.DSH_WSL_PTY_SHELL === "1" ? "pty" : "session";
			if (relay !== void 0 && isElectronHost()) {
				const detail = relay.rejected.length === 0 ? "" : ` (rejected: ${relay.rejected.join("; ")})`;
				if (relay.fallback) console.warn(`dsh-wsl-workspace: persistent shell: not mounted, ${relay.source}${detail}`);
				else console.log(`dsh-wsl-workspace: persistent shell: relay interpreter is ${relay.path} — ${relay.source}${detail}`);
			}
			if (persistentShell && process.platform === "win32" && shellMode === "session") {
				const spec = buildSessionSpec(PROBE_CONFIG, readinessCwd());
				if (spec === void 0) {
					persistentShell = false;
					console.warn("dsh-wsl-workspace: persistent shell: not mounted, no WSL distribution resolved for the session probe");
				} else if (probe.subprocess === void 0) console.warn("dsh-wsl-workspace: persistent shell: session probe skipped, no subprocess service to probe with; mounted unverified");
				else {
					const readiness = await probeWslBashSession({ subprocess: probe.subprocess }, spec);
					if (!readiness.ready) {
						persistentShell = false;
						console.warn(`dsh-wsl-workspace: persistent shell: not mounted, session probe failed — ${readiness.detail}`);
					} else console.log(`dsh-wsl-workspace: persistent shell: session probe passed — ${readiness.detail}`);
				}
			} else if (persistentShell && process.platform === "win32") {
				const readiness = await probePersistentShellReadiness(probe.subprocess, {
					relayPath,
					nodePath: relay?.path ?? process.execPath
				}, readinessCwd());
				if (!readiness.ready) {
					persistentShell = false;
					console.warn(`dsh-wsl-workspace: persistent shell: not mounted, readiness probe failed — ${readiness.detail}`);
				} else if (readiness.unverifiable === true) console.warn(`dsh-wsl-workspace: persistent shell: mounted unverified — ${readiness.detail}`);
				else console.log(`dsh-wsl-workspace: persistent shell: readiness probe passed — ${readiness.detail}`);
			}
			if (!current()) return;
			await materializeVariants(agentPresets, dshHome, {
				shell: shellPath,
				fs: fsPath,
				relay: relayPath,
				node: (relay?.path ?? process.execPath).replace(/\\/g, "/"),
				sandbox: sandboxPath,
				search: searchPath,
				jobs: jobsPath,
				bashTool: bashToolPath,
				terminalTool: terminalToolPath,
				terminalService: terminalServicePath,
				terminalBackend: terminalBackendPath,
				image: imagePath,
				subprocess: subprocessPath,
				shellMode
			}, persistentShell, track, myGeneration);
		})().catch((error) => {
			if (!current()) return;
			if (variantOutcome.generation !== myGeneration) {
				writeVariantOutcome({
					state: "failed",
					produced: variantOutcome.produced,
					sources: variantOutcome.sources,
					failed: variantOutcome.failed,
					generation: myGeneration
				});
				variantOutcome = {
					...variantOutcome,
					error: messageOf(error)
				};
			}
			console.error(`dsh-wsl-workspace: WSL preset-variant generation failed: ${messageOf(error)}`);
		});
		return () => {
			stopped = true;
			if (myGeneration === variantGeneration) {
				variantGeneration += 1;
				variantOutcome = {
					state: "pending",
					produced: 0,
					sources: 0,
					failed: [],
					truncated: 0,
					generation: variantGeneration,
					at: Math.floor(Date.now() / 1e3)
				};
			}
			for (const retire of disposers.splice(0, disposers.length)) Promise.resolve(retire()).catch(() => {});
		};
	}, "dsh-wsl-workspace: WSL preset variants");
}
/** Function-plugin plugin contract. */
const name = "dsh-wsl-workspace";
/** Required services. */
const inject = ["webServer"];
/** Validated plugin config (schemastery applied the defaults). */
const Config = z.object({ route: z.string().default(DEFAULT_ROUTE) });
/**
* Apply the host half: materialize a `wsl-<mode>` variant for every healthy
* roster preset, register the data route, and
* contribute the per-session `DSH_WSL_DISTRO` managed-env fact so the WSL
* shell executor can resolve a plain Linux `workdir` to the calling
* session's distribution.
* @param ctx - the host plugin context.
* @param config - the validated configuration.
*/
function apply(ctx, config) {
	const resolved = config;
	servedRoute = resolved.route;
	applyRunCodeGuard(ctx);
	applyWorktreeGuard(ctx);
	registerPresetVariants(ctx);
	const skills = ctx.get("skills");
	if (skills !== void 0 && typeof skills.registerProvider === "function") ctx.effect(() => skills.registerProvider((control) => new WslSkillsProvider({
		...control,
		warn: (message) => console.warn(message)
	})), "dsh-wsl-workspace: WSL workspace skills provider");
	const shellEnv = ctx.get("shellEnv");
	if (shellEnv !== void 0) ctx.effect(() => shellEnv.register({
		name: "wsl-workspace-distro",
		variables: {
			DSH_WSL_DISTRO: { description: "The distribution named by the session UNC path or registered drive workspace." },
			DSH_WSL_USER: { description: "The Linux user of the calling session workspace, when the workspace has one configured." }
		},
		resolve(execution) {
			const cwd = execution.agent?.session.header.cwd;
			const { distro, username } = workspaceTarget(cwd);
			if (!distro) return {};
			return username ? {
				DSH_WSL_DISTRO: distro,
				DSH_WSL_USER: username
			} : { DSH_WSL_DISTRO: distro };
		}
	}), "dsh-wsl-workspace: per-session distro env fact");
	const webServer = ctx.get("webServer");
	if (webServer === void 0) {
		console.warn("dsh-wsl-workspace: this host exposes no webServer service; the dialog data route is not registered");
		return;
	}
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: resolved.route,
		auth: "anonymous",
		handler: async (req, res) => {
			if (!isLoopback(req.socket.remoteAddress) || !isLoopbackHost(req.headers.host)) {
				json(res, 403, {
					ok: false,
					error: "loopback-only"
				});
				return;
			}
			if (req.method !== "POST") {
				json(res, 405, {
					ok: false,
					error: "method not allowed"
				});
				return;
			}
			let body;
			try {
				body = await readBody(req);
			} catch (error) {
				json(res, 400, {
					ok: false,
					error: messageOf(error)
				});
				return;
			}
			const method = typeof body.method === "string" ? body.method : "";
			if (method === "wslConnectionCheck" && req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
				json(res, 403, {
					ok: false,
					error: "application/json required"
				});
				return;
			}
			const params = body.params === void 0 ? {} : body.params;
			if (params === null || typeof params !== "object" || Array.isArray(params)) {
				json(res, 400, {
					ok: false,
					error: "params must be an object"
				});
				return;
			}
			try {
				json(res, 200, {
					ok: true,
					value: await dispatch(method, params)
				});
			} catch (error) {
				json(res, 200, {
					ok: false,
					error: messageOf(error)
				});
			}
		}
	}), "dsh-wsl-workspace: dialog data route");
}
//#endregion
export { Config, DEFAULT_ROUTE, apply, inject, isTerminalInspectionUnsupported, name };

//# sourceMappingURL=index.js.map