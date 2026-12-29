import type { Context } from '@deepseek-ai/cordis'
import WorktreeService from '@deepseek-ai/dsh-experimental-worktree'
import { worktreeContext } from './wsl-worktree-context.ts'

/** Replace the worktree row in place, retaining the host projection and reclamation owner. */
export default class WslWorktreeService extends WorktreeService {
  readonly wslWorktrees = true
  readonly provideForgeServices: (scope: Context) => void

  constructor(ctx: Context, config: ConstructorParameters<typeof WorktreeService>[1]) {
    super(worktreeContext(ctx), config)
    // Capture the injected host providers before the worktree service's private isolation.
    this.provideForgeServices = scope => { worktreeContext(ctx, scope) }
  }
}
