/**
 * Browser half of dsh-wsl-workspace. Registers the "Add WSL workspace…"
 * action on the official `sidebar.footer.action` slot and mounts two further
 * entries into the host's own workspace UI at runtime (see `./hostEntry.ts`):
 * the W control in the Workspaces section header and the row under
 * "Add workspace…" in the picker menu. It also keeps every blank session whose
 * workspace is a WSL UNC path composed from the WSL VARIANT of the mode it
 * currently runs (`standard` → `wsl-standard`, PTC → `wsl-code`, …) — so the
 * WSL execution world composes with any mode instead of being a mode itself.
 *
 * The binding is a watching effect rather than a one-shot dialog action so
 * EVERY creation path (this dialog, the workspace row's New Session, the
 * hero picker) converges on the WSL-backed composition automatically.
 *
 * It also translates file references for WSL sessions (issue #49), so a path
 * the model wrote inside the distribution can be previewed; see
 * `./references.ts` and the hook at the end of `apply`.
 */

// Type-only: pulls the locale plugin's Context merge (ctx.locale) and the
// ui-sidebar SlotMap merge (the 'sidebar.footer.action' entry) into this
// program. Version-dependent services (`remote`, `connection.api`,
// `uiWorkspace`) are read dynamically via ctx.get() so both DSH v0.1.1-rc.2
// and v0.1.2-rc.1+ can load this plugin.
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import { referenceSession as referenceSessionApi, check as checkApi, describe as describeApi, listDir as listDirApi, listDistros as listDistrosApi, listWorkspaceRecords as listWorkspaceRecordsApi, registerWindows as registerWindowsApi, removeWorkspace as removeWorkspaceApi, setWorkspaceUser as setWorkspaceUserApi, variantStatus as variantStatusApi, type WslVariantOutcome, type WslWorkspaceRecord } from './api.ts'
import { hasOptedOut, optOutSession } from './session-optout.ts'
import { panelWake } from './panel-wake.ts'
import { skillMenu } from './skill-menu.ts'
import { waitForReferenceReady } from './reference-ready.ts'
import { traceReference } from '../shared/reference-trace.ts'
import { AddWslWorkspace, type AddWslWorkspaceInjected } from './AddWslWorkspace.tsx'
import { mountWorkspaceMenuExit } from './workspaceMenuExit.ts'
import { raiseWslNotice, WslNoticeOverlay } from './notice.tsx'
import { ensureStyles } from './styles.ts'
import { zh, en } from './locales.ts'
import { canonicalWindowsPath, isWslUnc, joinUnc, mntToWindowsPath, preferredDrivePaths } from '../shared/paths.ts'
import { distroOfWorkspace, isWslWorkspace, mountReferenceNavigation, referenceCoordinate, referenceSourceWorld, type ReferenceSession } from './references.ts'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'sessions', 'workspaces']

/** The legacy standalone WSL preset id (folded into the mode variants). */
const LEGACY_WSL_PRESET_ID = 'wsl'

/** One session as the list store reports it: enough to bind, and to un-bind. */
interface WslSessionSummary {
  blank: boolean
  cwd?: string
  /** The host's own retention marker: `mainView > 0` is the session on screen. */
  retainedBy?: { mainView?: number; forgeReview?: number }
  /** v0.1.1-rc.2 direct field */
  agentPreset?: string
  /** v0.1.2-rc.1+ projection value */
  projectionValues?: Readonly<{ agentPreset?: string | null }>
}

interface WslSessionRequest {
  workspaceId?: string
  sessionId?: string
  agentPreset?: string
  cwd?: string
}

/**
 * Minimal sessions-service face. The renderer-host ctx merge types
 * `ctx.sessions` as its own SessionStore; the service the runtime actually
 * registers under that key satisfies this narrower contract, so the cast is
 * the documented boundary for a third-party plugin.
 */
interface WslSessionsFace {
  create?(options?: WslSessionRequest): Promise<string>
  list: {
    getSnapshot(): {
      ids: string[]
      byId: Record<string, WslSessionSummary>
    }
    subscribe(fn: () => void): () => void
  }
  /** v0.1.1-rc.2 only — absent in v0.1.2-rc.1+ (projection auto-syncs). */
  noteAgentPreset?(sessionId: string, agentPreset: string): void
}

/** Minimal workspaces-service face (create and the read side of the registry). */
interface WslWorkspacesFace {
  create(input: { path: string }): Promise<{ workspaceId: string }>
  /**
   * The host's own workspace list. The workspace menu needs it to turn a row's
   * `data-row-key="workspace:<id>"` back into the path the WSL store is keyed by.
   * Optional in this face because a release without it must leave the menu with
   * no exit rather than throw on opening it.
   */
  list?: {
    getSnapshot(): {
      items: readonly { workspaceId: string; path: string; sessionIds?: readonly string[] }[]
      archivedSessionIds?: readonly string[]
      /** The host's own promise that the workspace list has been fetched. */
      baselinesReady?: boolean
    }
    /** Optional: not every release's read face exposes it. */
    subscribe?(listener: () => void): () => void
  }
  /** v0.1.1-rc.2 only — removed in v0.1.2-rc.1+. */
  startSession?(workspaceId?: string): void
}

/** v0.1.2-rc.1+ only — replaces `workspaces.startSession`. */
interface WslUiWorkspaceFace {
  startSession(workspaceId?: string): void
}

