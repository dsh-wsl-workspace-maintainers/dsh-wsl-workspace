import { t as worktreeContext } from "./wsl-worktree-context-spZzttC_.js";
import WorktreeService from "@deepseek-ai/dsh-experimental-worktree";
//#region src/host/wsl-worktree.ts
/** Replace the worktree row in place, retaining the host projection and reclamation owner. */
var WslWorktreeService = class extends WorktreeService {
	wslWorktrees = true;
	constructor(ctx, config) {
		super(worktreeContext(ctx), config);
	}
};
//#endregion
export { WslWorktreeService as default };

//# sourceMappingURL=wsl-worktree.js.map