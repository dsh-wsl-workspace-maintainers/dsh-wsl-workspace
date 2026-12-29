import type { Context } from '@deepseek-ai/cordis'
import WorktreeService from '@deepseek-ai/dsh-experimental-worktree'
import { worktreeContext } from './wsl-worktree-context.ts'

/** Replace the worktree row in place, retaining the host projection and reclamation owner. */
export default class WslWorktreeService extends WorktreeService {
  readonly wslWorktrees = true

  constructor(ctx: Context, config: ConstructorParameters<typeof WorktreeService>[1]) {
    super(worktreeContext(ctx), config)
  }
}
