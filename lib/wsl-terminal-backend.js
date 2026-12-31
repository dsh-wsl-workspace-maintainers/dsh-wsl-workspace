import { C as sameDistro, S as parseWslUnc, u as workspaceTarget } from "./wsl-credentials-CL1m_TVq.js";
import { i as defaultDistroSync } from "./wsl-BrR8bNDb.js";
import { s as setShellTarget } from "./wsl-env-C_ntRC5N.js";
import { Config, apply as apply$1, inject } from "@deepseek-ai/dsh-terminal-bash";
//#region src/host/wsl-terminal-backend.ts
const name = "wsl-terminal-backend";
function apply(ctx, config) {
	const host = ctx.subprocess;
	const scope = ctx.isolate("subprocess");
	scope.provide("subprocess", { async spawnTerminal(spec) {
		const id = spec.env?.DSH_SESSION_ID;
		const agents = ctx.get("agents");
		const owner = id && agents?.get(id);
		if (!owner) throw new Error("wsl_terminal: missing live terminal owner");
		const requested = parseWslUnc(spec.cwd);
		const workspace = workspaceTarget(owner.session.header.cwd);
		const distro = workspace.distro ?? requested?.distro ?? defaultDistroSync();
		if (!distro) throw new Error("wsl_terminal: missing owner distribution");
		if (requested && !sameDistro(requested.distro, distro)) throw new Error("wsl_terminal: requested directory belongs to another distribution");
		const env = {
			...spec.env,
			DSH_WSL_PTY_BOUND: "1"
		};
		setShellTarget(env, distro, workspace.username);
		return host.spawnTerminal({
			...spec,
			env
		});
	} });
	apply$1(scope, config);
}
//#endregion
export { Config, apply, inject, name };

//# sourceMappingURL=wsl-terminal-backend.js.map