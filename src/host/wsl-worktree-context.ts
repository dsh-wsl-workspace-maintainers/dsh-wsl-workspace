/**
 * The native worktree and Forge services persist Windows coordinates (including
 * the distro) and call Git with Linux coordinates. Keep this adapter private
 * to their Cordis contexts. Neither the global fs nor the agent is replaced.
 */
import type { Context } from '@deepseek-ai/cordis'
import { FsError, type FsTarget } from '@deepseek-ai/dsh-fs'
import type { SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { PassThrough, Transform } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { posix, win32 } from 'node:path'
import { assertShareSpellable, isValidWslUsername, joinUnc, parseWslUnc, sameDistro, windowsToMntPath } from '../shared/paths.ts'
import { worktreeUsername } from '../shared/wsl-credentials.ts'

interface World {
  distro: string
  linuxPath: string
  username: string | undefined
}
interface Policy {
  mode: string
  workspaceRoot: string
  additionalWritableRoots?: readonly string[]
}

function world(path: string): World | undefined {
  const unc = parseWslUnc(path)
  if (unc === null) return undefined
  if (!/^[a-z0-9][a-z0-9._ -]*$/i.test(unc.distro)) throw new Error('Invalid worktree distribution')
  const username = worktreeUsername(path)
  if (username !== undefined && !isValidWslUsername(username)) throw new Error('Invalid worktree user')
  return { ...unc, username }
}

function sameWorld(left: World, right: World): void {
  if (!sameDistro(left.distro, right.distro) || left.username !== right.username) {
    throw new Error('Worktree paths span different WSL distributions or users')
  }
}

function launch(target: World, args: readonly string[]): string[] {
  return ['-d', target.distro, ...(target.username === undefined ? [] : ['-u', target.username]),
    '--cd', target.linuxPath, '--exec', ...args]
}

function wslExe(): string {
  return win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe')
}

/** Fixed read-only helpers. Never evaluate repository or path text as code. */
function read(target: World, args: string[], signal?: AbortSignal, maxBuffer = 65536): Promise<Buffer> {
  return new Promise((accept, reject) => {
    execFile(wslExe(), launch({ ...target, linuxPath: '/' }, args), {
      windowsHide: true, env: { ...process.env, WSLENV: '' }, encoding: 'buffer', timeout: 10000, signal, maxBuffer,
    }, (error, bytes) => {
      if (error === null) accept(bytes)
      else if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reject(new FsError('File too large', 'FS_TOO_LARGE'))
      else reject(error)
    })
  })
}

function coordinate(input: string, cwd?: string): World | undefined {
  const base = cwd === undefined ? undefined : world(cwd)
  const direct = world(input)
  if (direct !== undefined) {
    if (base !== undefined) sameWorld(base, direct)
    return direct
  }
  if (base === undefined) return undefined
  assertShareSpellable(input)
  const linuxPath = posix.resolve(base.linuxPath, input)
  return { ...base, linuxPath }
}

/** Paths returned by Git are absolute in the distro, even on Windows. */
function files(ctx: Context) {
  const host = ctx.fs
  return {
    async resolve(input: string, options?: { cwd?: string; signal?: AbortSignal }) {
      const target = coordinate(input, options?.cwd)
      if (!target) return host.resolve(input, options)
      const result = await read(target, ['/usr/bin/realpath', '-m', '-z', '--', target.linuxPath], options?.signal)
      const path = result.toString('utf8').replace(/\0$/, '')
      assertShareSpellable(path)
      if (path !== posix.normalize(target.linuxPath)) throw new Error('Worktree path is not canonical')
      const key = joinUnc(target.distro, path)
      return { targetKey: key, displayPath: key }
    },
    processPath(target: FsTarget) {
      const key = String(target.targetKey)
      return parseWslUnc(key) === null ? host.processPath(target) : key
    },
    contains(parent: FsTarget, child: FsTarget) {
      const base = world(String(parent.targetKey))
      const target = world(String(child.targetKey))
      if (!base && !target) return host.contains(parent, child)
      if (!base || !target) return false
      sameWorld(base, target)
      const relative = posix.relative(base.linuxPath, target.linuxPath)
      return relative !== '..' && !relative.startsWith('../')
    },
    async lstat(path: string, options?: { cwd?: string }, signal?: AbortSignal) {
      const target = coordinate(path, options?.cwd)
      if (!target) return host.lstat(path, options, signal)
      const result = await read(target, ['/bin/sh', '-c', inspectFile, 'stat', target.linuxPath], signal)
      return result.length ? { type: result.toString('utf8') } : undefined
    },
    async readBytes(target: FsTarget, signal: AbortSignal, maxBytes: number) {
      const file = world(String(target.targetKey))
      if (!file) return host.readBytes(target, signal, maxBytes)
      try {
        return await read(file, ['/bin/cat', '--', file.linuxPath], signal, maxBytes)
      } catch (error) {
        if (error instanceof FsError || signal?.aborted) throw error
        // Forge treats an absent .gitattributes as an empty file and skips
        // unreadable untracked entries only for errors from the fs contract.
        if (await this.lstat(String(target.targetKey), {}, signal) === undefined) {
          throw new FsError('Worktree file not found', 'FS_NOT_FOUND')
        }
        throw new FsError('Cannot read worktree file', 'FS_IO_ERROR')
      }
    },
  }
}

// On the pinned releases the only Node child allocates the checkout.
// Match its entire program before using the equivalent coreutils sequence.
// Unknown programs keep the host's Node contract, including any override.
const allocationDigest = 'b8d90f585a55bccbb976a6725753fb88944de7a3c209338b33bcab7290d50e8a'
const allocateDirectory = [
  'set -euC',
  'pool=$1; destination=$2',
  '/usr/bin/mkdir -p -- "$(/usr/bin/dirname -- "$pool")"',
  'if /usr/bin/mkdir -- "$pool" 2>/dev/null; then',
  '  printf "*\\n" > "$pool/.gitignore"',
  'else',
  '  test -d "$pool" && test ! -L "$pool" || exit 1',
  'fi',
  '/usr/bin/mkdir -p -- "$(/usr/bin/dirname -- "$destination")"',
  'exec /usr/bin/mkdir -- "$destination"',
].join('\n')

const inspectFile = [
  'export LC_ALL=C',
  'kind=$(/usr/bin/stat --format=%F -- "$1" 2>&1) || {',
  '  case "$kind" in *": No such file or directory") exit 0;; *) exit 1;; esac',
  '}',
  'if test "$kind" = directory; then printf directory; else printf file; fi',
].join('\n')

function linuxNode(): string {
  const command = process.env.DSH_WSL_WORKTREE_NODE ?? '/usr/bin/node'
  if (!command.startsWith('/')) throw new Error('Expected an absolute WSL Node path')
  return command
}

const digests = {
  x64: 'a752bc72f111fcc573c3e61fb90fa544541dac0ca498d2e279e1630d7c659b31',
  arm64: 'f6ae2ad5893e3123f45329ade5518b33c3ac3b102978001ff1c6a6a8ebe2ad9b',
}

function launcher(): { path: string; digest: string } {
  const custom = process.env.DSH_WSL_LANDLOCK
  if (custom !== undefined) {
    if (!custom.startsWith('/')) throw new Error('Expected an absolute DSH_WSL_LANDLOCK path')
    return { path: custom, digest: '' }
  }
  const arch = process.env.PROCESSOR_ARCHITEW6432?.toLowerCase() === 'arm64'
    || process.env.PROCESSOR_ARCHITECTURE?.toLowerCase() === 'arm64' ? 'arm64' : process.arch
  if (arch !== 'arm64' && arch !== 'x64') throw new Error('Unsupported WSL Landlock architecture')
  const file = fileURLToPath(new URL('../vendor/landlock/linux-' + arch, import.meta.url))
  const path = windowsToMntPath(file)
  if (path === null) throw new Error('Set DSH_WSL_LANDLOCK to a trusted launcher accessible in WSL')
  return { path, digest: digests[arch] }
}

function writable(target: World, policy: Policy): string[] {
  const root = world(policy.workspaceRoot)
  if (!root || !['workspace-write', 'read-only'].includes(policy.mode)) throw new Error('Unsupported WSL worktree sandbox policy')
  sameWorld(root, target)
  if (policy.mode === 'read-only') return []
  const roots = new Set([root.linuxPath])
  for (const extra of policy.additionalWritableRoots ?? []) {
    const grant = world(extra)
    if (!grant) throw new Error('Expected a WSL writable root')
    sameWorld(target, grant)
    roots.add(grant.linuxPath)
  }
  for (const path of roots) {
    if (posix.normalize(path) !== path || /[\r\n]/.test(path)) throw new Error('Non-canonical WSL writable root')
  }
  return [...roots]
}

// Validate the launcher and the writable roots in the selected account's
// filesystem. A link must never turn a grant into write access to an unrelated
// physical tree.
const validateGrants = [
  'set -eu',
  'runner=$1; expected=$2; shift 2',
  'test -x "$runner" && test "$(/usr/bin/realpath -e -- "$runner")" = "$runner" || exit 1',
  'for root do',
  '  test -d "$root" && test "$(/usr/bin/realpath -e -- "$root")" = "$root" || exit 2',
  '  case "$runner" in "$root"/*) exit 3;; esac',
  '  test "$root" != / || exit 3',
  'done',
  'if test -n "$expected"; then',
  '  actual=$(/usr/bin/sha256sum < "$runner")',
  '  test "${actual%% *}" = "$expected" || exit 4',
  'fi',
]

/** @internal Exposed for the spawn-layer contract test that identifies the probe call. */
export const checkGrants = [...validateGrants, 'exec "$runner" --probe'].join('\n')

/** Reports printed by the vendored launcher's `--probe`. */
const LANDLOCK_FULL_REPORT = 'landlock: fully enforced'
const LANDLOCK_PARTIAL_REPORT = 'landlock: partially enforced (older ABI)'
/** Printed by the REFER canary below, never by the launcher itself. */
const LANDLOCK_PARTIAL_PROOF = 'landlock: partial enforcement proven (ABI >= 2)'

/** @internal Name of one launcher check, quoted in failures so a host log identifies the failed step. */
export type LandlockCheckName = 'landlock-probe' | 'landlock-refer-canary'

/** @internal Captured result of one wsl.exe Landlock check. */
export interface LandlockCheckResult {
  check: LandlockCheckName
  stdout: string
  stderr: string
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  spawnError?: string
}

/**
 * Format a failed launcher read as a named diagnostic carrying stdout,
 * stderr, exit status, signal and the timeout marker. Returns undefined only
 * for a clean exit with no signal. `execFile`'s raw "Command failed: …" text is
 * never what reaches the host.
 * @internal
 */
export function landlockReadFailure(result: LandlockCheckResult): Error | undefined {
  const failed = result.timedOut || result.spawnError !== undefined || result.signal !== null || result.exitCode !== 0
  if (!failed) return undefined
  const heading = result.check === 'landlock-probe' ? 'WSL Landlock probe' : 'WSL Landlock rename canary'
  const reasons: string[] = []
  if (result.timedOut) reasons.push('timeout after 10s')
  if (result.spawnError !== undefined) reasons.push(`spawn error ${result.spawnError}`)
  if (result.exitCode !== null && result.exitCode !== 0) reasons.push(`exit ${result.exitCode}`)
  if (result.signal !== null) reasons.push(`signal ${result.signal}`)
  if (reasons.length === 0) reasons.push('unknown failure')
  const clip = (text: string) => {
    const value = text.trim()
    return value.length > 600 ? value.slice(0, 600) + '…' : value
  }
  return new Error(`${heading} failed (check=${result.check}, ${reasons.join(', ')}, timeout=${result.timedOut ? 'after 10s' : 'no'}, exit=${result.exitCode ?? 'unknown'}, signal=${result.signal ?? 'none'}, stdout=${JSON.stringify(clip(result.stdout))}, stderr=${JSON.stringify(clip(result.stderr))})`)
}

const LANDLOCK_CHECK_TIMEOUT_MS = 10_000

/** Run one launcher check and reject with its named diagnostic on any non-clean outcome. */
function runLandlockCheck(target: World, args: string[], check: LandlockCheckName, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let timedOut = false
    let timer: NodeJS.Timeout | undefined
    let settled = false
    const child = execFile(wslExe(), launch({ ...target, linuxPath: '/' }, args), {
      windowsHide: true, env: { ...process.env, WSLENV: '' }, encoding: 'buffer', maxBuffer: 65536, signal,
    }, (error, stdout, stderr) => {
      if (timer !== undefined) clearTimeout(timer)
      if (settled) return
      settled = true
      if (error === null) {
        resolve(stdout.toString('utf8'))
        return
      }
      // Caller cancellation stays an abort, not a Landlock verdict.
      if (signal?.aborted) {
        reject(error)
        return
      }
      const details = error as NodeJS.ErrnoException & { signal?: string | null; code?: number | string | null }
      const failure = landlockReadFailure({
        check,
        stdout: stdout.toString('utf8'),
        stderr: stderr.toString('utf8'),
        exitCode: typeof details.code === 'number' ? details.code : null,
        signal: details.signal ?? null,
        timedOut,
        ...(typeof details.code === 'string' ? { spawnError: details.code } : {}),
      })
      reject(failure ?? error)
    })
    timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
    }, LANDLOCK_CHECK_TIMEOUT_MS)
    timer.unref?.()
  })
}

