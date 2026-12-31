/**
 * The WSL world's `subprocess` capability.
 *
 * The host's providers all execute on the Windows side of the boundary. That is
 * fine for a plain workspace and wrong for this world: a tool that runs `git`,
 * `node` or any other executable against a workspace whose files live inside
 * the distribution gets a Windows process looking at a Linux path — the spawn
 * dies with `ENOENT` (the working directory cannot be opened), or, worse, it
 * succeeds and writes metadata with Windows spellings that the distribution's
 * own tools then refuse to read. Issue #146 is that shape: Windows git creates a
 * worktree whose `.git` says `gitdir: //wsl.localhost/…`, and `git status`
 * inside the distribution answers `fatal: not a git repository`.
 *
 * So the world declares its own runtime: every spawn is `wsl.exe -d <distro>
 * --cd <linux cwd> -- <argv…>`, which makes the executable it runs, the paths it
 * writes and the paths it reads all belong to one realm.
 *
 * What this provider does NOT do is allocate terminals: the world already
 * mounts its own PTY door (`wsl_terminal` → `src/host/wsl-relay.ts`), and a
 * second terminal primitive competing for the same registry would give two
 * answers to "who owns this pty". `spawnTerminal` therefore refuses by name.
 *
 * @module dsh-wsl-workspace/host/wsl-subprocess
 */

import { spawn as spawnChild } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'

