/**
 * Keep the host PTY backend and its policy checks. The child environment
 * contains the live owner's id but not its workspace. A requested cwd can
 * be outside every registration, or inside a different user's workspace.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessTerminalSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { apply as mount, Config, inject } from '@deepseek-ai/dsh-terminal-bash'
import { parseWslUnc, sameDistro } from '../shared/paths.ts'
import { workspaceTarget } from '../shared/wsl-credentials.ts'
import { defaultDistroSync } from '../shared/wsl.ts'
import { setShellTarget } from '../shared/wsl-env.ts'

export { Config, inject }
export const name = 'wsl-terminal-backend'

export function apply(ctx: Context, config: Config): void {
  const host = ctx.subprocess
  const scope = ctx.isolate('subprocess')
  scope.provide('subprocess', {
    async spawnTerminal(spec: SubprocessTerminalSpawnSpec) {
      const id = spec.env?.DSH_SESSION_ID
      const agents = ctx.get('agents') as unknown as {
        get(id: string): { session: { header: { cwd?: string } } } | undefined
      } | undefined
      const owner = id && agents?.get(id)
      if (!owner) throw new Error('wsl_terminal: missing live terminal owner')
      const requested = parseWslUnc(spec.cwd)
      const workspace = workspaceTarget(owner.session.header.cwd)
      // An unregistered drive has no account to lend or borrow from the destination.
      const distro = workspace.distro ?? requested?.distro ?? defaultDistroSync()
      if (!distro) throw new Error('wsl_terminal: missing owner distribution')
      if (requested && !sameDistro(requested.distro, distro)) {
        throw new Error('wsl_terminal: requested directory belongs to another distribution')
      }
      const env = { ...spec.env, DSH_WSL_PTY_BOUND: '1' }
      setShellTarget(env, distro, workspace.username)
      return host.spawnTerminal({ ...spec, env })
    },
  } as unknown as typeof host)
  mount(scope, config)
}
