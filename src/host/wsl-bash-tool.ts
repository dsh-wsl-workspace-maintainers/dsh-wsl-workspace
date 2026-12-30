/**
 * The WSL world's `bash` tool, backed by a pipe-driven persistent shell.
 *
 * The model-facing contract is deliberately the host one-shot tool's: same `bash` name, same
 * `command`/`description`/`workdir`/`timeoutMs` parameters, same `{kind:'foreground', …}` output and
 * the same marker text (`[exit code: N]`, `[timed out after Nms]`, `[killed by signal: X]`). That is
 * not cosmetic. The session trace renders a call by tool name, and a `bash` call whose arguments
 * carry no `description` is classified as the persistent-shell variant and takes a different
 * rendering path — so matching the shape is what makes this tool indistinguishable from the one it
 * replaces.
 *
 * What differs is everything under the call. The host's persistent tool asks a terminal emulator
 * whether a sentinel line appeared, and issue #51 is what happens when the shell repaints that
 * line: three calls hung 303.8 s each in one real Desktop session before the host wiped the shell.
 * This tool asks a pipe for a record carrying this call's nonce.
 *
 * @module dsh-wsl-workspace/host/wsl-bash-tool
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { randomUUID } from 'node:crypto'

import { isValidWslUsername, joinUnc, parseWslUnc, windowsToMntPath } from '../shared/paths.ts'
import { getWindowsWorkspace, getWorkspaceUsername } from '../shared/wsl-credentials.ts'
import { defaultDistroSync } from '../shared/wsl.ts'
import { observeReferenceDistro, ownsReferenceWorld } from '../shared/reference-world.ts'
import { bridgeEnv } from '../shared/wsl-env.ts'
import { STDIN_CAP_BYTES, stdinRefusal } from '../shared/wsl-stdin.ts'
import { SESSION_ARGV } from './wsl-bash-protocol.ts'
import { WslBashSession, type WslBashRun, type WslBashSessionSpec, type WslBashSpawnHost } from './wsl-bash-session.ts'
import { startBackgroundJob } from './wsl-jobs.ts'
import { sessionDirectory } from '../shared/session-directory.ts'
import { retryNote, starveNote } from './wsl-bash-starve.ts'
import { normaliseTtyOutput, wrapForTty } from './wsl-bash-tty.ts'

/** The tool name — the same one the host's tools register, so only one may be mounted. */
export const TOOL_NAME = 'bash'

/** Plugin config. */
export interface Config {
  /** Default per-call deadline in milliseconds. */
  timeoutMs?: number
  /** Ceiling a call may ask for. */
  maxTimeoutMs?: number
  /** Per-stream cap before the tail is kept and `truncated` is set. */
  maxOutputBytes?: number
  /** SIGTERM→SIGKILL grace for the child. */
  graceMs?: number
  /** How long the shell may take to come up, including its bootstrap. */
  bootTimeoutMs?: number
  /** Distribution; empty means resolve from the session path, then `DSH_WSL_DISTRO`, then default. */
  distro?: string
  /** Linux user; empty means the stored workspace user, then `DSH_WSL_USER`, then the default. */
  username?: string
}

/**
 * The defaults as data as well as schema fields: a world row mounted without a `config:` block gets
 * an undefined config, and schemastery's defaults are not applied on that path.
 */
const DEFAULTS: Required<Pick<Config, 'timeoutMs' | 'maxTimeoutMs' | 'maxOutputBytes' | 'graceMs' | 'bootTimeoutMs'>> = {
  timeoutMs: 120_000,
  maxTimeoutMs: 600_000,
  maxOutputBytes: 256 * 1024,
  graceMs: 3_000,
  bootTimeoutMs: 20_000,
}

export const Config: z<Config> = z.object({
  timeoutMs: z.number().default(DEFAULTS.timeoutMs),
  maxTimeoutMs: z.number().default(DEFAULTS.maxTimeoutMs),
  maxOutputBytes: z.number().default(DEFAULTS.maxOutputBytes),
  graceMs: z.number().default(DEFAULTS.graceMs),
  bootTimeoutMs: z.number().default(DEFAULTS.bootTimeoutMs),
  distro: z.string().default(''),
  username: z.string().default(''),
})

/** A config with every numeric knob resolved; empty strings mean "not set". */
type ResolvedConfig = typeof DEFAULTS & Config

/** The defaults as a resolved config, for callers that build a spec before a plugin row exists. */
export const PROBE_CONFIG: ResolvedConfig = { ...DEFAULTS }