/** @internal Test seam for the two Landlock checks; returns stdout or rejects with a diagnostic. */
export type LandlockCheckRunner = (target: World, args: string[], check: LandlockCheckName, signal?: AbortSignal) => Promise<string>

/**
 * Decide whether the launcher's enforcement is enough for a restricted
 * worktree command. Full enforcement is accepted as-is. A partial report does
 * not name the kernel ABI, so it is accepted only with the canary proof that
 * this kernel handles REFER (Landlock ABI 2+): a cross-directory hard link
 * between two explicitly granted writable directories succeeds only when
 * REFER is handled; ABI 1 always denies reparenting. ABI 2-4 still leave
 * device ioctl outside the ruleset (added in ABI 5). ABI 3's TRUNCATE adds no
 * boundary here because every writable root already grants WRITE_FILE for the
 * same paths. Any other report, an empty one included, fails closed.
 * @internal
 */
export function landlockEnforcement(probe: string, proof?: string): 'full' | 'partial' {
  const report = probe.trim()
  if (report === LANDLOCK_FULL_REPORT) return 'full'
  if (report !== LANDLOCK_PARTIAL_REPORT) {
    throw new Error(`Unsupported WSL Landlock probe report ${JSON.stringify(report)} (check=landlock-probe): restricted worktree commands require full enforcement or ABI 2+ partial enforcement (REFER)`)
  }
  const evidence = proof?.trim()
  if (evidence !== LANDLOCK_PARTIAL_PROOF) {
    throw new Error(`WSL Landlock partial enforcement is unproven (check=landlock-refer-canary, rename canary: ${JSON.stringify(evidence ?? 'not run')}): restricted worktree commands require full enforcement or Landlock ABI 2+ (REFER); update the WSL kernel or use full access for this session`)
  }
  return 'partial'
}