import {
  SubprocessRuntime,
  scrubbedParentEnv,
} from '@deepseek-ai/dsh-subprocess'
import type {
  SubprocessCollectedOutputs,
  SubprocessCollect,
  SubprocessHandle,
  SubprocessOutcome,
  SubprocessOutputReader,
  SubprocessSpawnSpec,
  SubprocessStdio,
  SubprocessTerminalEnvironment,
  SubprocessTerminalHandle,
  SubprocessTerminalSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import { Context } from '@deepseek-ai/cordis'

import { hostDirectory, isAbsoluteLinuxPath } from '../shared/paths.ts'
import { workspaceTarget, worktreeUsername } from '../shared/wsl-credentials.ts'
import { defaultDistroSync } from '../shared/wsl.ts'

/** Provider config: the distribution to run in, and where `wsl.exe` lives. */
export interface WslSubprocessConfig {
  /** Distribution for cwds that do not name one (a `/mnt/<drive>` workspace). */
  distro?: string
  /** `wsl.exe` to invoke; the default is resolved from PATH. */
  wslPath?: string
}

/** A byte buffer that keeps only its tail, with offset-based reads over the whole stream. */
export class TailCollector {
  private retained: Buffer = Buffer.alloc(0)
  /** Bytes dropped from the head of the stream so far. */
  private dropped = 0
  private readonly maxBytes: number

  /** @param maxBytes - in-memory cap; 0 keeps nothing and only counts. */
  constructor (maxBytes: number) {
    this.maxBytes = maxBytes
  }

  /** Append one chunk, trimming the head beyond the cap. @param chunk - bytes read. */
  push (chunk: Buffer): void {
    this.retained = this.retained.length === 0 ? chunk : Buffer.concat([this.retained, chunk])
    if (this.retained.length > this.maxBytes) {
      const excess = this.retained.length - this.maxBytes
      this.retained = this.retained.subarray(excess)
      this.dropped += excess
    }
  }

  /** Total bytes ever seen. @returns the whole-stream length. */
  get length (): number {
    return this.dropped + this.retained.length
  }

  /**
   * Read from a whole-stream offset.
   * @param fromByte - offset to resume from; a prior read's `nextOffset`, or 0.
   * @returns the delta (or the whole retained tail when the offset slid out).
   */
  readFrom (fromByte: number): { text: string; nextOffset: number; lossy: boolean } {
    if (fromByte < this.dropped) {
      return { text: this.retained.toString('utf8'), nextOffset: this.length, lossy: true }
    }
    const start = Math.min(fromByte - this.dropped, this.retained.length)
    return { text: this.retained.subarray(start).toString('utf8'), nextOffset: this.length, lossy: false }
  }
}

/** The Linux working directory and distribution a Windows-side cwd names. */
export interface WslLaunchTarget {
  distro: string
  username?: string
  linuxCwd: string
}

/**
 * Translate a spawn cwd into the distribution that will run it.
 * @param cwd - a `\\wsl.localhost\…` UNC path, a Windows drive path, or a Linux absolute path.
 * @param fallbackDistro - the distro used when the path itself does not name one.
 * @returns the distribution and its Linux working directory.
 * @throws when no distribution can be established, rather than guessing.
 */
export function launchTargetOf (cwd: string, fallbackDistro: string | undefined): WslLaunchTarget {
  const host = hostDirectory(cwd)
  const linuxCwd = host?.linuxPath ?? (isAbsoluteLinuxPath(cwd) ? cwd : undefined)
  if (linuxCwd === undefined) throw new Error(`wsl-subprocess: ${cwd} is outside the WSL execution world`)
  const target = host?.distro
    ? { distro: host.distro, username: worktreeUsername(cwd) }
    : workspaceTarget(cwd, fallbackDistro)
  const distro = host?.distro ?? fallbackDistro ?? target.distro ?? defaultDistroSync()
  if (!distro) throw new Error(`wsl-subprocess: no distribution for ${cwd} — the workspace did not record one`)
  return target.username ? { distro, username: target.username, linuxCwd } : { distro, linuxCwd }
}

/**
 * Build the `wsl.exe` argv for one spawn.
 *
 * Environment entries are NOT carried here: `wsl.exe` forwards the environment
 * it is spawned with, so the provider hands the child a scrubbed base (see
 * `childEnvironment`) and `argv` stays exactly what the caller asked for.
 * @param wslPath - the `wsl.exe` to invoke.
 * @param target - the distribution and Linux working directory.
 * @param argv - the caller's program and arguments, already in distribution terms.
 * @returns the full argv for `wsl.exe`.
 */
export function buildWslArgv (
  wslPath: string,
  target: WslLaunchTarget,
  argv: readonly string[],
): string[] {
  return [wslPath, '-d', target.distro, ...(target.username ? ['-u', target.username] : []), '--cd', target.linuxCwd, '--', ...argv]
}

/**
 * The environment `wsl.exe` hands to the distribution: the host's scrubbed base
 * plus the caller's explicit entries, with `undefined` tombstones removed.
 * @param explicit - the spawn spec's environment layer.
 * @returns a fresh environment object for the `wsl.exe` child.
 */
export function childEnvironment (explicit: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...scrubbedParentEnv() }
  for (const [name, value] of Object.entries(explicit ?? {})) {
    if (value === undefined) delete environment[name]
    else environment[name] = value
  }
  return environment
}

/** One collect-mode stream: the collector plus its reader surface. */
function collectReader (collector: TailCollector): SubprocessOutputReader {
  return { readFrom: (fromByte: number) => collector.readFrom(fromByte) }
}

/** The WSL subprocess realm: every child runs inside the distribution. */
export class WslSubprocessRuntime extends SubprocessRuntime {
  /** Marks this runtime as the world's own, so a lookup cannot delegate to itself. */
  readonly wslSubprocess = true
  private readonly config: WslSubprocessConfig
  private readonly running = new Set<ChildProcess>()
  private readonly context: Context

  constructor (ctx: Context, config: WslSubprocessConfig = {}) {
    super(ctx)
    this.config = config
    this.context = ctx
  }

  /** The `wsl.exe` this provider drives. @returns the configured path or the bare name. */
  private get wslPath (): string {
    return this.config.wslPath ?? 'wsl.exe'
  }

