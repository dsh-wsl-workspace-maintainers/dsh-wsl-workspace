import type { Context } from '@deepseek-ai/cordis'
import ForgePanelController from '@deepseek-ai/dsh-experimental-client-ui-forge'
import { worktreeContext } from './wsl-worktree-context.ts'

/** Keep the native panel, including its remote methods and session subscriptions. */
export default class WslForgePanel extends ForgePanelController {
  static override inject = [...ForgePanelController.inject, 'worktrees']

  constructor(ctx: Context, config: ConstructorParameters<typeof ForgePanelController>[1]) {
    const service = ctx.get('worktrees') as { wslWorktrees?: boolean } | undefined
    if (!service?.wslWorktrees) throw new Error('The WSL Forge panel requires the matching routed worktree service')
    super(worktreeContext(ctx), config)
  }
}