// `--probe` only says full or partial, and "partial" covers every ABI below 5.
// A truncate probe cannot name the ABI: `--ro /` never grants WRITE_FILE, so
// the open is denied on every ABI. What differs is reparenting: ABI 1 always
// denies link/rename across directories, while ABI 2+ allows it when REFER is
// handled and granted. Ask the same launcher, under its own ruleset, to hard
// link a private file from one granted writable directory into another. Both
// rules carry REFER on ABI 2+, so the link succeeds there and is refused on
// ABI 1. The directories are this account's own under TMPDIR (or /tmp) and the
// trap removes them; no other path is touched on either outcome.
/** @internal Exposed so the REFER canary's branches can be exercised directly. */
export const checkRefer = [
  ...validateGrants,
  'dir=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/dsh-wsl-landlock-XXXXXXXXXX") || exit 5',
  'trap \'/usr/bin/rm -rf -- "$dir"\' 0',
  '/usr/bin/mkdir -- "$dir/from" "$dir/to" || exit 6',
  'printf canary > "$dir/from/canary"',
  'status=0',
  'report=$("$runner" --ro / --rw /dev/null --rw "$dir/from" --rw "$dir/to" -- /bin/sh -c \'if /usr/bin/ln -- "$1" "$2" 2>/dev/null; then printf LINKED; fi; if test -f "$2"; then printf ":arrived"; fi\' sh "$dir/from/canary" "$dir/to/canary" 2>/dev/null) || status=$?',
  'if test "$status" -eq 0 && test "$report" = "LINKED:arrived"; then',
  '  printf "%s\\n" "' + LANDLOCK_PARTIAL_PROOF + '"',
  'else',
  '  printf "landlock: partial enforcement unproven (status=%s report=%s)\\n" "$status" "$report"',
  'fi',
].join('\n')

