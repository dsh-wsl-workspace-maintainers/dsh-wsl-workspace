import type { Context } from '@deepseek-ai/cordis'
import { posix, win32 } from 'node:path'
import { parseWslUnc, sameDistro } from './paths.ts'
import { workspaceTarget, worktreeUsername } from './wsl-credentials.ts'

interface DirectorySession {
  header?: { cwd?: string }
}

/** The header remains the original checkout even after a native worktree move. */
export function sessionDirectory(ctx: Context, session?: DirectorySession): string | undefined {
  if (!session) return
  const original = session.header?.cwd
  const service = ctx.get('workingDirectory') as unknown as { get(session: DirectorySession): string } | undefined
  if (service === undefined) return original
  const current = service.get(session)
  if (typeof current !== 'string' || !current) throw new Error('Missing session working directory')
  if (current !== original && original) checkWorld(original, current, true)
  return current
}

/** A moved checkout cannot silently switch WSL users or distributions. */
function checkWorld(original: string, current: string, fromHeader = false): void {
  const from = parseWslUnc(original)
  const to = parseWslUnc(current)
  if (from || to) {
    if (!from || !to || !sameDistro(from.distro, to.distro)
      || (fromHeader ? workspaceTarget(original).username : worktreeUsername(original)) !== worktreeUsername(current)) {
      throw new Error('Session working directory changed WSL distribution or user')
    }
  }
}

/** A job's relative directory is relative to the checkout, never the Desktop process. */
export function jobDirectory(base: string | undefined, requested?: string): string | undefined {
  if (!requested) return base
  if (!base || requested.startsWith('/') && !requested.startsWith('//')) return requested
  const path = base.startsWith('/') ? posix.resolve(base, requested) : win32.resolve(base, requested)
  if (parseWslUnc(base) || parseWslUnc(path)) checkWorld(base, path)
  return path
}
