import { t as worktreeContext } from "./wsl-worktree-context-spZzttC_.js";
import ForgePanelController from "@deepseek-ai/dsh-experimental-client-ui-forge";
//#region src/host/wsl-forge-panel.ts
/** Keep the native panel, including its remote methods and session subscriptions. */
var WslForgePanel = class extends ForgePanelController {
	static inject = [...ForgePanelController.inject, "worktrees"];
	constructor(ctx, config) {
		if (!ctx.get("worktrees")?.wslWorktrees) throw new Error("The WSL Forge panel requires the matching routed worktree service");
		super(worktreeContext(ctx), config);
	}
};
//#endregion
export { WslForgePanel as default };

//# sourceMappingURL=wsl-forge-panel.js.map