/** Translate only whole UNC operands, leaving refs, options and inline scripts untouched. */
export function worktreeCommand(cwd: string, argv: readonly string[], env: NodeJS.ProcessEnv,
  policy?: Policy): string[] {
  const target = world(cwd)
  if (!target) throw new Error('Missing WSL worktree coordinate')
  const executable = argv[0] === 'git' ? '/usr/bin/git' : argv[0] === 'node' ? linuxNode() : undefined
  if (!executable?.startsWith('/')) throw new Error('Expected native Git or Node in the WSL worktree profile')
  const args = argv.slice(1).map(arg => {
    const path = world(arg)
    if (!path) return arg
    sameWorld(target, path)
    return path.linuxPath
  })
  const grants: string[] = []
  if (policy) {
    const roots = writable(target, policy)
    grants.push(launcher().path, '--ro', '/', '--rw', '/dev/null')
    for (const path of roots) grants.push('--rw', path)
    grants.push('--')
  }
  // Windows env entries are not Linux env entries. Preserve the native
  // callers' tombstones and filter overrides explicitly across wsl.exe.
  const unset: string[] = []
  const set: string[] = []
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(key)) throw new Error('Invalid worktree environment variable')
    if (value === undefined) unset.push('-u', key)
    else set.push(key + '=' + value)
  }
  if (argv[0] === 'node' && process.env.DSH_WSL_WORKTREE_NODE === undefined
    && args.length === 5 && args[0] === '--input-type=module' && args[1] === '-e'
    && createHash('sha256').update(args[2]!.replaceAll('\r\n', '\n')).digest('hex') === allocationDigest) {
    return launch(target, ['/usr/bin/env', ...unset, ...set, ...grants, '/bin/sh', '-c', allocateDirectory,
      'worktree', args[3]!, args[4]!])
  }
  return launch(target, ['/usr/bin/env', ...unset, ...set, ...grants, executable, ...args])
}

