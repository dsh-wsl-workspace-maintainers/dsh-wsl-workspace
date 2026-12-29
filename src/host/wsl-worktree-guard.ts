/**
 * The WSL world's answer for `create_worktree` before the host worktree runtime can write a broken
 * repository record.
 *
 * Issue #146 / #153, measured on the maintainer machine 2026-12-10 in a real session:
 *   · the host's `dsh-experimental-worktree` resolves `fs` / `sandbox` / `subprocess` from its own
 *     mount scope (profile level), not from the calling agent's WSL world;
 *   · so `git worktree add` is run by Windows git over the 9P share, and the worktree it creates
 *     records `gitdir: //wsl.localhost/<distro>/…` inside `.git`. The distribution's own git then
 *     answers `fatal: not a git repository: //wsl.localhost/…`, and the parent repository lists
 *     the worktree as `prunable`.
 *
 * Unless the profile mounts our routed worktree service, refuse the
 * host tool in the one shape that writes unusable metadata — a `\\wsl.localhost\…` (or legacy
 * `\\wsl$\…`) workspace root — and point the caller at `git worktree add` inside the distribution,
 * where the distribution's git writes Linux-spelled metadata. The WSL
 * subprocess setting alone does not change the host worktree service.
 */
import { isWsl9pRoot } from './wsl-run-code-guard.ts'

/** The host worktree tools this guard speaks for: 0.2.x names `create_worktree`, 0.3.x folds create-into-enter. */
const WORKTREE_TOOL_NAMES: ReadonlySet<string> = new Set(['create_worktree', 'enter_worktree'])

/**
 * The refusal. One paragraph, in the order a reader needs it: what was asked, why the result would
 * be unusable, the working alternative inside the distribution, and where the real fix lives.
 * @param root - the session's workspace root, quoted back so the reader sees which path was tested.
 */
export function worktreeRefusalForRoot (root: string): string {
  return 'the worktree tool cannot create a usable worktree in this session: the host worktree runtime '
    + `runs Windows git from its own scope (issue #153), so a worktree under this WSL workspace (${root}) `
    + 'would record a Windows UNC path in .git (gitdir: a wsl.localhost UNC path), which git inside the '
    + 'distribution rejects with "fatal: not a git repository" and the parent lists as prunable. '
    + 'Create it inside the distribution with the bash tool instead: cd <repo> && git worktree add '
    + '../<name> -b <branch> — git inside the distribution writes Linux-spelled metadata and the '
    + 'checkout is fully usable (it will not appear in the host change-request tree until the host '
    + 'resolves worktrees through the session execution world: deepseek-ai/deepseek-harness#16831).'
}

/** What a guard may read about one call, narrowed to the fields this decision uses. */
interface ExecFace {
  name?: string
  arguments?: Record<string, unknown>
  agent?: { session?: Record<string, unknown> }
}

/** The policy service slice this guard reads; `resolve` is the host's own per-call resolution. */
interface PolicyFace {
  resolve (request: { session?: Record<string, unknown> }): { workspaceRoot?: string }
}

/**
 * The decision, kept away from the registration so a test can drive every shape without a host.
 * @param exec - the tool execution the guard was asked about.
 * @param policy - the session's resolved sandbox policy, or undefined when it cannot be read.
 * @returns the refusal sentence, or undefined to let the call proceed.
 */
export function denyWorktreeOn9p (exec: ExecFace, policy: { workspaceRoot?: string } | undefined): string | undefined {
  if (exec.name === undefined || !WORKTREE_TOOL_NAMES.has(exec.name) || policy === undefined) return undefined
  const root = policy.workspaceRoot
  if (typeof root !== 'string' || !isWsl9pRoot(root)) return undefined
  return worktreeRefusalForRoot(root)
}

/**
 * The slice of a cordis context this module touches, typed structurally for the same reason
 * `wsl-run-code-guard.ts` does: the pure-node test bucket cannot import a host package.
 */
interface GuardContext {
  get (key: string): unknown
}

/**
 * Register the guard beside the host tools registry; goes through `ctx.get` because the host
 * loader's `exports.default ?? exports` never delivers module-level `inject` to the fiber.
 * @param ctx - the plugin's own context; the guard is registered where the tool registry lives.
 */
export function applyWorktreeGuard (ctx: GuardContext): void {
  const tools = ctx.get('tools') as unknown as { guard?: (guard: (exec: ExecFace) => string | undefined) => unknown } | undefined
  if (typeof tools?.guard !== 'function') return
  const policy = ctx.get('sandboxPolicy') as unknown as PolicyFace | undefined
  tools.guard((exec: ExecFace) => {
    if (exec.name === undefined || !WORKTREE_TOOL_NAMES.has(exec.name)) return undefined
    // Check at dispatch, including after hot reload. A local subprocess row
    // alone cannot authorize the host's worktree tools.
    const mounted = ctx.get('worktrees') as { wslWorktrees?: boolean } | undefined
    const router = ctx.get('wslWorktreeRouting') as { active(): boolean } | undefined
    if (mounted && (mounted.wslWorktrees === true || router?.active())) return undefined
    return denyWorktreeOn9p(exec, policy?.resolve({
      ...exec.agent?.session === undefined ? {} : { session: exec.agent.session },
    }))
  })
}

export default applyWorktreeGuard