  /**
   * Resolve a command in the distribution's own PATH (or verify an absolute path there).
   * @param command - absolute Linux path or bare name.
   * @param env - explicit entries used for the lookup.
   * @param signal - aborts the lookup.
   * @returns the canonical Linux path as the distribution reports it.
   */
  async resolveExecutable (command: string, env?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<string> {
    if (command.includes('\\')) {
      throw new Error(`wsl-subprocess: "${command}" is a Windows path; this world resolves Linux executables only`)
    }
    const lookup = isAbsoluteLinuxPath(command)
      ? `test -x "$1" && command -v -- "$1"`
      : `command -v -- "$1"`
    const argv = buildWslArgv(this.wslPath, { distro: this.distroFor(), linuxCwd: '/' }, ['sh', '-lc', lookup, 'sh', command])
    const child = spawnChild(argv[0]!, argv.slice(1), {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: childEnvironment(env as NodeJS.ProcessEnv | undefined),
      signal,
    })
    const chunks: Buffer[] = []
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk))
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    if (code !== 0) throw new Error(`wsl-subprocess: "${command}" was not found in the distribution`)
    const resolved = Buffer.concat(chunks).toString('utf8').trim().split('\n').filter(Boolean).at(-1)
    if (resolved === undefined || resolved === '') throw new Error(`wsl-subprocess: "${command}" resolved to nothing`)
    return resolved
  }

  /**
   * The distribution is POSIX, so shell selection follows it rather than the host.
   * @returns platform and the login shell the distribution reports.
   */
  async terminalEnvironment (): Promise<SubprocessTerminalEnvironment> {
    return { platform: 'posix', defaultShell: '/bin/bash' }
  }

  /** Already wrapped launcher requests (including Bash helpers) belong to the Windows host. */
  spawnHost (spec: SubprocessSpawnSpec): SubprocessHandle {
    const host = this.hostRuntime()
    if (!host) throw new Error('wsl-subprocess: the host subprocess service is required to launch WSL')
    return host.spawn(spec)
  }

  /**
   * Start one child inside the distribution.
   * @param spec - argv, cwd, stdio dispositions, grace, cancellation and environment.
   * @returns the live handle.
   */
  spawn (spec: SubprocessSpawnSpec): SubprocessHandle {
    if (spec.signal?.aborted === true) throw new Error('wsl-subprocess: spawn aborted before start')
    const target = launchTargetOf(spec.cwd, this.config.distro)
    const argv = buildWslArgv(this.wslPath, target, spec.argv)
    const stdinMode = spec.stdio.stdin
    const child = spawnChild(argv[0]!, argv.slice(1), {
      stdio: [
        stdinMode === 'ignore' ? 'ignore' : 'pipe',
        stdioFor(spec.stdio, 'stdout'),
        stdioFor(spec.stdio, 'stderr'),
      ],
      windowsHide: true,
      env: childEnvironment(spec.env),
    })
    this.running.add(child)
    if (stdinMode === 'ignore') {
      // nothing to do: fd 0 is /dev/null on both sides
    } else if (typeof stdinMode === 'object') {
      child.stdin?.end(stdinMode.data)
    }
    const stdoutCollector = collectorFor(spec.stdio.stdout)
    const stderrCollector = collectorFor(spec.stdio.stderr)
    if (stdoutCollector !== undefined) child.stdout?.on('data', (chunk: Buffer) => stdoutCollector.push(chunk))
    if (stderrCollector !== undefined) child.stderr?.on('data', (chunk: Buffer) => stderrCollector.push(chunk))

    // Settle in event order. A promise chained off done can lose to an abort
    // delivered after close but before the next microtask.
    const waiters = new Set<() => void>()
    let exited = false
    const finish = (): void => {
      exited = true
      for (const notify of waiters) notify()
      waiters.clear()
    }
    const done = new Promise<SubprocessOutcome>((resolve, reject) => {
      child.once('error', error => {
        finish()
        reject(error)
      })
      child.once('close', (code, signal) => {
        this.running.delete(child)
        finish()
        resolve({ exitCode: code, signal: signal ?? null })
      })
    })
    const collected: SubprocessCollectedOutputs = {
      ...(stdoutCollector === undefined ? {} : { stdout: collectReader(stdoutCollector) }),
      ...(stderrCollector === undefined ? {} : { stderr: collectReader(stderrCollector) }),
    }
    const terminate = (): void => {
      if (child.exitCode !== null || child.signalCode !== null) return
      child.kill()
    }
    spec.signal?.addEventListener('abort', terminate, { once: true })
    void done.finally(() => spec.signal?.removeEventListener('abort', terminate)).catch(() => {})

    return {
      stdin: spec.stdio.stdin === 'pipe' ? child.stdin ?? undefined : undefined,
      stdout: spec.stdio.stdout === 'pipe' ? child.stdout ?? undefined : undefined,
      stderr: spec.stdio.stderr === 'pipe' ? child.stderr ?? undefined : undefined,
      control: undefined,
      collected,
      done,
      terminate,
      waitForExit: async (signal?: AbortSignal) => {
        if (signal?.aborted === true) return false
        if (exited) return true
        const result = Promise.withResolvers<boolean>()
        const notify = () => result.resolve(true)
        const cancel = () => result.resolve(false)
        waiters.add(notify)
        signal?.addEventListener('abort', cancel, { once: true })
        try {
          return await result.promise
        } finally {
          waiters.delete(notify)
          signal?.removeEventListener('abort', cancel)
        }
      },
    }
  }

  /**
   * Terminal allocation stays with the host runtime.
   *
   * This world's terminals are the host's own PTY registry driving our relay
   * (`wsl_terminal` → `src/host/wsl-relay.ts`), and that relay is a Windows
   * process by design: node-pty allocates the pseudo-terminal on the Windows
   * side and hands it to `wsl.exe … bash -i`. Replacing that with a Linux-side
   * allocator would give two owners for one pty and break the terminal tab, so
   * the isolated realm delegates this one method back to the root runtime.
   * @param spec - the terminal spawn the caller asked for.
   * @returns the host runtime's terminal handle.
   */
  async spawnTerminal (spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    const host = this.hostRuntime()
    if (host === undefined) {
      throw new Error(
        'wsl-subprocess: terminal allocation is delegated to the host runtime, and no host '
        + '`subprocess` service is reachable from this world (the PTY door mounts it)',
      )
    }
    return host.spawnTerminal(spec)
  }

  /**
   * The root scope's subprocess runtime, when it is not this one.
   * @returns the host runtime, or undefined when this world is the only one.
   */
  private hostRuntime (): SubprocessRuntime | undefined {
    // cordis 4.2 names the root context on the `Context.root` symbol; the 4.0 line this plugin's
    // older host window still runs exposed it as `ctx.root`. Support both so one build answers
    // the current host and the releases the compat window keeps.
    const holder = this.context as unknown as Record<PropertyKey, unknown> & { root?: Context }
    const rootKey = (Context as unknown as { root?: symbol }).root
    const root = (rootKey === undefined ? undefined : holder[rootKey] as Context | undefined)
      ?? holder.root ?? this.context
    const candidate = root.get('subprocess') as (SubprocessRuntime & { wslSubprocess?: true }) | undefined
    if (candidate === undefined) return undefined
    // A bare context answers with a proxy of this very runtime rather than `this`; the marker is
    // what makes "the world's own runtime" recognisable through that proxy (without it the
    // delegation would call straight back into this method).
    if (candidate.wslSubprocess === true) return undefined
    return candidate
  }

  /** The distribution this provider runs in when a cwd does not name one. @returns its name. */
  private distroFor (): string {
    const distro = this.config.distro ?? defaultDistroSync()
    if (distro === undefined || distro === '') throw new Error('wsl-subprocess: no distribution configured')
    return distro
  }
}

/** Map one stdio disposition onto a Node child stdio entry. */
function stdioFor (stdio: SubprocessStdio, stream: 'stdout' | 'stderr'): 'pipe' | 'inherit' {
  return stdio[stream] === 'inherit' ? 'inherit' : 'pipe'
}

/** Build a collector for a collect-mode disposition, or nothing for raw/inherited streams. */
function collectorFor (mode: SubprocessStdio['stdout']): TailCollector | undefined {
  if (mode === 'pipe' || mode === 'inherit') return undefined
  const collect = mode as SubprocessCollect
  return new TailCollector(collect.maxBytes)
}

export default WslSubprocessRuntime