/**
 * Declared for readers and for a host that mounts the module object. The host's loader
 * (`cordis-plugin-loader`, `unwrapExports`) hands cordis `exports.default` — this module's bare
 * `apply` — so neither `inject` nor `Config` reaches the fiber, and `ctx.subprocess` then throws
 * `cannot get property "subprocess" without inject`. The code below therefore resolves the seam with
 * `ctx.get('subprocess')`, which bypasses the inject requirement, as the rest of this plugin does.
 */
export const inject = ['subprocess']

/** The tool-execution face this tool reads. */
interface ToolExecution {
  callId?: string
  agent?: { id?: string; session?: { id?: string; header?: { cwd?: string } } }
  signal?: AbortSignal
}

/** The arguments the model may pass. */
interface BashArgs {
  command: string
  description?: string
  workdir?: string
  timeoutMs?: number
  tty?: boolean
  run_in_background?: boolean
  stdin?: string
}

/**
 * The ceiling on one call's `stdin`, and the refusal it earns when exceeded, both live in
 * `src/shared/wsl-stdin.ts` — see the note there for why a test must not need this module.
 */

/** Environment facts that must reach the distribution. */
const BRIDGED_KEYS = ['DSH_HOME', 'DSH_SESSION_ID', 'DSH_SHELL', 'DSH_WSL_DISTRO', 'DSH_WSL_USER', 'DSH_WSL_SESSION', 'NO_COLOR', 'TERM', 'PAGER', 'GIT_PAGER']

/** Model-friendly overrides, matching the one-shot executor's set. */
const ENV_OVERRIDES: Record<string, string> = {
  NO_COLOR: '1',
  TERM: 'dumb',
  PAGER: 'cat',
  GIT_PAGER: 'cat',
}

/** The Linux form of a session path: UNC, absolute Linux, or a Windows drive path. */
function linuxOf(path: string | undefined): string | undefined {
  if (path === undefined || path === '') return undefined
  const unc = parseWslUnc(path)
  if (unc !== null) return unc.linuxPath
  if (path.startsWith('/')) return path
  return windowsToMntPath(path) ?? undefined
}

/**
 * The Linux directory a call runs in.
 *
 * A relative `workdir` is joined onto the session's own directory, which is what the host's one-shot
 * tool does (`dsh-tool-bash`'s `resolveWorkdir`); measured there, `workdir: "docs"` becomes
 * `/home/<session-user>/docs` and the `cd` fails with bash's own `No such file or directory`. Translating it
 * to nothing instead would run the command somewhere the model did not ask for, silently.
 *
 * @param args - the model's arguments.
 * @param checkout - the directory selected by the host for this call.
 * @returns the path for the call's `cd`, or undefined to let the session stay where it is.
 */
function resolveCwd(args: BashArgs, checkout: string | undefined): string | undefined {
  if (args.workdir === undefined || args.workdir === '') return undefined
  if (args.workdir.startsWith('/') || parseWslUnc(args.workdir) !== null) return linuxOf(args.workdir)
  const base = linuxOf(checkout)
  if (base === undefined) return linuxOf(args.workdir)
  return `${base.replace(/\/+$/, '')}/${args.workdir.replace(/^\.?\/+/, '')}`
}

/**
 * The distribution a call runs in: config, then the session path, then `DSH_WSL_USER`-style facts,
 * then the host default — the same order the one-shot executor uses.
 */
function resolveDistro(config: ResolvedConfig, headerCwd: string | undefined): string {
  if (config.distro !== undefined && config.distro !== '') return config.distro
  const unc = headerCwd === undefined ? null : parseWslUnc(headerCwd)
  if (unc !== null) return unc.distro
  if (headerCwd && windowsToMntPath(headerCwd)) {
    const registered = getWindowsWorkspace(headerCwd)?.distro
    if (registered) return registered
  }
  const fromEnv = process.env.DSH_WSL_DISTRO
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  return defaultDistroSync() ?? ''
}

/**
 * The Linux user a call runs as.
 *
 * The chain is the one `src/shell.ts` resolves, in the same order, so the persistent tier and
 * the one-shot fallback agree about who a workspace runs as: the session's own fact
 * (`DSH_WSL_USER`, contributed by the host half), then the workspace's stored username, then
 * the configured one. The stored step was missing here: the store is keyed by the workspace
 * path, the one-shot executor reads it, the dialog writes it — and a WSL workspace configured
 * for a user other than the distribution's default silently ran as that default instead.
 * @param config - the resolved plugin configuration.
 * @param headerCwd - the session's workspace path, when it has one.
 * @returns the username, or undefined for the distribution default user.
 */