// Git 2.34 (Ubuntu 22.04) has only the line-oriented worktree listing.
// Reject records we cannot represent unambiguously, particularly during
// archive cleanup. Never translate the NULs in status or file contents.
/** @internal Exposed for the source-level contract test of Git 2.34 listings. */
export function legacyListing(): Transform {
  let pending = ''
  return new Transform({
    transform(chunk, _encoding, done) {
      pending += chunk.toString('latin1')
      if (pending.length > 8 * 1024 * 1024) done(new Error('Worktree listing too large'))
      else done()
    },
    flush(done) {
      const valid = pending.split('\n\n').every(record => {
        if (!record) return true
        const [path, head, ref, ...annotations] = record.split('\n')
        return /^worktree \/[^\r\n]+$/.test(path ?? '')
          && /^HEAD [0-9a-f]{40,64}$/.test(head ?? '')
          && /^(branch refs\/heads\/[^\s]+|detached)$/.test(ref ?? '')
          && annotations.every(line => /^(locked|prunable)( .*)?$/.test(line))
      })
      if (!valid) return done(new Error('Ambiguous legacy worktree listing. Upgrade Git in WSL'))
      done(null, Buffer.from(pending.replaceAll('\n', '\0'), 'latin1'))
    },
  })
}

/**
 * The host asks for an executable before supplying a cwd. Defer that lookup
 * until spawn so even two concurrent calls to the same tool stay independent.
 * These native consumers only stream stdout (NUL-delimited registration scan).
 */