/** v0.1.2-rc.1+ agentPresets 命名空间服务（经 ctx.get('remote.agentPresets') 动态取，免 inject、无 associate 陷阱）。 */
interface WslAgentPresetsNamespace {
  list(): Promise<{ ok: boolean; value?: { presets: { id: string; broken?: string; isDefault?: boolean }[] }; error?: { message: string } }>
  select(sessionId: string, presetId: string): Promise<{ ok: boolean; error?: { message: string } }>
}

/**
 * Minimal right-Sidebar navigation face — the controller this plugin wraps.
 *
 * The `sidebarRight` service arrives with the right Sidebar itself
 * (DSH 0.1.5-rc.1): the six earlier declared releases ship no right Sidebar, no
 * document preview and no resource model, so there is no reference surface to
 * fix there and the hook must simply not install. Both methods are the
 * controller's published navigation API, unchanged in every release that has it.
 */
interface WslSidebarNavigationFace {
  openResource(address: string, options?: unknown): void
  openResourceIn(sessionId: string, address: string, options?: unknown): void
}

/** 旧版 connection 服务最小接口（v0.1.1-rc.2 及更早），api 属性承载远程调用。 */
interface WslLegacyConnection {
  api?: {
    agentPresets: {
      list(input: Record<string, never>): Promise<{ result: { ok: boolean; value?: { presets: { id: string; broken?: string; isDefault?: boolean }[] }; error?: { message: string } } }>
      select(input: { sessionId: string; agentPreset: string }): Promise<{ result: { ok: boolean; error?: { message: string } } }>
    }
  }
}
/**
 * Mount the sidebar action and the auto-binding effect.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const workspaces = ctx.get('workspaces') as unknown as WslWorkspacesFace
  const sessions = ctx.get('sessions') as unknown as WslSessionsFace
  // Version-dependent services are resolved ON USE - never through `inject`
  // (a release without the service would refuse to mount the plugin at all)
  // and never once at apply time. This plugin applies before the UI domain
  // that publishes `uiWorkspace` registers its service, so a one-shot read
  // caches `undefined` for the whole page life: on v0.1.2-rc.1+ that silently
  // disabled session creation (see resolveSessionStarter).
  const legacyApi = (): WslLegacyConnection['api'] =>
    (ctx.get('connection') as unknown as WslLegacyConnection | undefined)?.api
  const remoteAgentPresets = (): WslAgentPresetsNamespace | undefined =>
    ctx.get('remote.agentPresets') as unknown as WslAgentPresetsNamespace | undefined
  const uiWorkspaceService = (): WslUiWorkspaceFace | undefined =>
    ctx.get('uiWorkspace') as unknown as WslUiWorkspaceFace | undefined
  const hasNoteAgentPreset = typeof sessions.noteAgentPreset === 'function'

  /** Unified agent-preset list: new `remote.agentPresets` namespace (v0.1.2-rc.1+) or legacy `connection.api` (v0.1.1-rc.2). */
  const listAgentPresets = async (): Promise<{ ok: boolean; presets: { id: string; broken?: string; isDefault?: boolean }[]; error?: string }> => {
    const agentPresets = remoteAgentPresets()
    if (agentPresets !== undefined) {
      const r = await agentPresets.list()
      if (!r.ok) return { ok: false, presets: [], error: r.error?.message ?? 'list failed' }
      return { ok: true, presets: r.value?.presets ?? [] }
    }
    const api = legacyApi()
    if (api !== undefined) {
      const r = await api.agentPresets.list({})
      if (!r.result.ok) return { ok: false, presets: [], error: r.result.error?.message ?? 'list failed' }
      return { ok: true, presets: r.result.value?.presets ?? [] }
    }
    return { ok: false, presets: [], error: 'no remote api available' }
  }

  /**
   * Unified agent-preset select: new `agentPresets.select(id, preset)` or legacy
   * `connection.api.select({...})`.
   *
   * The refusal travels with the result because the session-level exit has to
   * say *why* it did not happen: the host locks a preset once a session has
   * produced output, and a row that simply stays there is issue #129's silence
   * again.
   */
  const selectAgentPreset = async (sessionId: string, presetId: string): Promise<{ ok: boolean; error?: string }> => {
    const agentPresets = remoteAgentPresets()
    if (agentPresets !== undefined) {
      const r = await agentPresets.select(sessionId, presetId)
      return r.ok ? { ok: true } : { ok: false, error: r.error?.message ?? `${presetId}: the host refused the change` }
    }
    const api = legacyApi()
    if (api !== undefined) {
      const r = await api.agentPresets.select({ sessionId, agentPreset: presetId })
      return r.result.ok
        ? { ok: true }
        : { ok: false, error: r.result.error?.message ?? `${presetId}: the host refused the change` }
    }
    return { ok: false, error: `${presetId}: this release exposes no agent-preset channel` }
  }

  /**
   * Resolve how this release opens a session for a workspace - v0.1.2-rc.1+
   * exposes `uiWorkspace.startSession`, v0.1.1-rc.2 keeps it on `workspaces`.
   *
   * Resolved BEFORE the workspace is written. A release that offers neither
   * cannot open a session, and a silent fall-through would leave the workspace
   * behind with an empty `sessionIds` while the dialog still reports success;
   * failing here names the missing capability instead.
   * @returns the starter for the service this release actually exposes.
   * @throws Error naming both candidates when neither service is available.
   */
  const resolveSessionStarter = (): (workspaceId: string) => void | Promise<void> => {
    const ui = uiWorkspaceService()
    if (ui !== undefined) return (workspaceId) => { ui.startSession(workspaceId) }
    const legacyStart = workspaces.startSession
    if (typeof legacyStart === 'function') {
      return (workspaceId) => { Reflect.apply(legacyStart, workspaces, [workspaceId]) }
    }
    throw new Error(
      'workspace session API unavailable: this DSH release exposes neither '
      + 'uiWorkspace.startSession nor workspaces.startSession',
    )
  }

  /** Read agent preset — v0.1.2-rc.1+ uses projectionValues; v0.1.1-rc.2 uses direct field. */
  const getAgentPreset = (summary: { agentPreset?: string; projectionValues?: { agentPreset?: string | null } }): string | undefined => {
    if (summary.projectionValues?.agentPreset !== undefined) {
      const v = summary.projectionValues.agentPreset
      return v === null ? undefined : v
    }
    return summary.agentPreset
  }

  /** Note preset change — v0.1.1-rc.2 calls noteAgentPreset; v0.1.2-rc.1+ is auto-synced via projection. */
  const noteAgentPresetCompat = (sessionId: string, presetId: string): void => {
    if (hasNoteAgentPreset && sessions.noteAgentPreset) {
      sessions.noteAgentPreset(sessionId, presetId)
    }
  }

  ensureStyles()

  ctx.effect(
    () => ctx.locale.register('wslWorkspace' as never, { zh, en }),
    'dsh-wsl-workspace: locale dictionaries',
  )

  // The injected translate function reads the live DeepSeek Harness locale,
  // so the dialog copy follows the app language setting automatically.
  const t = ctx.locale.bind('wslWorkspace' as never) as unknown as (key: string, params?: Record<string, unknown>) => string

  // Canonical Windows drive keys of every registered `/mnt/<drive>` workspace
  // (refreshed from the host store; see refreshRoster). A blank session whose
  // cwd is one of these binds to the WSL variant like a UNC-cwd session.
  let wslWindowsPaths = new Set<string>()

  // The distribution behind each of those drive keys. A `/mnt/<drive>` workspace
  // stores it at registration time; a reference that leaves the drive mounts can
  // only be opened through that distribution's UNC share (issue #49).
  let driveDistros = new Map<string, string>()

  // Why each `wsl-*` variant the roster carries is broken, kept beside the
  // healthy ids instead of being filtered away with them: the roster's own
  // `broken` string is evidence, and discarding it is what left issue #52 with
  // one flat sentence to show.
  let brokenVariants = new Map<string, string>()

  // Exact healthy variants from the host roster, shared with reference lookup.
  // A path or an arbitrary `wsl-*` string alone is not execution-world evidence.
  let referenceVariants = new Set<string>()
  let referenceRosterReady = false
  const referenceInputs = new Set<() => void>()

  // The highest `generation` this page has already read from the host. The
  // counter rises once per host effect apply and once per dispose, so a SMALLER
  // value is a read that lost its race with a re-apply and describes a boot
  // that is already over.
  let seenGeneration: number | undefined

  /**
   * Compose the message for a generation that published only some of its
   * variants, out of the host's own failure records.
   *
   * The detail lines are assembled HERE rather than through `t()`: the bound
   * translate function comes from `@deepseek-ai/dsh-client-locale`, whose
   * interpolation support this repository cannot verify, so `t()` supplies
   * only a prefix and the client supplies the evidence. A rewording of the
   * host's `reason` would also defeat the purpose — the reason is the thing
   * the user cannot see anywhere else.
   * @param failed - the host's per-variant failures, already capped host-side.
   * @param truncated - how many failures the host's own cap dropped.
   * @param count - the host's own tally, when this boot has one. Omitted on the roster path: see
   *   below for why a number derived from the roster would not be the same number.
   * @returns one message naming every failed variant and its cause.
   */
  const brokenMessage = (
    failed: { id: string; reason: string }[],
    truncated: number,
    count?: { produced: number; sources: number },
  ): string => {
    const lines = [t('error.presetBroken')]
    // The `n/m` count, and **only when the host gave one**. The roster path has no generation record,
    // and deriving a number from the roster would be a different quantity wearing the same shape:
    // "did not publish" and "has no roster entry" are not the same set, because a variant that failed
    // to generate never gets an entry at all. So a host that predates `variantStatus` shows the
    // failures without a denominator rather than a plausible wrong one.
    if (count !== undefined) lines.push(`${t('error.presetBrokenCount')}${count.produced}/${count.sources}`)
    for (const failure of failed) {
      lines.push(`${t('error.presetBrokenOne')}${failure.id}：${failure.reason}`)
    }
    // The count is appended here rather than interpolated: `t()` cannot be
    // trusted with parameters, and a line that silently under-reports how many
    // variants are broken is the failure mode `truncated` exists to prevent.
    if (truncated > 0) lines.push(`${t('error.presetBrokenMore')}${truncated}`)
    return lines.join('\n')
  }

  /** The receipt the creation flow leaves behind: what happened, and where the way out is. */
  const noticeCreated = (): void => {
    raiseWslNotice('info', t('exit.toast'), t('exit.toast.body'))
  }

  // The workspace controller reopens an existing blank with sessions.create.
  // Omitting the preset resets it to the Host default *before* Forge retains it,
  // indistinguishable from a manual exit once that projection reaches the picker.
  ctx.effect(() => {
    const original = sessions.create
    const own = Object.getOwnPropertyDescriptor(sessions, 'create')
    if (typeof original !== 'function' || (own ? !own.configurable || !('value' in own) : !Object.isExtensible(sessions))) return () => {}
    function create(this: WslSessionsFace, ...args: [WslSessionRequest?]): Promise<string> {
      const request = args[0]
      if (request?.sessionId && request.workspaceId && request.agentPreset === undefined && request.cwd === undefined) {
        const summary = sessions.list.getSnapshot().byId[request.sessionId]
        const state = workspaces.list?.getSnapshot()
        const item = state?.items.find(view => view.workspaceId === request.workspaceId)
        if (summary?.blank && summary.cwd && item?.path === summary.cwd && item.sessionIds?.includes(request.sessionId)
          && !state?.archivedSessionIds?.includes(request.sessionId) && isWslWorkspace(summary.cwd, wslWindowsPaths)) {
          const preset = getAgentPreset(summary)
          if (preset?.startsWith('wsl-') && (!referenceRosterReady || referenceVariants.has(preset))) {
            args[0] = { ...request, agentPreset: preset }
          }
        }
      }
      return Reflect.apply(original!, this, args) as Promise<string>
    }
    Object.defineProperty(sessions, 'create', { configurable: true, writable: true, value: create })
    return () => {
      if (Object.getOwnPropertyDescriptor(sessions, 'create')?.value !== create) return
      if (own) Object.defineProperty(sessions, 'create', own)
      else delete sessions.create
    }
  }, 'dsh-wsl-workspace: preserve a reused blank session preset')

  /** Is this a WSL workspace's row, from the host's own path for it? */
  const registeredWslPath = (workspaceId: string): string | undefined => {
    const item = workspaces.list?.getSnapshot().items.find(view => view.workspaceId === workspaceId)
    if (item === undefined) return undefined
    return isWslWorkspace(item.path, wslWindowsPaths) ? item.path : undefined
  }

  /**
   * Drop the workspace's WSL registration and retire what this page derived from it.
   *
   * The drive key set is what makes a `/mnt/<drive>` cwd look like WSL, so
   * leaving it behind would keep binding new sessions to a workspace the user
   * just opted out of, until the sixty-second refresh happened to clear it.
   * @param path - the workspace path as the host spells it.
   * @returns undefined on success, the host's own refusal otherwise.
   */
  const exitWorkspace = async (path: string): Promise<string | undefined> => {
    let removed: string
    try {
      removed = (await removeWorkspaceApi(path)).removed
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
    const canonical = canonicalWindowsPath(removed)
    if (canonical !== null) {
      wslWindowsPaths = new Set([...wslWindowsPaths].filter(key => key !== canonical))
      driveDistros = new Map([...driveDistros].filter(([key]) => key !== canonical))
      // Same late-input rule as the refreshes: the key sets are an input to
      // binding, and a session created in the meantime must not stay a candidate.
      maybeBindNow()
    }
    return undefined
  }

  /**
   * The binding pass, published by the mode-variant effect below so an exit can
   * re-run it immediately instead of waiting for the next store change. A no-op
   * until that effect mounts.
   */
  let maybeBindNow: () => void = () => {}

  /**
   * Whether the session on screen can still change its own mode. Published by the
   * binding effect; the mode picker reads it to decide whether to offer the other
   * family, because a blank session has no row menu to hold an exit.
   */
  let sessionSwitchable: () => boolean = () => false

  const injected = (): AddWslWorkspaceInjected => ({
    t,
    checkPreset: async (): Promise<string | undefined> => {
      // The host's own account of this boot's generation, read FIRST so the
      // generation counter advances even when the roster settles the question.
      // A host without the case rejects — that IS the "old host" signal, and
      // the roster path below then carries the whole decision as it always did.
      let outcome: WslVariantOutcome | undefined
      try {
        outcome = await variantStatusApi()
      } catch {
        outcome = undefined
      }
      if (outcome !== undefined) {
        if (seenGeneration !== undefined && outcome.generation < seenGeneration) {
          // A read from a boot that has already been replaced: say nothing
          // rather than describe a failure that no longer applies.
          return undefined
        }
        seenGeneration = outcome.generation
      }
      let roster
      try {
        roster = await listAgentPresets()
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
      if (!roster.ok) return roster.error
      const variants = roster.presets.filter((entry: { id: string }) => entry.id.startsWith('wsl-'))
      // One healthy variant settles it: the plugin is deployed and working,
      // and a broken sibling is not something to interrupt the dialog for.
      const healthy = variants.find((entry: { id: string; broken?: string }) => entry.broken === undefined)
      if (healthy !== undefined) return undefined
      if (variants.length === 0 && (outcome === undefined || outcome.failed.length === 0)) {
        // Nothing published yet, and the host has attributed no failure to
        // anyone. The open flow calls this while the profile is still booting,
        // so this is the normal state of a starting host — reporting it as a
        // missing plugin sends the user to install software they already have.
        return t('error.presetPending')
      }
      // A failure the roster itself reports outranks the host's generation
      // record: it is the state of what is published right now.
      const rosterFailures = brokenVariants.size > 0
        ? [...brokenVariants].map(([id, reason]) => ({ id, reason }))
        : variants
          .filter((entry: { broken?: string }) => entry.broken !== undefined)
          .map((entry: { id: string; broken?: string }) => ({ id: entry.id, reason: entry.broken as string }))
      // No count on this arm, and that is not an oversight: the roster says which entries exist, not
      // how many sources the boot had, so any `n/m` here would be the roster's own arithmetic wearing
      // the host's vocabulary. The failures are still named.
      if (rosterFailures.length > 0) return brokenMessage(rosterFailures, 0)
      if (outcome !== undefined && (outcome.state === 'partial' || outcome.state === 'failed')) {
        // A boot-level failure has no per-variant attribution, so its own cause
        // is the only thing there is to show.
        const failed = outcome.failed.length > 0
          ? outcome.failed
          : outcome.error !== undefined ? [{ id: 'wsl-*', reason: outcome.error }] : []
        if (failed.length > 0) return brokenMessage(failed, outcome.truncated, outcome)
      }
      return t('error.presetMissing')
    },
    listDistros: () => listDistrosApi(),
    // Read on every pass, never once: the binding effect publishes it after this
    // face is built, and a cached value would freeze at `false`.
    sessionSwitchable: () => sessionSwitchable(),
    // Advisory data for the help panel: a host that cannot answer reports an
    // unavailable description instead of breaking the dialog.
    describe: () => describeApi(),
    listDir: (distro, path) => listDirApi(distro, path),
    check: (distro, path) => checkApi(distro, path),
    createWorkspace: async (linuxPath, username, distro): Promise<string | undefined> => {
      try {
        // Before any write: without a session starter the workspace below
        // would be created and never opened.
        const startSession = resolveSessionStarter()
        const winPath = mntToWindowsPath(linuxPath)
        if (winPath !== null) {
          // `/mnt/<drive>` workspace: the workspace registry realpath/stats
          // the path and 9P cannot serve drvfs mounts, so register under the
          // drive spelling and store distro/username for the session env.
          // The browser binding below recognizes the drive cwd as WSL.
          const view = await workspaces.create({ path: winPath })
          await registerWindowsApi(linuxPath, distro, username)
          const canonical = canonicalWindowsPath(winPath)
          if (canonical !== null) {
            wslWindowsPaths = new Set(wslWindowsPaths).add(canonical)
            driveDistros = new Map(driveDistros).set(canonical, distro)
          }
          await startSession(view.workspaceId)
          noticeCreated()
          return undefined
        }
        const uncPath = joinUnc(distro, linuxPath)
        const view = await workspaces.create({ path: uncPath })
        await setWorkspaceUserApi(uncPath, username)
        await startSession(view.workspaceId)
        noticeCreated()
        return undefined
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    },
  })

  ctx.effect(
    () => ctx.slots.inject(
      'sidebar.footer.action',
      () => ctx.slots.register(
        { name: 'sidebar.footer.action', id: 'wsl-workspace', inject: injected },
        AddWslWorkspace,
      ),
    ),
    'dsh-wsl-workspace: sidebar footer action',
  )

  // Issue #129's two exits. They are two because the two things a user may mean
  // are two operations: this conversation out of the WSL world, or this
  // workspace's registration itself.
  //
  // The notice is the receipt channel for both, plus the creation flow: the
  // workspace browser's own toasts carry a CLOSED set of kinds a third-party
  // bundle cannot extend, so this rides the host's overlay seat instead.
  ctx.effect(
    () => ctx.slots.inject(
      'shell.overlay',
      () => ctx.slots.register({ name: 'shell.overlay', id: 'wsl-workspace:notice' }, WslNoticeOverlay),
    ),
    'dsh-wsl-workspace: overlay notice',
  )

  ctx.effect(
    () => mountWorkspaceMenuExit({
      label: () => t('exit.workspace'),
      doneTitle: () => t('exit.workspace.done'),
      doneBody: (path) => `${t('exit.workspace.done.body')}${path}`,
      failedTitle: () => t('exit.workspace.failed'),
      registeredPath: registeredWslPath,
      onExit: exitWorkspace,
    }),
    'dsh-wsl-workspace: workspace menu exit row',
  )

  // Mode-variant binding: a blank session whose workspace is a WSL UNC path
  // is recomposed to the WSL variant of the mode it currently runs — plain
  // 标准 becomes `wsl-standard`, PTC becomes `wsl-code`, and so on — so the
  // WSL execution world composes with ANY mode instead of replacing it. The
  // host refuses non-blank sessions (agent-preset-locked), so the swap is
  // attempted at most a few times per session.
  ctx.effect(() => {
    const inFlight = new Set<string>()
    const attempts = new Map<string, number>()
    // The preset each session was last seen with, so a move from `wsl-*` back to
    // a plain mode can be recognised as the user's own choice.
    const lastPreset = new Map<string, string>()
    const MAX_ATTEMPTS = 3
    // Healthy `wsl-<mode>` variant ids plus the roster's default preset id
    // (what a session with no explicit choice gets). Refreshed periodically
    // so variants generated after this page loaded are picked up.
    let variants = new Set<string>()
    let defaultPreset: string | undefined
    const refreshRoster = (): void => {
      void listAgentPresets().then((result: {
        ok: boolean; presets: { id: string; broken?: string; isDefault?: boolean }[]
      }) => {
        if (!result.ok) return
        variants = new Set(result.presets
          .filter((entry: { id: string; broken?: string }) =>
            entry.broken === undefined && entry.id.startsWith('wsl-'))
          .map((entry: { id: string }) => entry.id))
        referenceVariants = variants
        referenceRosterReady = true
        for (const notify of referenceInputs) notify()
        // The broken ones are kept beside the healthy ones rather than dropped
        // with them: binding has no use for a broken id, but the dialog does —
        // this string is the only roster-side record of why a variant is
        // unusable, and discarding it is what left issue #52 with one sentence.
        brokenVariants = new Map(result.presets
          .filter((entry: { id: string; broken?: string }) =>
            entry.broken !== undefined && entry.id.startsWith('wsl-'))
          .map((entry: { id: string; broken?: string }) => [entry.id, entry.broken as string]))
        defaultPreset = result.presets.find(
          (entry: { id: string; isDefault?: boolean }) => entry.isDefault === true,
        )?.id
        // The roster is an INPUT to binding. It can land after the first pass
        // (and after apply()), and nothing else would re-run that pass: the
        // session store only emits when a session changes, so a blank session
        // that was already there would stay unbound until the user acted.
        maybeBind()
      }).catch(() => {
        // A failed roster read leaves the previous mapping; sessions stay on
        // their current composition until the next refresh.
      })
    }
    refreshRoster()
    /**
     * The store key as the browser can compute it: the host's workspace paths
     * arrive in the same two shapes the store is keyed by, and both sides need
     * one spelling before they can be compared.
     * @param path - a workspace path in any spelling.
     * @returns the comparable key.
     */
    const storeKey = (path: string): string =>
      isWslUnc(path) ? path.replace(/[\\/]+/g, '\\').toLowerCase() : canonicalWindowsPath(path) ?? path
    /** Whether this page has ever seen a non-empty host workspace list. */
    let seenNonEmptyHostList = false
    /**
     * Whether the host's workspace list can be trusted to be complete right now.
     *
     * `baselinesReady` is the flag the current runtime exposes for exactly this,
     * but it is not universal: measured against the Desktop's own bundle the
     * string `baselinesReady` does not appear in it at all (nor
     * `recentWorkspaceId`), so a gate that needs it never fires there — which is
     * what the live check caught. The replacement is version-free and simpler:
     * **a non-empty list is its own proof of having loaded**, because a list that
     * is still loading, or whose fetch failed, is an empty one. An empty list
     * therefore only justifies pruning once this page has seen workspaces and
     * watched them go away; on a fresh page that never had any, nothing is deleted.
     * @param items - the host's workspaces as listed by this read.
     * @returns true when a missing workspace is really missing.
     */
    const hostListSettled = (items: readonly unknown[]): boolean => {
      if (workspaces.list?.getSnapshot().baselinesReady === true) return true
      if (items.length > 0) {
        seenNonEmptyHostList = true
        return true
      }
      return seenNonEmptyHostList
    }
    /**
     * Retire registrations the host no longer has a workspace for (issue #129's
     * repro step 1: delete the workspace, re-add the folder, still WSL).
     *
     * The host keeps its own registry (`storages/workspace.json`) and this plugin
     * keeps `wsl-workspaces.json`, and nothing connected them — the plugin's
     * `apply()` subscribes to no lifecycle event, which is exactly the "生命周期不联动"
     * the report names. The browser does hold the host's workspace list, so the
     * reconciliation runs there, against the same read the binder already uses.
     * @param records - the registrations this read returned.
     */
    const reconcileRegistrations = (records: WslWorkspaceRecord[]): void => {
      const state = workspaces.list?.getSnapshot()
      if (state === undefined || !Array.isArray(state.items) || !hostListSettled(state.items)) return
      const hosted = new Set(state.items.map(item => storeKey(item.path)))
      for (const record of records) {
        if (hosted.has(storeKey(record.path))) continue
        // A failed removal is not retried here: the next refresh re-reads the
        // store and re-asks, and a registration that outlived its workspace is
        // worse than one that takes a minute longer to go.
        void removeWorkspaceApi(record.path).catch(() => {})
      }
    }
    const refreshWorkspaces = (): void => {
      void listWorkspaceRecordsApi().then((records: WslWorkspaceRecord[]) => {
        const keys = new Set<string>()
        const distros = new Map<string, string>()
        const selected = preferredDrivePaths(records.map(record => record.path))
        for (const record of records) {
          const canonical = canonicalWindowsPath(record.path)
          if (canonical === null || selected.get(canonical) !== record.path) continue
          keys.add(canonical)
          if (record.distro !== undefined && record.distro !== '') distros.set(canonical, record.distro)
        }
        wslWindowsPaths = keys
        driveDistros = distros
        // Same late-input rule as the roster: the `/mnt/<drive>` key set
        // decides binding for drive-cwd sessions.
        maybeBind()
        reconcileRegistrations(records)
      }).catch(() => {
        // A failed store read leaves the previous sets; sessions stay on
        // their current composition until the next refresh.
      })
    }
    refreshWorkspaces()
    const maybeBind = (): void => {
      const state = sessions.list.getSnapshot()
      for (const id of state.ids) {
        const summary = state.byId[id]
        if (summary === undefined || !summary.blank || summary.cwd === undefined) continue
        // A session belongs to the WSL world when its cwd is a WSL UNC path,
        // or a Windows drive path registered as a `/mnt/<drive>` workspace
        // (9P cannot serve drvfs, so those workspaces carry drive cwds).
        const canonical = canonicalWindowsPath(summary.cwd)
        const isWsl = isWslUnc(summary.cwd)
          || (canonical !== null && wslWindowsPaths.has(canonical))
        if (!isWsl) continue
        // A session the user took out of the WSL world stays out: without this the
        // scan below would recompose it on the next tick (issue #129's session exit).
        if (hasOptedOut(id)) continue
        const current = getAgentPreset(summary)
        // A blank session that moved off a `wsl-*` variant got there by the user:
        // the mode picker is the only control a blank session actually exposes
        // (the host renders no row menu for one), and the binder below would
        // otherwise recompose it on the next tick and make the picker look broken.
        const previous = lastPreset.get(id)
        lastPreset.set(id, current ?? '')
        // Both the main conversation and the review chat expose a mode picker.
        // A background blank has no picker and may merely be receiving a default.
        if (((summary.retainedBy?.mainView ?? 0) > 0 || (summary.retainedBy?.forgeReview ?? 0) > 0)
          && previous !== undefined && previous.startsWith('wsl-')
          && current !== undefined && !current.startsWith('wsl-')) {
          optOutSession(id)
          // The pass that recognises the user's choice must not also undo it:
          // the binding below would run on the same tick, before the opt-out
          // check got another look at this session.
          continue
        }
        if (current !== undefined && current.startsWith('wsl-')) continue
        // Legacy standalone `wsl` (now folded into the variants): remap it to
        // the default mode's variant, since the standalone preset no longer
        // exists in the roster.
        const base = current === LEGACY_WSL_PRESET_ID
          ? (defaultPreset ?? 'standard')
          : (current ?? defaultPreset)
        if (base === undefined || base === LEGACY_WSL_PRESET_ID || base.startsWith('wsl-')) continue
        const target = `wsl-${base.toLowerCase()}`
        if (!variants.has(target)) continue
        if (inFlight.has(id) || (attempts.get(id) ?? 0) >= MAX_ATTEMPTS) continue
        inFlight.add(id)
        void selectAgentPreset(id, target)
          .then((result: { ok: boolean }) => {
            if (result.ok) noteAgentPresetCompat(id, target)
          })
          .catch(() => {
            // A refused or aborted swap (session already produced output,
            // roster churn, reconnect) leaves the session on its current
            // composition; count the attempt so a stuck session stops
            // retrying after MAX_ATTEMPTS.
            attempts.set(id, (attempts.get(id) ?? 0) + 1)
          })
          .finally(() => {
            inFlight.delete(id)
          })
      }
    }
    maybeBind()
    maybeBindNow = maybeBind
    // The picker needs to know whether the session on screen can still be
    // recomposed. A blank session has no sidebar row menu at all (the host draws
    // no action strip for one), so the picker is the only place its WSL exit can
    // live; a session that has started is locked by the host either way.
    sessionSwitchable = (): boolean => {
      const state = sessions.list.getSnapshot()
      const id = state.ids.find(each => (state.byId[each]?.retainedBy?.mainView ?? 0) > 0)
      return id === undefined ? false : state.byId[id]?.blank === true
    }
    const unsubscribe = sessions.list.subscribe(() => maybeBind())
    // The host's workspace list is the reconciliation's other input. Subscribing
    // means a workspace deleted in DSH retires its registration on the spot,
    // instead of waiting for the sixty-second refresh — which a backgrounded page
    // may not get at all, because a frozen tab freezes its timers.
    const unsubscribeWorkspaces = workspaces.list?.subscribe?.(() => { refreshWorkspaces() }) ?? (() => {})
    // Variants are generated at host boot; a page loaded before that would
    // never see them without a periodic refresh.
    //
    // The workspace registry is on the same tick and for the same reason (issue #44 §6, `T8`): it is
    // read once at mount and never again, so a workspace registered by a *later* boot — or by another
    // window, or by a session that just finished creating one — is absent from `wslWindowsPaths` for
    // the life of the page. A blank WSL session then stays unbound, and the only way to find out is to
    // reload. Both refreshes are fire-and-forget and each keeps its previous answer on failure, so
    // putting them on one interval costs one timer rather than two and cannot make either worse.
    const timer = window.setInterval(() => {
      refreshRoster()
      refreshWorkspaces()
    }, 60_000)
    return () => {
      unsubscribe()
      unsubscribeWorkspaces()
      window.clearInterval(timer)
      maybeBindNow = () => {}
      sessionSwitchable = () => false
    }
  }, 'dsh-wsl-workspace: WSL mode-variant binding')

  for (const [service, kind] of [['remote.forgePanel', 'forge'], ['remote.workspace', 'workspace']] as const) {
    ctx.inject([service], (scope: ClientContext) => {
      scope.effect(() => panelWake(scope.get(service) as object, kind, {
        events: window,
        path: isWslUnc,
        session: id => {
          const cwd = sessions.list.getSnapshot().byId[id]?.cwd
          return !!cwd && isWslUnc(cwd)
        },
      }), 'dsh-wsl-workspace: defer passive WSL panel reads')
    })
  }

  ctx.inject(['inputTriggers'], (scope: ClientContext) => {
    const menu = skillMenu({
      get: key => scope.get(key),
      userOnly: () => (scope.locale.bind('skill' as never) as unknown as (key: string) => string)('menu.userOnly'),
      workspace: id => {
        const summary = sessions.list.getSnapshot().byId[id]
        if (!summary?.cwd || !isWslWorkspace(summary.cwd, wslWindowsPaths)) return
        const preset = getAgentPreset(summary)
        if (!preset || (preset !== LEGACY_WSL_PRESET_ID && !referenceVariants.has(preset))) return
        return { cwd: summary.cwd, preset }
      },
    })
    scope.on('internal/status', menu.sync)
    scope.effect(() => {
      menu.sync()
      return menu.dispose
    }, 'dsh-wsl-workspace: WSL skill menu')
  })

  // File-reference path translation (issue #49).
  // A WSL session's file references carry absolute LINUX paths, and the host
  // resolves such a path with `node:path.resolve(cwd, path)` — where a POSIX
  // absolute path is root-relative, so `/mnt/d/x` lands on the workspace drive
  // (`D:\mnt\d\x`) and an in-distribution path under the cwd share's root.
  // Neither names the file the model meant, so the document pane reports
  // `error.notFound` (or EPERM, for the drvfs mount 9P cannot serve).
  //
  // The host plane offers this plugin no hook: `fs` and the `workspaceFiles`
  // endpoint belong to other plugins, and cordis refuses a second `provide` for
  // a name another fiber owns. The Sidebar's navigation controller is the one
  // entry every reference surface goes through — the conversation's file links,
  // a tool row's line reference and the Files panel's rows alike — so the
  // address is translated there, which fixes both the tab's content and the
  // metadata read under the same address.
  ctx.inject(['sidebarRight'], (scope: ClientContext) => {
    scope.effect(() => {
      const controller = scope.get('sidebarRight') as unknown as WslSidebarNavigationFace | undefined
      const openResource = controller?.openResource
      const openResourceIn = controller?.openResourceIn
      // A release whose controller has a different shape is left untouched: a
      // partial patch would be worse than none. The no-op keeps this effect's
      // return type a disposer on both paths.
      if (controller === undefined || typeof openResource !== 'function' || typeof openResourceIn !== 'function') {
        return () => {}
      }
      const sessionOf = (sessionId: string): ReferenceSession | undefined => {
        const summary = sessions.list.getSnapshot().byId[sessionId]
        if (summary === undefined) return undefined
        const cwd = summary.cwd
        if (cwd === undefined || cwd === '') return undefined
        // This is a Linux-reference -> Windows-host boundary, not a rule for
        // native POSIX workspaces that happen to carry a similarly named mode.
        if (!isWslUnc(cwd) && canonicalWindowsPath(cwd) === null) return undefined
        // Workspace registration controls auto-binding, not execution semantics.
        // Read the SOURCE session's selected world from the host projection (or
        // legacy field), and require a healthy roster variant rather than just
        // a name prefix. Keep the existing unknown-preset fallback ONLY for a
        // registered/UNC workspace; a plain Windows cwd supplies no WSL evidence.
        const preset = getAgentPreset(summary)
        // The roster decides when it is known; while a generation is still running an empty variant
        // set is not evidence of a native session (see `referenceSourceWorld`).
        if (referenceSourceWorld({
          preset,
          rosterReady: referenceRosterReady,
          variants: referenceVariants,
          legacyPresetId: LEGACY_WSL_PRESET_ID,
          registered: isWslWorkspace(cwd, wslWindowsPaths),
        }) === 'native') return undefined
        return { cwd, distro: distroOfWorkspace(cwd, driveDistros) }
      }
      return mountReferenceNavigation(controller, sessionOf, async (sessionId, lifetime) => {
        let pendingStage = ''
        const before = await waitForReferenceReady<{ cwd: string; preset: string } | null>(() => {
          const summary = sessions.list.getSnapshot().byId[sessionId]
          const cwd = summary?.cwd
          const preset = summary === undefined ? undefined : getAgentPreset(summary)
          const stage = !cwd ? 'summary-pending' : preset === undefined ? 'mode-pending'
            : !referenceRosterReady ? 'roster-pending' : 'summary-ready'
          if (stage !== pendingStage) {
            pendingStage = stage
            traceReference({ sourceSessionId: sessionId, stage,
              ...(cwd === undefined ? {} : { cwd }), ...(preset === undefined ? {} : { preset }) })
          }
          if (!cwd || preset === undefined) return undefined
          if (!isWslUnc(cwd) && canonicalWindowsPath(cwd) === null) return null
          // Same predicate as `sessionOf`, so the click and the lookup cannot disagree — and an
          // unready roster neither demotes a WSL session nor makes the click wait for generation.
          const world = referenceSourceWorld({
            preset,
            rosterReady: referenceRosterReady,
            variants: referenceVariants,
            legacyPresetId: LEGACY_WSL_PRESET_ID,
            registered: isWslWorkspace(cwd, wslWindowsPaths),
          })
          if (world === 'native') return null
          return { cwd, preset }
        }, listener => {
          const unsubscribe = sessions.list.subscribe(listener)
          referenceInputs.add(listener)
          return () => { unsubscribe(); referenceInputs.delete(listener) }
        }, AbortSignal.any([lifetime, AbortSignal.timeout(30_000)]))
        if (before === null) {
          traceReference({ sourceSessionId: sessionId, stage: 'native-session' })
          return undefined
        }
        const { cwd, preset } = before
        traceReference({ sourceSessionId: sessionId, stage: 'binding-request' })
        let binding
        try { binding = await referenceSessionApi(sessionId, lifetime) } catch (error) {
          if (!(error instanceof Error) || !error.message.includes('unknown method')) throw error
          // The old Host has no readiness contract. Its known workspace rule is
          // retained, but an unknown internal path must never reach Windows raw.
          traceReference({ sourceSessionId: sessionId, stage: 'legacy-host' })
        }
        const after = sessions.list.getSnapshot().byId[sessionId]
        if (after?.cwd !== cwd || getAgentPreset(after) !== preset) throw new Error('source-session-changed')
        const session = sessionOf(sessionId)
        if (session === undefined) throw new Error('source-session-changed')
        const coordinate = referenceCoordinate({ binding, workspaceDistro: session.distro })
        if (coordinate.kind === 'refuse') {
          traceReference({ sourceSessionId: sessionId, stage: coordinate.stage })
          throw new Error('source-distribution-not-ready')
        }
        traceReference({ sourceSessionId: sessionId, stage: coordinate.stage, distro: coordinate.distro })
        const distro = coordinate.distro
        if (typeof distro !== 'string' || !distro || distro === '.' || distro === '..' || /[\\/\x00-\x1f]/.test(distro)) {
          traceReference({ sourceSessionId: sessionId, stage: 'binding-invalid' })
          throw new Error('source-distribution-invalid')
        }
        traceReference({ sourceSessionId: sessionId, stage: 'binding-ready', distro })
        return { ...session, distro }
      }, () => {
        raiseWslNotice('error', t('reference.failed'), t('reference.retry'))
      })
    }, 'dsh-wsl-workspace: file-reference path translation')
  })
}
