import { Context } from "@deepseek-ai/cordis";
//#region src/host/wsl-forge-panel.ts
const name = "wsl-forge-panel";
const inject = ["worktrees"];
/**
* Keep the native Forge entry active. The host uses the entry's package
* name to discover both the web UI and its remote controller.
*/
function apply(ctx) {
	const service = ctx.get("worktrees");
	if (!service?.wslWorktrees) throw new Error("The WSL Forge panel requires the routed worktree service");
	for (const key of [
		"fs",
		"sandbox",
		"subprocess"
	]) if (ctx[Context.isolate][key] === ctx[Context.root][Context.isolate][key]) throw new Error("The WSL Forge adapter needs an isolated " + key + " provider");
	service.provideForgeServices(ctx);
}
//#endregion
export { apply, inject, name };

//# sourceMappingURL=wsl-forge-panel.js.map