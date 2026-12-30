import { t as worktreeContext } from "./wsl-worktree-context-CiaLMbxw.js";
import WorktreeService from "@deepseek-ai/dsh-experimental-worktree";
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