function resolveUser(config: ResolvedConfig, headerCwd: string | undefined): string | undefined {
  const unc = headerCwd === undefined ? null : parseWslUnc(headerCwd)
  const stored = unc !== null
    ? getWorkspaceUsername(joinUnc(unc.distro, unc.linuxPath))
    : headerCwd !== undefined && /^[A-Za-z]:[\\/]/.test(headerCwd) ? getWindowsWorkspace(headerCwd)?.username : undefined
  const candidates = [process.env.DSH_WSL_USER, stored, config.username]
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== '' && isValidWslUsername(candidate)) return candidate
  }
  return undefined
}

/**
 * The host's abort shape. `dsh-tool-bash` throws `toolAborted()` on a caller cancel — a
 * `HarnessError` reading `tool call aborted` with `name` set to `AbortError` — and the trace renders
 * that as a cancelled call. Returning a result instead would put `[exit code: 1]` on a command the
 * user stopped, which reads as if their command had failed.
 */
function toolAborted(): Error {
  const error = new Error('tool call aborted')
  error.name = 'AbortError'
  return error
}

/**
 * Render one finished run the way the host's tool does, so the trace text is the same shape.
 *
 * The host's own truncation sentence is `[output truncated; full output: <path>]`
 * (`dsh-tool-bash/lib/index.js:137`), copied here verbatim because a model that has learned it in one
 * world should not have to learn a second one. Anything the session did that the model could not
 * otherwise see — a restart, a skipped section, a reaped process — is appended as its own bracketed
 * line rather than left in a log the user of Desktop cannot read.
 */
/**
 * Say which of the two paths in one answer holds the whole stream.
 *
 * The host appends its own `(Omitted … bytes. Full formatted result stored at: …)` sentence beside
 * ours, and the file that sentence names holds a *formatted excerpt*: measured 2026-10-09 on
 * `seq 1 250000`, it kept 74 890 of the 250 000 lines while our spill held all of them, and the model
 * read the excerpt first and reported that count. Both arms carry the note, because the host's excerpt
 * sits beside whichever sentence appears — and `#79` put a path in the body for stderr too.
 */
const SPILL_PATH_NOTE = '[the path above holds the whole stream; if this answer also names a "formatted result" path, that one is the host\'s excerpt and can hold fewer lines]'

