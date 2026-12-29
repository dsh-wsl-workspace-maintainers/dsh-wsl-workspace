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
import { PassThrough, Transform } from 'node:stream'
import { posix, win32 } from 'node:path'
import { assertShareSpellable, isValidWslUsername, joinUnc, parseWslUnc } from '../shared/paths.ts'
import { worktreeUsername } from '../shared/wsl-credentials.ts'

interface World {
  distro: string
  linuxPath: string
  username: string | undefined
}
interface Policy {
  mode: string
  workspaceRoot: string
}

function world(path: string): World | undefined {
  const unc = parseWslUnc(path)
  if (unc === null) return undefined
  if (!/^[a-z0-9][a-z0-9._ -]*$/i.test(unc.distro)) throw new Error('Invalid worktree distribution')
  const username = worktreeUsername(path) ?? (process.env.DSH_WSL_USER || undefined)
  if (username !== undefined && !isValidWslUsername(username)) throw new Error('Invalid worktree user')
  return { ...unc, username }
}

function sameWorld(left: World, right: World): void {
  if (left.distro.toLowerCase() !== right.distro.toLowerCase() || left.username !== right.username) {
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
      windowsHide: true, encoding: 'buffer', timeout: 10000, signal, maxBuffer,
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
      const script = 'try { const s = require("node:fs").lstatSync(process.argv[1]); process.stdout.write(s.isDirectory() ? "directory" : "file") } catch (e) { if (e.code !== "ENOENT") throw e }'
      const result = await read(target, [linuxNode(), '-e', script, target.linuxPath], signal)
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

function linuxNode(): string {
  const command = process.env.DSH_WSL_WORKTREE_NODE ?? '/usr/bin/node'
  if (!command.startsWith('/')) throw new Error('Expected an absolute WSL Node path')
  return command
}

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
    const root = world(policy.workspaceRoot)
    if (!root || !['workspace-write', 'read-only'].includes(policy.mode)) throw new Error('Unsupported WSL worktree sandbox policy')
    sameWorld(root, target)
    const runner = process.env.DSH_WSL_LANDLOCK
    if (!runner?.startsWith('/')) throw new Error('WSL worktrees require an absolute DSH_WSL_LANDLOCK launcher for restricted access')
    grants.push(runner, '--ro', '/', '--rw', '/dev/null')
    if (policy.mode === 'workspace-write') grants.push('--rw', root.linuxPath)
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
export function worktreeContext(ctx: Context, scope = ctx.isolate('fs').isolate('sandbox').isolate('subprocess')): Context {
  const host = ctx.subprocess
  const policies = new WeakMap<readonly string[], SandboxPolicy>()
  const confined = 'dsh-wsl-worktree:confined'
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
          const probe = await read(target, [process.env.DSH_WSL_LANDLOCK!, '--probe'], signal)
          if (probe.toString('utf8').trim() !== 'landlock: fully enforced') throw new Error('Full WSL Landlock enforcement is required')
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
