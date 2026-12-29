import { Context } from '@deepseek-ai/cordis'
import type WslWorktreeService from './wsl-worktree.ts'

export const name = 'wsl-forge-panel'
export const inject = ['worktrees']

/**
 * Keep the native Forge entry active. The host uses the entry's package
 * name to discover both the web UI and its remote controller.
 */
export function apply(ctx: Context): void {
  const service = ctx.get('worktrees') as WslWorktreeService | undefined
  if (!service?.wslWorktrees) throw new Error('The WSL Forge panel requires the routed worktree service')
  for (const key of ['fs', 'sandbox', 'subprocess']) {
    if (ctx[Context.isolate][key] === ctx[Context.root][Context.isolate][key]) {
      throw new Error('The WSL Forge adapter needs an isolated ' + key + ' provider')
    }
  }
  service.provideForgeServices(ctx)
}