function renderRun(value: ForegroundOutput): { type: 'text'; text: string }[] {
  let body = value.stdout.text
  if (value.stdout.truncated && value.stdout.spillPath !== undefined) {
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[output truncated; full output: ${value.stdout.spillPath}]`
    body += '\n' + SPILL_PATH_NOTE
  }
  if (value.stderr.text.length > 0) {
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr]\n${value.stderr.text}`
  }
  // The stderr arm of the same sentence stdout gets above, and outside the `text` guard: what the
  // model has to be able to find is the file, which exists even when the retained window is empty.
  // Without this a model whose command wrote 1.29 MB to fd 2 read ~400 kB of it with nothing saying
  // the rest existed, and the file holding the rest was never named. Measured 2026-10-11:
  // `seq 1 200000 >&2` came back `truncated: false` with a spill file beside it, because the session
  // reported `stderrTruncated` as a constant.
  if (value.stderr.truncated && value.stderr.spillPath !== undefined) {
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr truncated; full output: ${value.stderr.spillPath}]`
    body += '\n' + SPILL_PATH_NOTE
  }
  if (body.length === 0) body = '(no output)'
  const markers: string[] = []
  if (value.timedOut) markers.push(`[timed out after ${value.timeoutMs}ms]`)
  if (value.signal !== null) markers.push(`[killed by signal: ${value.signal}]`)
  else if (value.exitCode !== null && value.exitCode !== 0) markers.push(`[exit code: ${value.exitCode}]`)
  markers.push(...value.notes)
  if (markers.length === 0) return [{ type: 'text', text: body }]
  if (!body.endsWith('\n')) body += '\n'
  return [{ type: 'text', text: body + markers.join('\n') }]
}

/** The `foreground` arm of the host tool's output union. */
interface ForegroundOutput {
  kind: 'foreground'
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  aborted: boolean
  timeoutMs: number
  stdout: { text: string; truncated: boolean; spillPath?: string }
  stderr: { text: string; truncated: boolean; spillPath?: string }
  /** What the session did on this call that the model could not otherwise see. */
  notes: string[]
}

/** The `background` arm of the host tool's output union. */
interface BackgroundOutput {
  kind: 'background'
  jobId: string
}

/**
 * How many times each exact command has been attempted since this shell started, per session. A
 * `WeakMap` on the session object so a rebuild — which *is* a change in the environment — starts a
 * clean count, and so nothing outlives the shell it describes.
 */
const attempts = new WeakMap<WslBashSession, Map<string, number>>()

/** Shape a session run into the host's result contract. */
function toForeground(run: WslBashRun, timeoutMs: number, escalated: boolean, before: string[] = [],
  repeats = 0): ForegroundOutput {
  const killed = run.exitCode < 0
  // Whatever the session did that the model cannot see goes first, because it changes how to read the
  // body: a command that was stopped and run again answers differently from one that ran once.
  const notes: string[] = [...before]
  if (run.starved !== undefined) {
    notes.push(starveNote(run.starved, run.starvedAtMs ?? timeoutMs, run.starvedViaRoot === true, run.starvedShellInterrupt === true))
  }
  if (run.timedOut) {
    // The check that would have caught a keyboard wait did not run here. Said out loud, because the
    // alternative is a deadline reached with no reason attached — and a reader would conclude the wait
    // had been examined and found to be normal.
    if (run.starveProbeBroken === true) {
      notes.push('[the check for a command waiting on a keyboard could not run in this distribution — its `/proc` walk did not answer — so nothing was stopped early: if this command was waiting for input, pass `tty: true`, run it in a `wsl_terminal` session, or ask a person to run it in the right sidebar\'s terminal tab]')
    }
    // Only say a restart happened when the session says it did — measured, not assumed, by the cell
    // that times out an escalated `sleep`.
    if (run.restarted) {
      notes.push('[the shell was restarted to recover; for work that outlives one call pass run_in_background: true, or use bash_background]')
    }
    else {
      notes.push('[the call reached its deadline; for work that outlives one call pass run_in_background: true, or use bash_background]')
    }
    // The reading ran, saw processes, and none of them matched a terminal wait. Print what it read and
    // which fields it read it from: on a kernel that exposes the wait this line carries the sleep
    // location and the foreground job (`w=wait_woken 1tty fg`); on the WSL1 runner (CI frame
    // 37494104075) `wchan` and `syscall` both come back empty for every process, asleep or running, and
    // the line says `w=not-reported` instead.
    // Without the fields named, either shape reads as though the wait had been examined and found
    // ordinary — which is the one claim this layer must not make about a kernel it cannot read.
    if (run.starveSaw !== undefined) {
      notes.push('[the check for a command waiting on a keyboard looked and read '
        + `(/proc/<pid>/wchan, /proc/<pid>/syscall, its fd table): ${run.starveSaw}]`)
    }
  }
  // The command asked for the shell to end — `… ; exit 3`, a `set -e` body, a script that finishes with
  // `exit`. That is not a cancelled call, and the reply a cancellation produces (`Error: tool call
  // aborted`, no streams) is the one answer that tells the model nothing about what its own command did.
  // Measured on the installed 0.7.7 build: this shape came back with nothing, and the evidence that the
  // shell had been rebuilt arrived on the *next* call, where it reads as that call's own event.
  if (run.shellExited) {
    notes.push('[this command ended the session shell itself (bash left with the code reported here), so it was run once more after the shell was rebuilt: anything it did before ending has been done twice, and this answer is from that second run. A command that must exit non-zero without ending its shell should wrap itself in its own `bash -c` body, or use `wsl_terminal`]')
  }
  if (run.restarted) {
    notes.push(run.skipped === undefined || run.skipped.length === 0
      ? '[the shell was restarted and its directory, exported variables, options and aliases were replayed]'
      : `[the shell was restarted; not restored: ${run.skipped.join(', ')}]`)
  }
  if (run.reaped !== undefined && run.reaped > 0) {
    notes.push(`[${run.reaped} detached process${run.reaped === 1 ? '' : 'es'} from the previous shell ${run.reaped === 1 ? 'was' : 'were'} stopped]`)
  }
  // `sudo` reaches its password prompt now (the call is given a pseudo-terminal), but there is nobody
  // on the other end to type into it, and sudo's own words do not say what the caller can do about it.
  // Searched across both streams on purpose: a pseudo-terminal folds the command's stderr into its
  // stdout, so a check on `run.stderr` alone was measured never matching a real `sudo true`.
  if (escalated && run.exitCode !== 0 && /sudo: (a password is required|no password was provided)/.test(`${run.stdout}\n${run.stderr}`)) {
    // The first way out is the one a person can take immediately: the product has interactive terminal
    // tabs in the right sidebar (`dsh-client-ui-sidebar-terminal`), which run the host's own PTY and are
    // not this shell — a human there can type the password. The agent's own door is named second, with
    // the fact that makes it usable at all (the password has to come from the user), and making the
    // session user passwordless is the third — the one that removes the prompt instead of answering it.
    notes.push('[sudo asked for a password and this shell has nobody to type it: a person can run this once in the right sidebar\'s terminal tab; an agent-side answer is `wsl_terminal` (open a terminal, type the password the user gives you there — never guess one); or give the session user NOPASSWD in sudoers (or start the session as root with DSH_WSL_USER) so the agent can run it alone]')
  }
  // The attribution line. An escalated call that did not succeed, and is not explained above, says so
  // itself: one line naming the layer and the comparison that settles it, so a failure nobody predicted
  // is traced to the pseudo-terminal or ruled out in one call — instead of a person reading a shell
  // transcript wondering whether the shell is what broke.
  if (escalated && (run.exitCode !== 0 || run.timedOut)
    && !notes.some(note => /password|keyboard|terminal/.test(note))) {
    notes.push('[this call ran on a pseudo-terminal (`script -qec`, one stream): re-run the same command with `tty: false` to rule this layer out before looking anywhere else]')
  }
  // The loop brake, deliberately not a refusal. A command that has now failed twice with the same
  // bytes in the same shell is not going to answer differently on the third try, and the expensive
  // thing here is the model spending another turn finding that out — but the tool cannot tell "the
  // environment is stuck" from "the third attempt is the one that fixes it" (`npm test` after an
  // install is the ordinary case), so it says the repetition out loud and runs the command anyway.
  if (repeats >= 2 && (run.exitCode !== 0 || run.timedOut)) {
    notes.push(`[this exact command has failed ${repeats} times in this shell with nothing succeeding in it since: it will answer the same way — change the command (a non-interactive flag, a different tool, an absolute path) or stop and report that it cannot be done here]`)
  }
  return {
    kind: 'foreground',
    exitCode: killed ? null : run.exitCode,
    signal: null,
    timedOut: run.timedOut,
    aborted: run.aborted,
    timeoutMs,
    stdout: {
      text: escalated ? normaliseTtyOutput(run.stdout) : run.stdout,
      truncated: run.truncated,
      ...(run.stdoutSpillPath === undefined ? {} : { spillPath: run.stdoutSpillPath }),
    },
    stderr: {
      text: escalated ? normaliseTtyOutput(run.stderr) : run.stderr,
      truncated: run.stderrTruncated,
      ...(run.stderrSpillPath === undefined ? {} : { spillPath: run.stderrSpillPath }),
    },
    notes,
  }
}