function deferred(spec: SubprocessSpawnSpec, start: () => Promise<SubprocessHandle>): SubprocessHandle {
  if (spec.stdio.stdin !== 'ignore' || spec.stdio.stderr === 'pipe') throw new Error('Unexpected worktree process streams')
  const stdout = spec.stdio.stdout === 'pipe' ? new PassThrough() : undefined
  let child: SubprocessHandle | undefined
  let stopped = false
  const ready = start()
  const done = ready.then(handle => {
    child = handle
    if (stopped) handle.terminate()
    if (stdout !== undefined) {
      if (!handle.stdout) throw new Error('Missing worktree scan stream')
      handle.stdout.on('error', error => stdout.destroy(error)).pipe(stdout)
    }
    return handle.done
  })
  void done.catch(() => stdout?.end())
  return {
    stdin: undefined, stdout, stderr: undefined, control: undefined, done,
    get collected() {
      const output = child?.collected ?? {}
      const reader = output.stdout
      const target = parseWslUnc(spec.cwd)
      // Forge parses this listing and later calls lstat without a cwd.
      if (!target || !reader || spec.argv.slice(-3).join(' ') !== 'worktree list --porcelain') return output
      return { ...output, stdout: { readFrom(offset: number) {
        const result = reader.readFrom(offset)
        return { ...result, text: result.text.replace(/^worktree (\/.*)$/gm,
          (_line, path: string) => 'worktree ' + joinUnc(target.distro, path)) }
      } } }
    },
    terminate() { stopped = true; child?.terminate() },
    async waitForExit(signal) {
      const handle = await ready.catch(() => undefined)
      return handle === undefined || handle.waitForExit(signal)
    },
  }
}

