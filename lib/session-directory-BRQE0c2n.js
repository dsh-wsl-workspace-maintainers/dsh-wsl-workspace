import { C as sameDistro, S as parseWslUnc, d as worktreeUsername, u as workspaceTarget } from "./wsl-credentials-CL1m_TVq.js";
import { posix, win32 } from "node:path";
//#region src/shared/session-directory.ts
/** The header remains the original checkout even after a native worktree move. */
function sessionDirectory(ctx, session) {
	if (!session) return;
	const original = session.header?.cwd;
	const service = ctx.get("workingDirectory");
	if (service === void 0) return original;
	const current = service.get(session);
	if (typeof current !== "string" || !current) throw new Error("Missing session working directory");
	if (current !== original && original) checkWorld(original, current, true);
	return current;
}
/** A moved checkout cannot silently switch WSL users or distributions. */
function checkWorld(original, current, fromHeader = false) {
	const from = parseWslUnc(original);
	const to = parseWslUnc(current);
	if (from || to) {
		if (!from || !to || !sameDistro(from.distro, to.distro) || (fromHeader ? workspaceTarget(original).username : worktreeUsername(original)) !== worktreeUsername(current)) throw new Error("Session working directory changed WSL distribution or user");
	}
}
/** A job's relative directory is relative to the checkout, never the Desktop process. */
function jobDirectory(base, requested) {
	if (!requested) return base;
	if (!base || requested.startsWith("/") && !requested.startsWith("//")) return requested;
	const path = base.startsWith("/") ? posix.resolve(base, requested) : win32.resolve(base, requested);
	if (parseWslUnc(base) || parseWslUnc(path)) checkWorld(base, path);
	return path;
}
//#endregion
export { sessionDirectory as n, jobDirectory as t };

//# sourceMappingURL=session-directory-BRQE0c2n.js.map