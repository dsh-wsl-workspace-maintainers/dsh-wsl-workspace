import { C as sameDistro } from "./wsl-credentials-DpeVWtmr.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { symbols } from "@deepseek-ai/cordis";
//#region src/shared/reference-trace.ts
/** Minimal path-resolution diagnostics. Never accept a context, options, body,
* environment, error object or document contents here. */
function traceReference(fields) {
	const browserDebug = globalThis.__DSH_WSL_REFERENCE_DEBUG__ === true;
	const hostDebug = typeof process !== "undefined" && process.env.DSH_WSL_REFERENCE_DEBUG === "1";
	if (browserDebug || hostDebug) console.debug("[wsl-reference]", fields);
}
//#endregion
//#region src/shared/reference-world.ts
/** Observed WSL execution coordinates, never a second distribution selector.
* Shared by all built Host entries through one code-split module. No ambient
* default lookup, caller-supplied cwd, filesystem access, or Client writes here.
*/
const execution = new AsyncLocalStorage();
const bindings = /* @__PURE__ */ new Map();
const MAX_SESSIONS = 4096;
const waiting = /* @__PURE__ */ new Map();
/** Carry identity from the actual tool dispatch, not the visible session. */
function inReferenceExecution(sessionId, next) {
	return execution.run(sessionId, next);
}
/** Record the already-selected coordinate without influencing tool execution.
* A session can produce links from several agents/tools. Conflicting evidence
* is intentionally sticky: an unqualified old link cannot identify its distro.
*/
function observeReferenceDistro(distro, sessionId = execution.getStore(), stage = "world-observed") {
	if (!sessionId || !distro || distro === "." || distro === ".." || /[\\/\x00-\x1f]/.test(distro)) return;
	const previous = bindings.get(sessionId);
	if (previous === void 0 && bindings.size >= MAX_SESSIONS) return;
	if (!previous) bindings.set(sessionId, {
		status: "bound",
		distro
	});
	else if (previous.status === "bound" && !sameDistro(previous.distro, distro)) bindings.set(sessionId, { status: "ambiguous" });
	const next = bindings.get(sessionId);
	if (previous === void 0 || previous.status !== next.status) traceReference({
		sourceSessionId: sessionId,
		stage: next.status === "ambiguous" ? "world-ambiguous" : stage,
		distro
	});
	for (const notify of [...waiting.get(sessionId) ?? []]) notify();
}
/** Read-only, source-session lookup. Missing history stays unknown, not default. */
function referenceBinding(sessionId) {
	return { ...bindings.get(sessionId) ?? { status: "unknown" } };
}
/** A first click can race composition. Resume on that session's publication;
* abort always releases the listener. No tool call or polling is required. */
function waitForReferenceBinding(sessionId, signal) {
	const ready = referenceBinding(sessionId);
	if (ready.status !== "unknown" || signal.aborted) return Promise.resolve(ready);
	return new Promise((resolve) => {
		const listeners = waiting.get(sessionId) ?? /* @__PURE__ */ new Set();
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			listeners.delete(check);
			if (listeners.size === 0 && waiting.get(sessionId) === listeners) waiting.delete(sessionId);
			signal.removeEventListener("abort", finish);
			resolve(referenceBinding(sessionId));
		};
		const check = () => {
			if (referenceBinding(sessionId).status !== "unknown") finish();
		};
		listeners.add(check);
		waiting.set(sessionId, listeners);
		signal.addEventListener("abort", finish, { once: true });
		check();
		if (signal.aborted) finish();
	});
}
/** Standing preset compositions can all hear agent/created on some hosts.
* Verify the selected provider by service identity, not by event delivery or
* preset naming, before publishing a new session's initial coordinate. */
function ownsReferenceWorld(ctx, agent, provider = ctx.get("fs")) {
	try {
		const registry = ctx.get("agentPresets");
		if (provider === void 0 || typeof registry?.serviceFor !== "function") return false;
		const raw = (value) => {
			if (value === null || typeof value !== "object") return value;
			return value[symbols.original] ?? (Object.hasOwn(value, symbols.shadow) ? Object.getPrototypeOf(value) : value);
		};
		return raw(registry.serviceFor(agent, "fs")) === raw(provider);
	} catch {
		return false;
	}
}
//#endregion
export { waitForReferenceBinding as a, referenceBinding as i, observeReferenceDistro as n, ownsReferenceWorld as r, inReferenceExecution as t };

//# sourceMappingURL=reference-world-BwFK-JFQ.js.map