/** One private set of providers per native service, no process-wide routing state. */
export function worktreeContext(ctx: Context, scope = ctx.isolate('fs').isolate('sandbox').isolate('subprocess'),
  landlockRead: LandlockCheckRunner = runLandlockCheck): Context {
  const host = ctx.subprocess
  const policies = new WeakMap<readonly string[], SandboxPolicy>()
  const confined = 'dsh-wsl-worktree:confined'
  // One private context owns its Landlock state: successful canary proofs are
  // cached per (distro, account, launcher identity), and warnings are emitted
  // once per such target. Failures are not cached so a transient fault can be
  // retried by the host.
  const landlockProofs = new Map<string, Promise<string>>()
  const landlockWarned = new Set<string>()
  const landlockKey = (target: World, runner: { path: string; digest: string }) =>
    `${target.distro.toLowerCase()}\0${target.username ?? ''}\0${runner.digest || runner.path}`
  scope.provide('fs', files(ctx) as unknown as typeof ctx.fs)
  scope.provide('sandbox', {
    async confine(argv: readonly string[], policy: SandboxPolicy) {
      // The two services pass the returned argv directly to spawn. Hold the
      // policy on that call, never on a session-global or last-seen cwd.
      const command = [confined, ...argv]
      policies.set(command, policy)
      return { argv: command }
    },
  } as unknown as typeof ctx.sandbox)
  scope.provide('subprocess', {
    async resolveExecutable(command: string) { return command },
    spawn(spec: SubprocessSpawnSpec) {
      return deferred(spec, async () => {
        const { signal, cwd } = spec
        const policy = policies.get(spec.argv)
        if (spec.argv[0] === confined && !policy) throw new Error('Missing worktree confinement policy')
        const requested = policy ? spec.argv.slice(1) : spec.argv
        const target = world(cwd)
        if (!target) {
          if (policy && world(policy.workspaceRoot)) throw new Error('Expected a WSL worktree cwd')
          const command = [await host.resolveExecutable(requested[0]!, undefined, signal), ...requested.slice(1)]
          const argv = !policy ? command : (await ctx.sandbox.confine(command, policy, signal)).argv
          signal?.throwIfAborted()
          return host.spawn({ ...spec, argv })
        }
        let legacy = false
        if (requested[0] === 'git' && requested.slice(-4).join(' ') === 'worktree list --porcelain -z') {
          const version = await read(target, ['/usr/bin/git', '--version'], signal)
          const match = /^git version 2\.(\d+)\./.exec(version.toString('utf8'))
          legacy = match !== null && Number(match[1]) < 35
        }
        const args = worktreeCommand(cwd, legacy ? requested.slice(0, -1) : requested, spec.env ?? {}, policy)
        if (policy) {
          try {
            const runner = launcher()
            const report = await landlockRead(target, ['/bin/sh', '-c', checkGrants, 'check', runner.path, runner.digest,
              ...writable(target, policy)], 'landlock-probe', signal)
            let proof: string | undefined
            if (report.trim() === LANDLOCK_PARTIAL_REPORT) {
              const key = landlockKey(target, runner)
              let pending = landlockProofs.get(key)
              if (pending === undefined) {
                const started = landlockRead(target, ['/bin/sh', '-c', checkRefer, 'check', runner.path, runner.digest],
                  'landlock-refer-canary', signal)
                landlockProofs.set(key, started)
                void started.catch(() => {
                  if (landlockProofs.get(key) === started) landlockProofs.delete(key)
                })
                pending = started
              }
              proof = await pending
            }
            const key = landlockKey(target, runner)
            if (landlockEnforcement(report, proof) === 'partial' && !landlockWarned.has(key)) {
              landlockWarned.add(key)
              console.warn('dsh-wsl-workspace: WSL worktree commands use partial Landlock enforcement (kernel ABI below 5; REFER is governed on the proven ABI 2+ tier). Path-based writes inside granted roots are enforced; device ioctl is not restricted; ABI 1 is refused. Update the WSL kernel for full enforcement.')
            }
          } catch (error) {
            console.error('dsh-wsl-workspace: restricted worktree Landlock check failed:', error instanceof Error ? error.message : String(error))
            throw error
          }
        }
        signal?.throwIfAborted()
        const handle = host.spawn({ ...spec, argv: [wslExe(), ...args], cwd: process.cwd(), env: { WSLENV: undefined } })
        if (!legacy || !handle.stdout) return handle
        const listing = legacyListing()
        handle.stdout.on('error', error => listing.destroy(error)).pipe(listing)
        return { ...handle, stdout: listing, terminate: () => handle.terminate(), waitForExit: s => handle.waitForExit(s) }
      })
    },
  } as unknown as typeof host)
  return scope
}