const STREAM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: true,
  properties: {
    text: { type: 'string', required: true },
    truncated: { type: 'boolean', required: true },
    spillPath: { type: 'string' },
  },
} as const

/**
 * The session spec for one workspace path: which distribution and user, and the child's argv.
 *
 * Exported because the boot-time mount decision has to build exactly the session the tool will
 * later build — probing a different argv than the one that ships is how a readiness check can pass
 * a world that then fails every call.
 *
 * @param config - the resolved plugin configuration.
 * @param headerCwd - the session's workspace path, UNC or Linux.
 * @param sessionId - the shell owner.
 * @param checkout - the current checkout, with the account still selected by the original workspace.
 * @returns the spec, or undefined when no distribution could be resolved.
 */
export function buildSessionSpec(config: ResolvedConfig, headerCwd: string | undefined, sessionId?: string,
  checkout = headerCwd): WslBashSessionSpec | undefined {
  const distro = resolveDistro(config, headerCwd)
  if (distro === '') return undefined
  const user = resolveUser(config, headerCwd)
  const linuxCwd = linuxOf(checkout)
  // One token per session, carried by every process the shell starts. It is what lets a rebuild stop
  // the children that detached themselves from the shell without touching a process the user owns.
  const sessionToken = randomUUID()
  const prefix = ['wsl.exe', '-d', distro, ...(user === undefined ? [] : ['-u', user])]
  return {
    argv: [...prefix, ...(linuxCwd === undefined ? [] : ['--cd', linuxCwd]), '-e', 'bash', ...SESSION_ARGV],
    // The reaper runs a script of its own, so it gets the same distribution and user without the
    // session's working directory: it is not running the user's command.
    reaperArgv: [...prefix, '-e', 'bash', '-c'],
    // The witness: the same probe, run as the distribution's root, for a process that hides its own
    // `/proc` entries (`sudo` clears its dumpable flag). It is what turns an unconfirmable wait into a
    // reading, so the tool never has to wait out a long silence to be sure — and when root is not
    // available here the probe simply does not answer, which the session records.
    witnessArgv: ['wsl.exe', '-d', distro, '-u', 'root', '-e', 'bash', '-c'],
    // The child never starts inside the UNC share: spawning with a UNC cwd is a documented
    // Node/Windows edge, and `wsl.exe --cd` already decides the Linux side.
    cwd: process.env.SystemRoot ?? 'C:\\Windows',
    env: bridgeEnv(
      {
        ...ENV_OVERRIDES,
        // Parity with the host's own persistent shell: @deepseek-ai/dsh-terminal-bash
        // sets both facts in every PTY child's environment, so a shell that cannot say
        // which session owns it is not the shell the host contracts for.
        DSH_SHELL: '1',
        ...(sessionId === undefined || sessionId === '' ? {} : { DSH_SESSION_ID: sessionId }),
        DSH_WSL_DISTRO: distro,
        DSH_WSL_SESSION: sessionToken,
        ...(user === undefined ? {} : { DSH_WSL_USER: user }),
      },
      BRIDGED_KEYS,
    ),
    graceMs: config.graceMs,
    bootTimeoutMs: config.bootTimeoutMs,
    maxOutputBytes: config.maxOutputBytes,
    sessionToken,
  }
}

/**
 * Mount the tool.
 * @param ctx - the host context, providing `subprocess` and the tools registry.
 * @param config - plugin configuration; a row without a `config:` block mounts with none.
 */
export function apply(ctx: Context, config?: Config): void {
  const resolved: ResolvedConfig = { ...DEFAULTS, ...config === undefined ? {} : config }
  const tools = ctx.get('tools') as unknown as { register?: (tool: unknown) => (() => void) | void } | undefined
  if (tools?.register === undefined) return
  const initialize = (agent: { session: { id: string; header: { cwd?: string } } }): undefined => {
    if (!ownsReferenceWorld(ctx, agent)) return undefined
    const distro = resolveDistro(resolved, agent.session.header.cwd)
    if (distro !== '') observeReferenceDistro(distro, agent.session.id, 'bash-world-ready')
    return undefined
  }
  ctx.on?.('agent/created', ({ agent }) => initialize(agent))
  ctx.on?.('agent-preset/selected', sessionId => {
    const agent = ctx.get('agents')?.get(sessionId)
    if (agent !== undefined) initialize(agent)
  })
  // The host's own log is the other half of attribution: a line here is what someone reading the
  // backend's output (or a crash log) finds without reopening a session. Optional by design — an
  // older host without the service must not lose the call over a log line.
  const logging = ctx.get('logger') as { debug?: (message: string, ...fields: unknown[]) => void } | undefined

  // `ctx.get` rather than `ctx.subprocess`, even though `inject` names the service: the host's
  // loader passes `exports.default ?? exports` to `ctx.plugin`, so a module-level `inject` never
  // reaches the fiber and every property access the tool made threw
  // `cannot get property "subprocess" without inject`. It passed 13/13 in a driver that mounted the
  // module object directly, and failed every call in Desktop.
  const spawnHost = (): WslBashSpawnHost => {
    const subprocess = ctx.get('subprocess') as unknown as WslBashSpawnHost['subprocess'] | undefined
    if (subprocess === undefined || typeof subprocess.spawn !== 'function') {
      throw new Error('wsl-bash: this host exposes no subprocess service to start a shell with')
    }
    return { subprocess }
  }

  const sessions = new Map<string, WslBashSession>()
  const checkouts = new WeakMap<WslBashSession, string | undefined>()
  const cleanup = () => {
    for (const session of sessions.values()) void session.dispose()
    sessions.clear()
  }
  ctx.effect?.(() => cleanup)

  const tool = defineTool({
    name: TOOL_NAME,
    description: 'Run a bash command inside this WSL distribution. The shell is persistent: `cd`, exported variables, activated virtualenvs, aliases and shell functions survive between calls, so use absolute paths or an explicit `cd` when a call must not depend on where the last one left off. A command that reads from stdin is given /dev/null unless the call passes `stdin`. A command that instead reaches for the keyboard (`sudo`, `ssh`, an editor, a database client asking for a password) is caught by watching the process rather than guessed from its name: when a call goes silent with nothing running, the tool stops it and runs it again on a pseudo-terminal of its own inside the same call, so the body is the program\'s own complaint about having no terminal. A live display (`top`, `htop`) exits on its own without a terminal, so ask for `top -bn1` unless you pass `tty: true`. For work that must outlive one call pass `run_in_background: true` — it starts a tracked job (`job_output` to read, `job_kill` to stop) in a separate process, so it does not see this shell\'s `cd` or `export`. Nothing in this shell can be typed into, so a prompt there is unanswerable here by design: the second attempt is where the program gets to say what it wanted, and an answer has a door of its own — `wsl_terminal` opens an interactive terminal this agent can type into (ask the user for a password; never guess one), while a person can run the same command in the right sidebar\'s terminal tab, which has a keyboard attached.',
    parameters: {
      command: { type: 'string', required: true, description: 'The bash command to run.' },
      description: {
        type: 'string',
        required: true,
        description: 'A short, user-facing description of what this command does.',
      },
      workdir: {
        type: 'string',
        description: 'Working directory for this call. Defaults to the session workspace; a relative path resolves against it.',
      },
      timeoutMs: { type: 'number', description: 'Per-call deadline in milliseconds, for a long build or install. A call that is caught waiting for keyboard input is stopped and re-run on a terminal inside the same deadline, so a longer deadline never means a longer silent wait for a prompt.' },
      tty: {
        type: 'boolean',
        description: 'Run the command on a pseudo-terminal from the start. Set true when a terminal is what the command needs (a pager whose drawing matters, a program that refuses to run without a tty). Set false to keep the ordinary pipe even if the command goes quiet waiting for input — that vetoes the automatic re-run. Left out, the tool decides by watching the process instead of its name.',
      },
      run_in_background: {
        type: 'boolean',
        description: 'Run in the background and return a job id immediately (collect with job_output, stop with job_kill). No timeout applies, and the job runs in its own process rather than in this shell.',
      },
      stdin: {
        type: 'string',
        description: `Text to feed the command\'s standard input (up to ${STDIN_CAP_BYTES} bytes; larger input is refused by name, never truncated — write it to a file and redirect instead). Without it a command that reads stdin gets end-of-file, which is why a program that reaches for the keyboard is handled by \`tty\` and by \`wsl_terminal\` instead.`,
      },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string', required: true, const: 'foreground' },
              exitCode: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
              signal: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
              timedOut: { type: 'boolean', required: true },
              aborted: { type: 'boolean', required: true },
              timeoutMs: { type: 'number', required: true },
              stdout: STREAM_SCHEMA,
              stderr: STREAM_SCHEMA,
              notes: { type: 'array', items: { type: 'string' } },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string', required: true, const: 'background' },
              jobId: { type: 'string', required: true },
            },
          },
        ],
      },
      render: (_args: unknown, value: ForegroundOutput | BackgroundOutput) =>
        value.kind === 'background'
          ? [{ type: 'text', text: `started background job ${value.jobId}` }]
          : renderRun(value),
    },
    presentCall: (args: BashArgs) => ({ card: 'terminal', title: args.command }),
    async execute(args: BashArgs, exec: ToolExecution) {
      const headerCwd = exec.agent?.session?.header?.cwd
      const ownerKey = exec.agent?.id ?? exec.agent?.session?.id ?? 'default'
      const overCap = stdinRefusal(args.stdin)
      if (overCap !== undefined) throw new Error(overCap)
      // `run_in_background` goes to the jobs producer — the same one `bash_background` uses, so there
      // is one registration of a background bash and one shape of job for `job_list` to read. It is
      // not the persistent shell's process, which is what the tool description says.
      if (args.run_in_background === true) {
        return {
          kind: 'background' as const,
          ...startBackgroundJob(ctx, {
            command: args.command,
            ...(args.workdir === undefined ? {} : { workdir: args.workdir }),
            ...(args.stdin === undefined ? {} : { stdin: args.stdin }),
          }, exec as unknown as Parameters<typeof startBackgroundJob>[2]),
        }
      }
      // The session's deadline helper treats nonpositive values as an internal
      // no-timer sentinel. A foreground tool call must not expose that sentinel.
      const requestedTimeout = args.timeoutMs
      if (requestedTimeout !== undefined && (!Number.isFinite(requestedTimeout) || requestedTimeout <= 0)) {
        throw new Error('timeoutMs must be a positive finite number')
      }
      const timeoutMs = Math.min(requestedTimeout ?? resolved.timeoutMs, resolved.maxTimeoutMs)
      // Whether this call runs on a terminal is decided by what the process *does*, not by what its
      // name looks like: it goes down the pipe, and if the session's watchdog catches it asleep in a
      // terminal read, the same call runs it once more on a pseudo-terminal. `tty` is the caller's
      // override in both directions — `true` asks for the terminal up front, `false` vetoes the retry.
      const vetoTty = args.tty === false
      let escalated = args.tty === true
      // The working directory wraps outside `script`, so the pseudo-terminal inherits the directory the
      // call asked for.
      const checkout = sessionDirectory(ctx, exec.agent?.session)
      const workdir = args.workdir === undefined ? undefined : resolveCwd(args, checkout)
      const wrap = (payload: string): string =>
        (workdir === undefined ? payload : `cd -- '${workdir.replaceAll("'", "'\\''")}' && { ${payload}\n}`)
      let command = wrap(escalated ? wrapForTty(args.command) : args.command)

      let session = sessions.get(ownerKey)
      // Keep shell state within a checkout. A replay from the preceding shell
      // would also restore its old PWD, overriding the host's move.
      if (session && checkouts.get(session) !== checkout) {
        sessions.delete(ownerKey)
        void session.dispose()
        session = undefined
      }
      if (session === undefined) {
        const spec = buildSessionSpec(resolved, headerCwd ?? checkout, exec.agent?.session?.id, checkout)
        if (spec === undefined) {
          throw new Error('wsl-bash: no WSL distribution could be resolved for this session')
        }
        observeReferenceDistro(spec.env.DSH_WSL_DISTRO ?? '', exec.agent?.session?.id)
        session = new WslBashSession(spawnHost(), spec)
        checkouts.set(session, checkout)
        sessions.set(ownerKey, session)
        // The shell belongs to the agent that made it, not to the plugin. Without a registration on
        // the agent's own scope, every agent that ever called `bash` leaves a shell — two `wsl.exe` and
        // about 9 MB of Windows working set — alive until the whole world is disposed, which a user
        // with several sessions can see as memory that never comes back. `effect` is cordis's scope
        // hook: the disposer it returns runs when that agent's scope ends.
        const created = session
        const scope = (exec.agent as {
          ctx?: { effect?: (setup: () => (() => void) | void) => unknown }
        } | undefined)?.ctx
        const register = scope?.effect
        if (typeof register === 'function') {
          register(() => () => {
            if (sessions.get(ownerKey) !== created) return
            sessions.delete(ownerKey)
            void created.dispose()
          })
        }
        await session.start().catch((error: unknown) => {
          if (sessions.get(ownerKey) === created) sessions.delete(ownerKey)
          throw error instanceof Error ? error : new Error(String(error))
        })
      }
      const signature = args.command.replace(/\s+/g, ' ').trim()
      let tally = attempts.get(session)
      if (tally === undefined) { tally = new Map<string, number>(); attempts.set(session, tally) }
      const tried = (tally.get(signature) ?? 0) + 1
      tally.set(signature, tried)
      let run = await session.run(command, timeoutMs, exec.signal, escalated, args.stdin)
      // What the session did that the body cannot show, in the order the model has to read it.
      const before: string[] = []
      // The command was caught waiting for a keyboard, so give it what a person at a terminal would: a
      // terminal of its own, in this same call. Its stdin is still `script`'s end-of-file, so what comes
      // back is the program's own complaint instead of a deadline — measured with `sudo`, which answered
      // with its own three lines in 9.4 s of a 25 s call (2026-10-05) after having sat on the pipe for
      // the whole deadline before. `tty: false` vetoes this, because a caller that only wanted the plain
      // pipe must be able to insist on it.
      // `run.restarted` is deliberately not part of this: a starved call whose shell had to be restarted
      // (a builtin that read the terminal blocked the shell itself) still wants the pseudo-terminal
      // retry — the command never did anything but wait.
      if (!escalated && !vetoTty && run.starved !== undefined && !run.aborted) {
        const first = { kind: run.starved, atMs: run.starvedAtMs ?? 0, viaRoot: run.starvedViaRoot === true, shellInterrupted: run.starvedShellInterrupt === true }
        logging?.debug?.(`wsl-bash: stopped a command waiting for input (${first.kind}${first.viaRoot ? ' via the root plane' : ''} at ${first.atMs}ms) and re-running it on a pseudo-terminal`)
        escalated = true
        before.push(retryNote(first.kind, first.atMs, first.viaRoot, first.shellInterrupted))
        command = wrap(wrapForTty(args.command))
        // What the first attempt did to the shell is a fact about this call, not about the attempt it
        // was found in: a builtin that read the terminal blocks the shell itself, so the shell is
        // restarted here, and what that restart could not restore has to reach the note. Measured
        // 2026-10-06: dropped with the first run, the loss went unreported on exactly the path that
        // loses the most.
        const firstRun = run
        const retry = await session.run(command, timeoutMs, exec.signal, true, args.stdin)
        run = { ...retry,
          restarted: retry.restarted || firstRun.restarted,
          skipped: retry.skipped ?? firstRun.skipped }
      }
      if (run.aborted) throw toolAborted()
      // Any success clears every streak: the note's claim is about a shell where nothing has worked
      // since, and `npm install` succeeding between two failing `npm test` calls is exactly the case
      // where that claim would be false.
      if (run.exitCode === 0 && !run.timedOut) tally.clear()
      return toForeground(run, timeoutMs, escalated, before, tried)
    },
  })

  const dispose = tools.register(tool)
  if (typeof dispose === 'function') ctx.effect?.(() => () => { dispose(); cleanup() })
}

export default apply
