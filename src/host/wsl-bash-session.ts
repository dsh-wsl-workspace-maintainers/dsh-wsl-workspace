/**
 * A long-lived WSL `bash`, driven over pipes.
 *
 * This replaces the arrangement that produced issue #51 point 3: the host's persistent bash tool
 * decides "the command finished" by matching bytes in a terminal the shell is allowed to repaint,
 * and an interactive Linux shell repaints its prompt line, which leaves spaces after the sentinel
 * and hangs the call until its 300 s deadline (the erase itself was first attributed to `ESC[<n>X`;
 * the captured stream holds only `ESC[K`, `ESC[2J` and literal spaces — see `wsl-bash-protocol`).
 * Here there is no terminal in the loop at all —
 * completion is a NUL-delimited record carrying a per-command nonce, read straight off the child's
 * stdout.
 *
 * What is kept is the part the persistent shell exists for: one process, so `cd`, exported
 * variables, activated virtualenvs and shell functions survive between calls. What is added is a
 * way to survive a command that never returns. Every frame also reports the shell's working
 * directory and exported environment, so when a call is killed on its deadline the session can be
 * rebuilt and the *next* call sees the state the wedged one left behind — the failure mode the host
 * handles by wiping the shell and telling nobody.
 *
 * @module dsh-wsl-workspace/host/wsl-bash-session
 */

import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { closeSync, mkdtempSync, openSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { BOOTSTRAP_COMMAND, dropProtocolEcho, encodeFrame, parseState, readCompletion, readStateRecord, restoreChunks, shellPidOf, stripRecords } from './wsl-bash-protocol.ts'
import { FIRST_PROBE_MS, LOOKS_BEFORE_SLOWING, MIN_WAIT_MS, PROBE_DONE_SENTINEL, PROBE_EVERY_MS, PROBE_SLOW_MS, confirmsTerminalRead, culpritPids, describeRows, parseProbe, probeScript, starveOf, stopScript, type StarveKind, type StarveSample } from './wsl-bash-starve.ts'

/** How often the reader looks for a frame's records, in milliseconds. */
const POLL_MS = 20

/** Minimum observation window before a terminal wait can restart the shell itself. */
const SHELL_TERMINAL_WAIT_MS = 2_500

/**
 * A command that defines a function or an alias, by text.
 *
 * The function snapshot is lazy (measured: 61 kB of `declare -f` after this machine's rc files), and
 * a lazy count-based trigger misses a *redefinition* — same count, different body. The textual test
 * is the cheap backstop: it only asks for one extra snapshot on the frames that define something.
 */
const DEFINITION = /(?:function\s+[\w.-]+|[\w.-]+\s*\(\s*\)\s*\{|\balias\s+\S+=)/

/** Everything the session needs to start a child and keep one alive. */
export interface WslBashSessionSpec {
  /** `wsl.exe` plus the distribution, user and `bash --norc -i`. */
  argv: readonly string[]
  /** Windows-side working directory for the child. Never the UNC session path. */
  cwd: string
  /** Explicit child environment, `WSLENV` already merged. */
  env: Record<string, string>
  /** SIGTERM→SIGKILL grace handed to the subprocess seam. */
  graceMs: number
  /** How long the bootstrap may take before the session counts as unusable. */
  bootTimeoutMs: number
  /** Per-stream cap; overflow keeps the tail in memory and spills the whole stream to a file. */
  maxOutputBytes: number
  /** Marks every process this session starts, so a rebuild can reap exactly its own leftovers. */
  sessionToken: string
  /**
   * `wsl.exe … -e bash -c`, without the script: what {@link WslBashSession.reapDetached} runs when a
   * rebuild has to stop processes that detached themselves from the shell being replaced.
   */
  reaperArgv: readonly string[]
  /**
   * The same, with the distribution's root user, for one probe pass taken when a process hides its own
   * `/proc` entries. Empty when the world cannot offer it, which is the only case where an unconfirmable
   * wait has to be judged by silence alone.
   */
  witnessArgv: readonly string[]
}

/** The function count a state record reported, or undefined when it reported none. */
function functionCountOf(state: string): number | undefined {
  const section = parseState(state)['functions-count'] ?? []
  const line = section.find(candidate => /^\d+$/.test(candidate.trim()))
  return line === undefined ? undefined : Number(line.trim())
}

/**
 * Drop a leading frame echo from bytes on their way into the stderr spill file.
 *
 * The shell's line editor writes the line it just read to stderr, and that echo is the first thing
 * on the frame's stderr — so it is the file's first line. `stripRecords` removes the records but not
 * the echo, and `dropProtocolEcho` — which does remove it — only ever ran on the answer. Measured
 * 2026-10-11: the spill file's first line was `… } | base64 -w0 )" # __DSH_WSL_BASH_REC`.
 *
 * The predicate is the answer's own (`dropProtocolEcho`), so the file and the body agree on what is
 * protocol; only a first line that filter would have removed is dropped, and a line the command
 * itself wrote is never touched.
 * @param bytes - the window about to be written, already free of records.
 * @param payload - the frame's encoded payload, for the echo predicate.
 * @param stdinPayload - the frame's encoded stdin text, when it carried one.
 * @returns the same bytes without a leading echo line.
 */
function dropLeadingFrameEcho(bytes: Buffer, payload: string | undefined, stdinPayload: string | undefined): Buffer {
  const newline = bytes.indexOf(0x0a)
  if (newline < 0) return bytes
  const first = bytes.subarray(0, newline + 1).toString('utf8')
  return dropProtocolEcho(first, payload ?? '', stdinPayload) === '' ? bytes.subarray(newline + 1) : bytes
}

/**
 * Take the frame's stderr-end marker out of one chunk, keeping every other byte.
 *
 * The marker is a single NUL written after the command, and nothing else is written to fd 2 for this
 * frame — the next frame only goes out once this call has settled — so the marker is the **last byte
 * of the chunk that carries it**. That is the whole rule, and it is what makes a NUL anywhere else
 * the command's own data. Measured 2026-10-11: `printf 'a\0b\n' >&2` came back `ab`, because the
 * reader used to filter *every* NUL in the chunk while the same bytes on stdout kept theirs.
 *
 * The one shape this cannot tell apart is a command whose stderr happens to end on a chunk boundary
 * with a NUL of its own; that byte is read as the marker, which settles the wait a little early and
 * costs that one byte. The alternative — treating any NUL as the marker — costs every NUL the
 * command wrote, which is the defect.
 * @param chunk - one `data` event from the stderr pipe.
 * @returns the bytes to keep, and whether this chunk carried the marker.
 */
export function splitStderrMarker(chunk: Buffer): { kept: Buffer; markerSeen: boolean } {
  if (chunk.length === 0 || chunk[chunk.length - 1] !== 0) return { kept: chunk, markerSeen: false }
  return { kept: chunk.subarray(0, chunk.length - 1), markerSeen: true }
}

/** One command's outcome, in the shape the tool layer renders. */
export interface WslBashRun {
  stdout: string
  stderr: string
  exitCode: number
  /** True when the deadline killed the command. */
  timedOut: boolean
  /** True when the caller's own signal ended it. */
  aborted: boolean
  /**
   * True when the shell process itself ended during this call.
   *
   * `aborted` is the caller's action and this is the command's: a model that types `… ; exit 3` has
   * cancelled nothing, and it has not crashed either — the command asked for the shell to end, the way
   * a person typing `exit` in their own terminal does. The two need different answers because the tool
   * renders an abort as a cancelled call and keeps every byte the command produced out of the reply
   * (measured on the installed 0.7.7 build: `echo out; echo err >&2; exit 3` came back as
   * `Error: tool call aborted`, with the restart note landing on the *next* call instead).
   */
  shellExited: boolean
  /** True when the session was rebuilt before or after this command. */
  restarted: boolean
  /** The submitted command still has an outcome even when restoring the shell fails. */
  recoveryFailed?: boolean
  /** True when stdout was longer than `maxOutputBytes`. */
  truncated: boolean
  /** True when stderr overflowed its cap. */
  stderrTruncated: boolean
  /** Complete-stream files for the overflowed streams, in the host one-shot tool's shape. */
  stdoutSpillPath?: string | undefined
  stderrSpillPath?: string | undefined
  /** What a rebuild could not restore, each with its reason. */
  skipped?: string[] | undefined
  /** Detached processes this session reaped while rebuilding. */
  reaped?: number | undefined
  /**
   * Set when the watchdog stopped this command because it was waiting for input no one can give it:
   * `terminal` when that was seen directly, `opaque` when the process runs with privileges the
   * session's user cannot read inside. The tool decides what to do about it and says which it was.
   */
  starved?: StarveKind | undefined
  /** How long the call had been silent when the watchdog stopped it. */
  starvedAtMs?: number | undefined
  /** True when the reading that ended the wait came through the root plane rather than the user's own. */
  starvedViaRoot?: boolean | undefined
  /** True when the process that had to be stopped was the session shell itself (a builtin reading the
   * terminal), which is interrupted rather than killed so the session survives. */
  starvedShellInterrupt?: boolean | undefined
  /**
   * True when the watchdog needed to look and every look failed — the `/proc` walk did not answer on
   * this distribution. Nothing was stopped, and the caller has to be told the check is missing rather
   * than left to conclude it ran and found nothing.
   */
  starveProbeBroken?: boolean | undefined
  /**
   * What the last look actually read, when the call reached its deadline after looks that confirmed
   * nothing. It is the difference between "the wait was examined and found ordinary" and "this
   * kernel does not expose the wait" — measured on the WSL1 runner (CI frame 37494104075), where
   * `/proc/<pid>/wchan` and `/proc/<pid>/syscall` come back empty for every process, asleep or running.
   */
  starveSaw?: string | undefined
}

/** The seam a session needs: enough of the host context to spawn a child. */
export interface WslBashSpawnHost {
  subprocess: {
    spawn(spec: unknown): SubprocessHandle
  }
}

/**
 * What the watchdog remembers while one frame is in flight, so a rule that needs two looks can have
 * the first one without the reader carrying state of its own.
 */
interface FrameWatch {
  /** When the frame went out. */
  startedAt: number
  /** The byte count the last look saw; a change means the command is talking, not waiting. */
  lastBytes: number
  /** Milliseconds-into-the-call when the last look was taken. */
  lastLookAt: number
  /** True when this frame's command runs on a pty the session created (see {@link starveOf}). */
  ownTerminal: boolean
  /** The previous look, for the "CPU is not advancing" test. */
  previous?: StarveSample | undefined
  /** How many looks came back with a completion sentinel, i.e. how many the distribution answered. */
  looks: number
  /** How many looks did not answer. All of them, with nothing seen, is the probe being broken here. */
  failed: number
  /** Whether the root-plane witness has been consulted for this frame (at most once). */
  witnessed: boolean
  /** True when the stop was decided on a reading taken through the root plane. */
  viaRoot: boolean
  /** Set once, when the command was stopped. */
  stop?: { kind: StarveKind, atMs: number, pids: number[] } | undefined
  /** Set when the frame leaves the reader's hands, so a late probe verdict cannot act on it. */
  settled?: boolean | undefined
  /** True while a look is in flight, so one frame never queues probes behind each other. */
  probing?: boolean | undefined
}

/**
 * One agent's persistent WSL shell.
 *
 * Commands are serialised: the protocol has one frame in flight, and a second writer would make
 * the first frame's records ambiguous.
 */
export class WslBashSession {
  private readonly ctx: WslBashSpawnHost
  private readonly spec: WslBashSessionSpec
  private handle: SubprocessHandle | undefined
  private exited = false
  /**
   * The code the child came back with, once it has come back. Kept because the call that ended the
   * shell has to report a code, and the only code available to it is the shell's own — which for
   * `exit 3` is the command's, since bash leaves with the status it was handed.
   */
  private exitStatus: number | undefined = undefined
  private out = Buffer.alloc(0)
  private outTruncated = false
  private outSpill: { path: string, fd: number } | undefined
  /** Absolute byte counts of each stream since the shell started, and how far the file has reached. */
  private outSeen = 0
  private outWritten = 0
  private err = Buffer.alloc(0)
  /** True once the frame in flight has written its stderr-end marker (a NUL byte) on fd 2. */
  private errEnded = false
  /** Set when the blocked process was the shell itself, so the note says the shell was restarted. */
  private shellInterrupted = false
  private errTruncated = false
  private errSpill: { path: string, fd: number } | undefined
  private errSeen = 0
  private errWritten = 0
  /**
   * Whether this frame's stderr spill file has been written to yet.
   *
   * The shell's line editor writes the line it just read to stderr, and that echo is the first
   * thing on the frame's stderr — so it is the first line of the file unless it is dropped on the
   * way in. `stripRecords` removes the records but not the echo, and `dropProtocolEcho` (which
   * does) only ever ran on the answer; measured 2026-10-11, the file's first line was
   * `… } | base64 -w0 )" # __DSH_WSL_BASH_REC`.
   */
  private errSpillStarted = false
  /** The frame in flight, for the echo filter the spill file shares with the answer. */
  private framePayload: string | undefined
  private frameStdinPayload: string | undefined
  /**
   * Stdin files staged by frames that have not yet written their completion record.
   *
   * A settled frame removed its own file before printing the record. Anything still in this set
   * when the shell is killed belongs to a frame that never reached its `rm -f`, so {@link kill}
   * removes it before any replacement shell starts.
   */
  private readonly pendingStdinPaths = new Set<string>()
  private journal = ''
  private functionsBody = ''
  private functionCount: number | undefined
  /** Readers parked in {@link waitForOutput}, resolved the moment stdout moves. */
  private readers: Array<() => void> = []
  /**
   * The frame that settled but whose state record has not been consumed yet, if any. The record is the
   * *first* thing in `out` while this is set — the buffer is consumed up to the completion record, and
   * the shell writes the state record immediately after it — so it is read from offset 0 and, until it
   * arrives, `stripRecords` already keeps it out of anything a later window would show.
   */
  private pendingState: string | undefined
  /**
   * The session shell's own pid inside the distribution, read off the last frame's state record. Zero
   * until the first frame has settled — which is also the only frame that cannot be watched.
   */
  private shellPid = 0
  /**
   * Whether the root-plane witness has ever answered for this shell. `undefined` until it is asked,
   * `false` once an attempt came back empty, so a distribution without a usable root account pays for
   * that discovery once rather than on every privileged wait.
   */
  private witnessAvailable: boolean | undefined
  private queue: Promise<void> = Promise.resolve()
  private ready: Promise<void> | undefined
  private closing: Promise<void> | undefined
  private terminating: Promise<void> | undefined

  constructor(ctx: WslBashSpawnHost, spec: WslBashSessionSpec) {
    this.ctx = ctx
    this.spec = spec
  }

  private ensureOpen(): void {
    if (this.closing) throw new Error('wsl-bash: the session is closed')
  }

  /** Every caller waits on the same bootstrap, including callers arriving while it is in flight. */
  async start(): Promise<void> {
    this.ensureOpen()
    return this.ready ??= this.bootstrap()
  }

  private async bootstrap(): Promise<void> {
    this.spawn()
    const boot = await this.execute(BOOTSTRAP_COMMAND, this.spec.bootTimeoutMs, undefined, true)
    this.ensureOpen()
    if (!boot.settled) {
      await this.kill()
      throw new Error('wsl-bash: the persistent shell did not finish its bootstrap within its deadline')
    }
    // The watchdog needs the pid from the state record written just after the bootstrap frame.
    await this.settleTail()
    this.ensureOpen()
  }

  /**
   * Run one command, recovering transparently if it wedges the shell.
   * @param command - the model's command, verbatim.
   * @param timeoutMs - this call's deadline.
   * @param signal - the caller's abort signal, if any.
   * @param ownTerminal - true when this command was wrapped onto a pseudo-terminal that the session
   *   itself created. The watchdog reads a poll wait on that terminal as unsatisfiable; on an ordinary
   *   pipe call the same reading would be indistinguishable from a network wait.
   * @param stdin - the caller's `stdin` text, when the call brought one. It travels inside the frame
   *   and becomes a file the command's stdin is redirected from (see {@link encodeFrame}); without it
   *   the command reads `/dev/null`.
   * @returns the outcome, with `restarted` set when the session had to be rebuilt.
   */
  async run(command: string, timeoutMs: number, signal?: AbortSignal, ownTerminal = false, stdin?: string): Promise<WslBashRun> {
    this.ensureOpen()
    const previous = this.queue
    const slot = Promise.withResolvers<void>()
    // Cancelling a queued call releases its own slot immediately, never its predecessor's.
    this.queue = previous.then(() => slot.promise)
    try {
      if (signal && !signal.aborted) {
        const cancelled = Promise.withResolvers<void>()
        const cancel = () => cancelled.resolve()
        signal.addEventListener('abort', cancel, { once: true })
        try {
          await Promise.race([previous, cancelled.promise])
        } finally {
          signal.removeEventListener('abort', cancel)
        }
      } else if (!signal) {
        await previous
      }
      this.ensureOpen()
      if (!signal?.aborted) await (this.ready ?? this.start())
      // A completion record can precede the exit of an otherwise idle shell.
      // Only the caller holding the queue slot may replace it. This command
      // has not been sent yet, so a failed restart can safely reject the call.
      const before = this.exited && !signal?.aborted ? await this.recover() : undefined
      this.ensureOpen()
      if (signal?.aborted) return {
        stdout: '', stderr: '', exitCode: 1, timedOut: false, aborted: true, shellExited: false,
        restarted: false, truncated: false, stderrTruncated: false,
      }
      const first = await this.execute(command, timeoutMs, signal, DEFINITION.test(command), ownTerminal, stdin)
      this.ensureOpen()
      if (first.settled) return before ? { ...first.run, ...before, restarted: true } : first.run
      // Once submitted, a command can have committed side effects even if the child died
      // before sending the completion record. Restore state for the next call only.
      if (!this.exited && first.run.aborted && signal?.aborted === true) await this.stopCancelledShell()
      try {
        const recovery = await this.recover()
        return { ...first.run, restarted: true, ...recovery }
      } catch {
        this.ensureOpen()
        return { ...first.run, recoveryFailed: true }
      }
    } finally {
      slot.resolve()
    }
  }

  /** Take the shell down and stop recovering. */
  dispose(): Promise<void> {
    return this.closing ??= this.kill().finally(() => this.closeSpills())
  }

  /** Spawn the child and attach the readers that feed the protocol. */
  private spawn(): void {
    // Recovery may have been waiting for the old child or the detached-process reaper at unload.
    this.ensureOpen()
    this.out = Buffer.alloc(0)
    this.err = Buffer.alloc(0)
    this.outTruncated = false
    this.errTruncated = false
    this.outSeen = 0
    this.outWritten = 0
    this.errSeen = 0
    this.errWritten = 0
    this.exited = false
    this.exitStatus = undefined
    // A new child means the previous frame's tail is gone with the old one; anything still parked in
    // `readers` belongs to that dead reader and must not be resolved by this child's first bytes.
    this.pendingState = undefined
    this.readers = []
    const handle = this.ctx.subprocess.spawn({
      argv: [...this.spec.argv],
      cwd: this.spec.cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: this.spec.graceMs,
      env: this.spec.env,
    })
    this.handle = handle
    handle.stdout?.on('data', (chunk: Buffer) => {
      if (this.handle !== handle) return
      this.out = Buffer.concat([this.out, chunk])
      this.outSeen += chunk.length
      // The reader is waiting on this, not on a clock: see `waitForOutput`.
      this.wakeReaders()
      const cap = this.spec.maxOutputBytes * 2
      if (this.out.length > cap) {
        // The record we are waiting for is at the END of the stream, so the head is what goes — and
        // "goes" means into the spill file, because a model that asked for `seq 1 200000` should not
        // lose the head of it.
        const cut = this.out.length - cap
        this.spill('stdout', this.out, cut)
        this.out = this.out.subarray(cut)
        this.outTruncated = true
      }
    })
    handle.stderr?.on('data', (chunk: Buffer) => {
      if (this.handle !== handle) return
      // The frame's own stderr-end marker: everything the command wrote to fd 2 was written before it.
      // Only that one byte is protocol; a NUL the command wrote is its data and survives.
      const { kept, markerSeen } = splitStderrMarker(chunk)
      if (markerSeen) this.errEnded = true
      this.err = Buffer.concat([this.err, kept])
      this.errSeen += kept.length
      this.wakeReaders()
      const cap = this.spec.maxOutputBytes * 2
      if (this.err.length > cap) {
        // Drop from the start up to the next line boundary: a frame's echo must never reach the
        // reader as two half-lines, because the half that carries the payload is the only half the
        // filter can recognise.
        const from = this.err.length - this.spec.maxOutputBytes
        const boundary = this.err.indexOf(0x0a, from < 0 ? 0 : from)
        const cut = boundary < 0 ? this.err.length - cap : boundary + 1
        this.spill('stderr', this.err, cut)
        this.err = this.err.subarray(cut)
        this.errTruncated = true
      }
    })
    void handle.done.then(
      (outcome) => { this.exited = true; this.exitStatus = outcome?.exitCode ?? undefined; this.wakeReaders() },
      () => { this.exited = true; this.wakeReaders() },
    )
  }

  /** Append the bytes of the current window that have not reached the stream's spill file yet. */
  private spillWindow(key: 'stdout' | 'stderr', buffer: Buffer, upto: number): void {
    const isOut = key === 'stdout'
    const target = isOut ? this.outSpill : this.errSpill
    if (target === undefined) return
    const streamStart = (isOut ? this.outSeen : this.errSeen) - buffer.length
    const written = isOut ? this.outWritten : this.errWritten
    const from = Math.max(written, streamStart)
    const to = streamStart + upto
    if (to <= from) return
    let bytes = stripRecords(buffer.subarray(from - streamStart, upto))
    // The frame's own echo is the first line of the frame's stderr, so it is dropped here with the
    // same predicate the answer uses — the file is the answer's complete stream, not a place protocol
    // bytes are allowed to survive.
    if (!isOut && !this.errSpillStarted) {
      this.errSpillStarted = true
      bytes = dropLeadingFrameEcho(bytes, this.framePayload, this.frameStdinPayload)
    }
    try {
      writeSync(target.fd, bytes)
    } catch {
      // A spill failure leaves the result with `truncated` and no path, which is what the host's own
      // reader does (`Spill failures reach the plugin logger; the log line is the only trace`).
    }
    if (isOut) this.outWritten = to
    else this.errWritten = to
  }

  /** Start the file for a stream that has just overflowed, and write the bytes leaving memory. */
  private spill(key: 'stdout' | 'stderr', buffer: Buffer, cut: number): void {
    if ((key === 'stdout' ? this.outSpill : this.errSpill) === undefined) this.openSpill(key)
    this.spillWindow(key, buffer, cut)
  }

  /** Create the spill file, named the way the host's one-shot tool names its own. */
  private openSpill(key: 'stdout' | 'stderr'): { path: string, fd: number } {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-subprocess-'))
    const path = join(directory, `dsh-subprocess-${process.pid}-${key === 'stdout' ? 1 : 2}-${this.spec.sessionToken}-${key}.log`)
    const created = { path, fd: openSync(path, 'wx', 0o600) }
    if (key === 'stdout') this.outSpill = created
    else this.errSpill = created
    return created
  }

  /** Close the spill files, which is also what makes a rebuilt session stop writing into the old ones. */
  private closeSpills(): void {
    for (const record of [this.outSpill, this.errSpill]) {
      if (record === undefined) continue
      try { closeSync(record.fd) } catch { /* already gone */ }
    }
    this.outSpill = undefined
    this.errSpill = undefined
  }

  /**
   * Write one frame and wait for its records.
   * @param ownTerminal - whether this command runs on a pseudo-terminal the session created.
   * @returns the run, plus whether the shell answered at all.
   */
  private async execute(command: string, timeoutMs: number, signal: AbortSignal | undefined,
    forceFunctions = false, ownTerminal = false, stdinText?: string):
    Promise<{ run: WslBashRun; settled: boolean }> {
    this.ensureOpen()
    const handle = this.handle
    const stdin = handle?.stdin
    if (handle === undefined || stdin === undefined) {
      throw new Error('wsl-bash: the session has no stdin to write to')
    }
    // Whatever has arrived of the previous frame's state record is collected here — opportunistically,
    // and never waited for: that wait is for a journal only a *future* rebuild will read, so `rebuild`
    // is where it belongs (a call that waited here paid ~25 ms for nothing).
    if (process.env.DSH_WSL_TRACE === '1') console.error(`[trace] start shellPid=${this.shellPid} pending=${String(this.pendingState !== undefined)} out=${this.out.length}`)
    this.drainState()
    if (process.env.DSH_WSL_TRACE === '1') console.error(`[trace] drained shellPid=${this.shellPid} pending=${String(this.pendingState !== undefined)} out=${this.out.length}`)
    // This frame's stderr-end marker has not been seen yet; the settle path waits for it.
    this.errEnded = false
    this.shellInterrupted = false
    // Each frame gets a fresh echo filter for its own spill file.
    this.errSpillStarted = false
    // A spill file belongs to one command. Left open across commands, the second call's answer would
    // carry the first call's `full output` path — measured in `bash-parity-real`, where every probe
    // after a 200 000-line one reported a spill.
    this.closeSpills()
    this.outSeen = this.out.length
    this.outWritten = 0
    this.errSeen = this.err.length
    this.errWritten = 0
    // `-1` is a function count no shell can report, which is how "send the bodies whatever the
    // count" reaches the frame; `this.functionCount` asks the shell to compare and stay quiet.
    const frame = encodeFrame(command, forceFunctions ? -1 : this.functionCount, stdinText)
    const armed = deadline(signal, timeoutMs, 'WSL_BASH_TIMEOUT')
    // The watchdog's memory for this frame: when it last saw a byte, when it last looked, and what
    // the look found. Only a frame whose shell pid is known can be watched, because the look walks
    // that pid's descendants.
    const watch: FrameWatch = { startedAt: Date.now(), lastBytes: this.out.length + this.err.length, lastLookAt: 0, ownTerminal, looks: 0, failed: 0, witnessed: false, viaRoot: false }
    this.framePayload = frame.payload
    this.frameStdinPayload = frame.stdinPayload
    if (frame.stdinPath !== undefined) this.pendingStdinPaths.add(frame.stdinPath)
    stdin.write(frame.line)
    for (;;) {
      const done = readCompletion(this.out, frame.nonce)
      if (done !== undefined) {
        // The shell ran its own `rm -f` before writing this completion record; nothing to clean.
        if (frame.stdinPath !== undefined) this.pendingStdinPaths.delete(frame.stdinPath)
        // stderr travels on its own pipe, so the completion record on stdout can arrive first: the wait
        // has to happen **before** either stream is taken, or it waits for nothing (measured on the src
        // plane: `echo oops >&2` came back `(no output)` and those bytes landed in the next call's
        // window).
        await this.settleStderr()
        // Both spills are taken **after** that wait, and to the whole window. WSL1 measured the stdout
        // arm: `seq 1 200000` produced a spill file holding 194341 of the 200000 lines, while WSL2
        // produced all 200000. The two differ only in how finely the 9P pipe fragments the stream, so
        // the extra chunks that arrive *during* the stderr wait are the ones missing — they were below
        // `recordStart` when the spill was taken, and above it by the time the slice was read, so they
        // reached neither the answer nor the file. 36 kB, about half a pipe chunk.
        //
        // The stderr arm had the same defect and kept it longer, because its spill sat *before* the
        // wait: measured 2026-10-11 on this machine, a `seq 1 200000 >&2` file held 1 011 753 of
        // 1 288 895 bytes and ended mid-number, while the answer — which `takeStderr` reads after the
        // wait — had the tail. What was still in flight reached the model and never the file.
        //
        // `this.out.length`, not `done.recordStart`: the record is still in the window, and the slice
        // below strips it, so spilling to the record's offset throws away the bytes after it rather than
        // the record. What the model is told the file holds has to be what the file holds.
        this.spillWindow('stderr', this.err, this.err.length)
        this.spillWindow('stdout', this.out, this.out.length)
        const stdout = stripRecords(this.out.subarray(0, done.recordStart)).toString('utf8')
        const stderr = this.takeStderr(frame.payload, frame.stdinPayload)
        const truncated = this.outTruncated
        // Captured before the reset below, exactly as `truncated` is: the run has to report the
        // overflow this call performed, not the state after it was cleared. Hardcoding `false` here is
        // how a 1.29 MB stderr came back as `truncated: false` with a spill file beside it.
        const stderrTruncated = this.errTruncated
        this.out = this.out.subarray(done.nextOffset)
        this.outTruncated = false
        this.errTruncated = false
        // The state record (5 564 bytes and ~25 ms of the shell's own work, measured) is written after
        // this one and is only needed by a *future* rebuild, so the call settles now and the state is
        // collected between calls. It sits at the front of the remaining buffer until it arrives, where
        // `stripRecords` already keeps it out of anything a later window shows.
        this.pendingState = frame.nonce
        this.drainState()
        watch.settled = true
        armed[Symbol.dispose]()
        return {
          settled: true,
          run: {
            stdout, stderr, exitCode: done.status, timedOut: false, aborted: false, shellExited: false, restarted: false,
            truncated, stderrTruncated, ...this.spillPaths(), ...this.starvedFields(watch),
          },
        }
      }
      const caused = armed.signal.aborted
      const timedOut = timeoutOf(armed.signal, 'WSL_BASH_TIMEOUT') !== undefined
      // A deadline that killed the shell is the call's own ending, not the command asking for one.
      const shellExited = this.exited && !caused && !timedOut
      if (caused || this.exited) {
        armed[Symbol.dispose]()
        this.spillWindow('stderr', this.err, this.err.length)
        this.spillWindow('stdout', this.out, this.out.length)
        watch.settled = true
        return {
          settled: false,
          run: {
            stdout: stripRecords(this.out).toString('utf8'),
            stderr: this.takeStderr(frame.payload, frame.stdinPayload),
            exitCode: timedOut ? -1 : (this.exitStatus ?? 1),
            timedOut,
            // A frame the watchdog stopped is neither a deadline nor a caller abort: the caller cancelled
            // nothing, and a builtin that blocked the shell has to reach the tool's retry path (measured:
            // reporting it as `aborted` made the live gate abort its own run).
            //
            // A shell that ended is the same mistake in the other direction: the command asked for it, so
            // the call has an answer — its own output, and the code the shell left by.
            aborted: !timedOut && watch.stop === undefined && !shellExited,
            shellExited,
            restarted: false,
            truncated: this.outTruncated,
            stderrTruncated: this.errTruncated,
            ...this.spillPaths(),
            ...this.starvedFields(watch),
          },
        }
      }
      // The look is not awaited: a probe costs 200–280 ms and would otherwise hold this reader still
      // while a record is already on the wire (measured: a silent `sleep 3` answered 0.27 s late that
      // way). It is fired and its verdict applied when it lands.
      this.watchFrame(watch)
      await this.waitForOutput(POLL_MS)
    }
  }

  /** Resolve every reader waiting on output, so a record is noticed the moment it arrives. */
  private wakeReaders(): void {
    const waiting = this.readers
    this.readers = []
    for (const resolve of waiting) resolve()
  }

  /**
   * Wait for stdout to move, or for the poll interval to pass.
   *
   * The reader used to sleep a fixed 20 ms between checks, which put up to that much latency on every
   * call on top of whatever the shell needed. Waking on arrival removes it; the timer stays as the
   * safety net for the cases where nothing more will arrive (a timeout, a probe verdict, a death).
   * @param ms - the longest to wait without any output.
   */
  private waitForOutput(ms: number): Promise<void> {
    return new Promise<void>(resolve => {
      const done = (): void => { clearTimeout(timer); resolve() }
      const timer = setTimeout(() => {
        this.readers = this.readers.filter(reader => reader !== done)
        resolve()
      }, ms)
      this.readers.push(done)
    })
  }

  /**
   * Wait for the frame's stderr-end marker before a settled call reports its answer.
   *
   * stdout carries the completion record and stderr carries half the answer, on two pipes with no order
   * between them, so "the command is over" and "its stderr has arrived" are not the same instant. The
   * frame writes one NUL byte on stderr after everything else, so this waits for an event, not for a
   * guess about how long a pipe takes; without it a cell measured `(no output)` where a command wrote
   * `oops` to fd 2, with those bytes landing in the *next* call's window.
   */
  private async settleStderr(): Promise<void> {
    const until = Date.now() + 100
    while (!this.closing && !this.errEnded && Date.now() < until) await this.waitForOutput(2)
  }

  /**
   * Consume the state record of the frame that just settled, when it has arrived.
   *
   * Called right after settling and again before the next frame goes out, so the journal is up to date
   * without any call paying for it.
   */
  private drainState(): void {
    const nonce = this.pendingState
    if (nonce === undefined || this.out.length === 0) return
    const state = readStateRecord(this.out, nonce, 0)
    if (state === undefined) return
    this.journal = this.journalWithFunctions(state.state)
    this.functionCount = functionCountOf(state.state) ?? this.functionCount
    this.shellPid = shellPidOf(state.state) ?? this.shellPid
    this.out = this.out.subarray(state.nextOffset)
    this.pendingState = undefined
  }

  /**
   * Wait for a previous frame's state record before the next one is written.
   *
   * Keep the last complete journal if the shell exits before its state record arrives.
   */
  private async settleTail(): Promise<void> {
    if (this.pendingState === undefined) return
    const until = Date.now() + 1_000
    this.drainState()
    while (!this.closing && !this.exited && this.pendingState !== undefined && Date.now() < until) {
      await this.waitForOutput(20)
      this.drainState()
    }
  }

  /**
   * Look once, and stop the command if the look says it is waiting for a keyboard.
   *
   * Rate-limited by {@link PROBE_EVERY_MS} and only started after {@link FIRST_PROBE_MS} of silence,
   * because the look is a second `wsl.exe` and was measured to cost 200–280 ms. A frame that has
   * written bytes at all is not waited on: the watchdog only ever fires on a call that is silent.
   *
   * The look itself is **not awaited**: it is fired here and its verdict is applied by
   * {@link applyLook} whenever it lands, so the reader keeps consuming output while a probe runs. That
   * is worth about 0.25 s on a silent command (measured: `sleep 3` used to answer 0.27 s late).
   * @param watch - this frame's watchdog state.
   */
  private watchFrame(watch: FrameWatch): void {
    if (this.shellPid === 0 || this.spec.reaperArgv.length === 0) return
    if (watch.stop !== undefined || watch.settled === true || watch.probing === true) return
    const elapsed = Date.now() - watch.startedAt
    const bytes = this.out.length + this.err.length
    if (bytes !== watch.lastBytes) {
      watch.lastBytes = bytes
      watch.lastLookAt = elapsed
      watch.previous = undefined
      return
    }
    if (elapsed < FIRST_PROBE_MS) return
    // The first looks are the ones that decide; a command that has been silent for many seconds is
    // sampled slowly rather than shelling out 150 times a minute (see `LOOKS_BEFORE_SLOWING`).
    const cadence = watch.looks < LOOKS_BEFORE_SLOWING ? PROBE_EVERY_MS : PROBE_SLOW_MS
    if (elapsed - watch.lastLookAt < cadence) return
    watch.lastLookAt = elapsed
    watch.probing = true
    void this.probeStarve(watch, elapsed)
      .then(sample => this.applyLook(watch, sample, elapsed))
      .catch(() => undefined)
      .finally(() => { watch.probing = false })
  }

  /**
   * Apply one look's verdict: classify it, let the root plane settle a privileged wait, and stop the
   * command when the reading and its window agree.
   * @param watch - this frame's watchdog state.
   * @param sample - the rows the pass read, or undefined when the pass did not answer.
   * @param elapsed - how long the call had been in flight when the look was taken.
   */
  private async applyLook(watch: FrameWatch, sample: StarveSample | undefined, elapsed: number): Promise<void> {
    if (this.closing || sample === undefined || watch.settled === true || watch.stop !== undefined) return
    let kind = starveOf(watch.previous, sample, watch.ownTerminal)
    // The rows that justify the verdict: the user-plane pass, unless it is the witness that settles it —
    // there the user-plane rows are the unreadable ones (`sudo` shows `wchan=0 tty=-1`), so stopping "the
    // pids in the sample" would stop nothing (measured: the call then ran to its 25 s deadline).
    let culprits = sample
    watch.previous = sample
    if (kind === undefined) return
    // A privileged wait hides its own `/proc` entries, so the user plane can only call it unconfirmable.
    // One pass as the distribution's root settles it: either the terminal read is really there — in
    // which case this is the confirmed reading and acts at once — or the root plane read the wait and it
    // is something else, in which case nothing is stopped at all. That is what replaced waiting eight
    // seconds to be sure, and it is why the unconfirmable window can be as short as it is.
    if (kind === 'opaque' && !watch.witnessed && this.witnessAvailable !== false) {
      watch.witnessed = true
      const witness = await this.probeOnce(this.spec.witnessArgv, elapsed)
      // One failed attempt is enough to stop trying: a distribution without a usable root account would
      // otherwise pay a failed spawn on every privileged wait, and the reading it falls back to is the
      // same one that governs when root answers nothing.
      this.witnessAvailable = witness !== undefined
      const verdict = confirmsTerminalRead(witness)
      if (verdict === true) {
        kind = 'terminal'
        watch.viaRoot = true
        if (witness !== undefined) culprits = witness
      }
      else if (verdict === false) return
    }
    if (this.closing || watch.settled || watch.stop) return
    const pids = culpritPids(culprits, kind, watch.ownTerminal)
    // On Bash 5.1 a builtin with its own read timeout can be in the same
    // terminal wait as an indefinite read. Give the session shell longer
    // to finish before killing it and replaying the entire command.
    const minimumWait = pids.includes(this.shellPid) ? SHELL_TERMINAL_WAIT_MS : MIN_WAIT_MS[kind]
    if (elapsed < minimumWait || pids.length === 0) return
    watch.stop = { kind, atMs: elapsed, pids }
    await this.stopJob(pids)
  }

  /** The run fields that carry a watchdog stop, or nothing when there was none. */
  private starvedFields(watch: FrameWatch):
  Pick<WslBashRun, 'starved' | 'starvedAtMs' | 'starvedViaRoot' | 'starvedShellInterrupt' | 'starveProbeBroken' | 'starveSaw'> {
    if (watch.stop !== undefined) {
      return {
        starved: watch.stop.kind, starvedAtMs: watch.stop.atMs, starvedViaRoot: watch.viaRoot,
        ...(this.shellInterrupted ? { starvedShellInterrupt: true } : {}),
      }
    }
    // Looked and never got an answer: the check is not running here, which is a fact the caller needs.
    if (watch.looks === 0 && watch.failed > 0) return { starveProbeBroken: true }
    // Looked, got answers, and none of them confirmed a wait: say what was seen, because "timed out"
    // alone reads as though the wait had been examined and found ordinary.
    const saw = describeRows(watch.previous)
    if (saw !== '') return { starveSaw: saw }
    // And when there is nothing to show, that is itself the finding: on the WSL1 frame the walk
    // answered and reported no children at all, which no earlier note distinguished from a look that
    // never ran. The pid goes in because the walk cannot start without it.
    if (watch.looks > 0) {
      return { starveSaw: `the walk answered ${watch.looks} time(s) and reported no child processes (shell pid ${this.shellPid ?? 'unknown'})` }
    }
    return { starveSaw: `no look ran before the deadline (shell pid ${this.shellPid ?? 'unknown'})` }
  }

  /**
   * One pass of the `/proc` walk, run as the session's own user in a process of its own.
   * @param watch - this frame's counters, so "the probe never answered" can be told to the caller.
   * @param atMs - how long the call has been in flight.
   * @returns the rows it read, or undefined when the pass did not answer — a probe that did not answer
   *   is never read as "nothing is waiting", and the run says so.
   */
  private async probeStarve(watch: FrameWatch, atMs: number): Promise<StarveSample | undefined> {
    const sample = await this.probeOnce(this.spec.reaperArgv, atMs)
    if (sample === undefined) watch.failed += 1
    else watch.looks += 1
    return sample
  }

  /**
   * One probe pass through whichever plane is asked for.
   * @param argv - the argv prefix the probe travels on (the session's own user, or root for a witness).
   * @param atMs - how long the call has been in flight.
   * @returns the rows it read, or undefined when that plane did not answer.
   */
  private async probeOnce(argv: readonly string[], atMs: number): Promise<StarveSample | undefined> {
    if (argv.length === 0) return undefined
    const env: Record<string, string> = { ...this.spec.env }
    delete env.DSH_WSL_SESSION
    let text = ''
    try {
      const handle = this.ctx.subprocess.spawn({
        argv: [...argv, probeScript(this.shellPid)],
        cwd: this.spec.cwd,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' },
        graceMs: this.spec.graceMs,
        env,
      })
      handle.stdout?.on('data', (chunk: Buffer) => { text += chunk.toString('utf8') })
      await handle.done.catch(() => undefined)
    } catch {
      return undefined
    }
    return text.includes(PROBE_DONE_SENTINEL) ? parseProbe(text, atMs) : undefined
  }

  /**
   * Stop the processes the probe just named, and nothing else.
   * @param pids - the descendant ids from the last pass.
   */
  private async stopJob(pids: readonly number[]): Promise<void> {
    const env: Record<string, string> = { ...this.spec.env }
    delete env.DSH_WSL_SESSION
    // A *builtin* reading the terminal blocks the shell itself, and no signal frees it: SIGINT is caught
    // and the read syscall is restarted (measured — `kill -INT` left the call running to its deadline),
    // SIGTSTP stops the shell, and only SIGKILL ends it. So the shell is stopped like any other pid and
    // the session restarts around the call, which is what `starved` tells the tool to work with.
    if (pids.includes(this.shellPid)) this.shellInterrupted = true
    const scripts = [stopScript(pids)]
    for (const script of scripts) {
      try {
        const handle = this.ctx.subprocess.spawn({
          argv: [...this.spec.reaperArgv, script],
          cwd: this.spec.cwd,
          stdio: { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
          graceMs: this.spec.graceMs,
          env,
        })
        await handle.done.catch(() => undefined)
      } catch {
        // Nothing to report: the frame's own deadline still governs.
      }
    }
  }

  /** The complete-stream files, if either stream ever overflowed, in the host's field names. */
  private spillPaths(): Pick<WslBashRun, 'stdoutSpillPath' | 'stderrSpillPath'> {
    return {
      ...(this.outSpill === undefined ? {} : { stdoutSpillPath: this.outSpill.path }),
      ...(this.errSpill === undefined ? {} : { stderrSpillPath: this.errSpill.path }),
    }
  }

  /**
   * The state record of a settled frame, with the function bodies carried forward.
   *
   * The frame only pays for `declare -f` when the function count moved (measured: 61 kB of rc
   * functions), which means the *next* record has no functions section at all. Replacing the journal
   * wholesale lost them — measured: after one more command and a rebuild, 91 rc functions came back
   * and the function defined two calls earlier did not. So the bodies live in their own field and are
   * re-attached to every journal until a newer snapshot replaces them.
   */
  private journalWithFunctions(state: string): string {
    const sections = parseState(state)
    if (process.env.DSH_WSL_TRACE === '1') {
      console.error(`[trace] state record: functions section=${String(sections.functions !== undefined)} `
        + `bodies=${Buffer.byteLength((sections.functions ?? []).join('\n'))} markers=${JSON.stringify((sections.functions ?? []).filter(line => line.startsWith('#dsh-functions-')))}`)
    }
    if (sections.functions !== undefined) {
      this.functionsBody = sections.functions.join('\n')
      return state
    }
    return this.functionsBody === '' ? state : `${state}\n#dsh-section functions\n${this.functionsBody}`
  }

  /**
   * A marker or a closed pipe completes even an unterminated line.
   * Until then only hand complete lines to the echo filter.
   *
   * The shell echoes each frame line to stderr, and the pipe can deliver that echo in pieces, so a
   * window cut at a byte offset can start in the middle of an echo — and the half without the
   * payload in it is unrecognisable as protocol. That is how every real Desktop call came back
   * with a fragment of its own framing in `[stderr]`. Cutting at line boundaries instead means the
   * filter always sees a whole echo line, whose tags identify it whatever frame wrote it.
   *
   * @param payload - the frame in flight's payload, for the case where the echo is one line.
   * @param stdinPayload - that frame's stdin payload, which is part of the same echoed line.
   * @returns the completed, filtered stderr for this call.
   */
  private takeStderr(payload: string, stdinPayload?: string): string {
    const boundary = this.errEnded || this.exited ? this.err.length - 1 : this.err.lastIndexOf(0x0a)
    if (boundary < 0) return ''
    const window = this.err.subarray(0, boundary + 1).toString('utf8')
    this.err = this.err.subarray(boundary + 1)
    return dropProtocolEcho(window, payload, stdinPayload)
  }

  /** Leave the session able to bootstrap again even if replacement fails mid-restore. */
  private async recover() {
    try {
      const recovery = await this.rebuild()
      this.ensureOpen()
      if (this.exited) throw new Error('wsl-bash: the replacement shell exited during recovery')
      return recovery
    } catch (error) {
      await this.kill().catch(() => undefined)
      this.ready = undefined
      throw error
    }
  }

  /**
   * Replace a stopped or wedged child and restore the last complete journal.
   * @returns what the replay could not restore, and how many detached processes were reaped.
   */
  private async rebuild(): Promise<{ skipped?: string[] | undefined, reaped?: number | undefined }> {
    // The last frame's state record may still be on the wire; this is the moment it is worth waiting
    // for, because the replay below is built out of it. A rebuild already costs a shell boot, so a few
    // tens of milliseconds here cannot be seen — and no ordinary call pays it any more.
    await this.settleTail()
    const restore = restoreChunks(this.journal)
    if (process.env.DSH_WSL_TRACE === '1') {
      console.error(`[trace] rebuild: chunks=${restore.chunks.length} `
        + `functions chunk=${String(restore.chunks.some(chunk => chunk.includes('()')))} skipped=${JSON.stringify(restore.skipped)}`)
    }
    await this.kill()
    this.closeSpills()
    this.ensureOpen()
    const reaped = await this.reapDetached()
    this.spawn()
    this.functionCount = undefined
    // Each chunk is its own frame, and only the last one pays for a function snapshot.
    for (const [index, chunk] of restore.chunks.entries()) {
      if (this.exited) throw new Error('wsl-bash: the replacement shell exited during recovery')
      const restored = await this.execute(chunk, this.spec.bootTimeoutMs, undefined, index === restore.chunks.length - 1)
      if (!restored.settled) throw new Error('wsl-bash: the replacement shell did not answer')
    }
    await this.settleTail()
    return {
      skipped: restore.skipped.length > 0 ? restore.skipped : undefined,
      reaped: reaped > 0 ? reaped : undefined,
    }
  }

  /**
   * Stop processes this session started that outlived its shell.
   *
   * Measured: killing `wsl.exe` takes its shell's ordinary children with it (0 survivors), but a
   * command that detached itself (`setsid`, `nohup … &`) survives (2/2). Left alone, every wedged
   * call would accumulate a process for the rest of the distribution's life. The reaper matches the
   * `DSH_WSL_SESSION` token this session puts in its children's environment, not a command name —
   * `pkill -f sleep` would stop a process the user started in another terminal, which is the
   * mis-kill the positive control in `bash-session-real` exists to catch.
   * @returns how many processes were stopped.
   */
  private async reapDetached(): Promise<number> {
    if (this.spec.reaperArgv.length === 0) return 0
    const script = `n=0; for p in /proc/[0-9]*; do if grep -qa 'DSH_WSL_SESSION=${this.spec.sessionToken}' "$p/environ" 2>/dev/null; then pid=${'${p#/proc/}'}; kill -9 "$pid" 2>/dev/null && n=$((n+1)); fi; done; printf 'REAPED=%s\\n' "$n"`
    const env: Record<string, string> = { ...this.spec.env }
    // The reaper must not carry the token it is looking for, or it would find itself.
    delete env.DSH_WSL_SESSION
    let text = ''
    try {
      const handle = this.ctx.subprocess.spawn({
        argv: [...this.spec.reaperArgv, script],
        cwd: this.spec.cwd,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' },
        graceMs: this.spec.graceMs,
        env,
      })
      handle.stdout?.on('data', (chunk: Buffer) => { text += chunk.toString('utf8') })
      await handle.done.catch(() => undefined)
    } catch {
      return 0
    }
    return Number(/REAPED=(\d+)/.exec(text)?.[1] ?? '0')
  }

  /**
   * Stop the Linux shell before the Windows launcher. On WSL1 the launcher
   * can interrupt the foreground child before the shell, letting a following
   * command run while cancellation is already under way.
   */
  private async stopCancelledShell(): Promise<void> {
    const { sessionToken, reaperArgv, bootTimeoutMs, graceMs } = this.spec
    const pid = this.shellPid
    if (reaperArgv.length === 0 || !Number.isSafeInteger(pid) || pid <= 1 || !/^[\w-]+$/.test(sessionToken)) return
    // environ is NUL-delimited. Require the entire entry so a different token,
    // a token prefix, or a value belonging to another variable cannot match.
    const script = `if grep -Fzxq -- 'DSH_WSL_SESSION=${sessionToken}' /proc/${pid}/environ 2>/dev/null; then kill -KILL -- ${pid}; fi`
    const env: Record<string, string> = { ...this.spec.env }
    delete env.DSH_WSL_SESSION
    const watchdog = deadline(undefined, bootTimeoutMs, 'WSL_BASH_CANCEL_SHELL')
    try {
      const handle = this.ctx.subprocess.spawn({
        argv: [...reaperArgv, script],
        cwd: this.spec.cwd,
        env,
        stdio: { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
        graceMs,
        signal: watchdog.signal,
      })
      await handle.done
    } catch {
      // The normal launcher teardown and detached-process reaper still run.
    } finally {
      watchdog[Symbol.dispose]()
    }
  }

  /** Terminate the current child, wait for it to go, then clear stdin files of frames that never settled. */
  private kill(): Promise<void> {
    // Recovery and disposal can overlap. Staged stdin must outlive the same child in both paths.
    return this.terminating ??= this.terminateChild().finally(() => { this.terminating = undefined })
  }

  private async terminateChild(): Promise<void> {
    const handle = this.handle
    this.handle = undefined
    if (handle !== undefined) {
      handle.terminate()
      await handle.done.catch(() => undefined)
    }
    // Runs even when the child was already gone (`handle === undefined`): staged files outlive it.
    await this.removeStagedStdin()
  }

  /**
   * Remove stdin files of frames killed before they could run their own `rm -f`.
   *
   * Only called after the session shell itself has been terminated (or is already gone), so a
   * running command can never be given an empty stdin file underneath it. Runs before `rebuild()`
   * spawns the replacement shell, and is bounded by its own deadline so cleanup can never hold
   * `dispose()` or `run()` open. Best effort: a failed cleanup is swallowed rather than masking
   * the call's own outcome, and staged names are nonce-derived so leftovers are attributable.
   */
  private async removeStagedStdin(): Promise<void> {
    if (this.pendingStdinPaths.size === 0) return
    const paths = [...this.pendingStdinPaths]
    this.pendingStdinPaths.clear()
    if (this.spec.reaperArgv.length === 0) return
    const script = `rm -f -- ${paths.map(path => `'${path}'`).join(' ')}`
    const env: Record<string, string> = { ...this.spec.env }
    // Like every other helper here, it must not carry the session token it helps clean up after.
    delete env.DSH_WSL_SESSION
    const watchdog = deadline(undefined, this.spec.bootTimeoutMs, 'WSL_BASH_STDIN_CLEANUP')
    try {
      const handle = this.ctx.subprocess.spawn({
        argv: [...this.spec.reaperArgv, script],
        cwd: this.spec.cwd,
        env,
        stdio: { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
        graceMs: this.spec.graceMs,
        signal: watchdog.signal,
      })
      await handle.done.catch(() => undefined)
    } catch {
      // A host that cannot spawn the cleanup leaves at most the nonce-named file; never mask kill.
    } finally {
      watchdog[Symbol.dispose]()
    }
  }
}

/** What a boot-time readiness probe concluded. */
export interface WslBashProbeResult {
  ready: boolean
  detail: string
}

/**
 * Start a session, run one computed command through it, and take it down again.
 *
 * This is the question the mount decision actually needs answered: not "can a child be spawned"
 * but "does a command come back". The host's own PTY probe could pass a world in which every call
 * hung, which is exactly how issue #51 reached a user, so the probe here drives the same protocol
 * the tool will use and requires the computed answer rather than any recognizable text.
 *
 * @param host - the subprocess seam.
 * @param spec - the session spec the world would mount.
 * @param budgetMs - the ceiling for boot plus one command.
 * @returns whether the session is usable, with the reading that decided it.
 */
export async function probeWslBashSession(
  host: WslBashSpawnHost,
  spec: WslBashSessionSpec,
  budgetMs = 20_000,
): Promise<WslBashProbeResult> {
  const seed = Math.floor(Math.random() * 900) + 100
  const expected = `dshwslbash${seed * 2}`
  const session = new WslBashSession(host, spec)
  const started = Date.now()
  try {
    await session.start()
    const run = await session.run(`echo dshwslbash$(( ${seed} * 2 ))`, Math.max(1_000, budgetMs - (Date.now() - started)))
    if (run.stdout.includes(expected)) {
      return { ready: true, detail: `session came up and round-tripped a computed command in ${Date.now() - started}ms` }
    }
    return { ready: false, detail: `the session answered but not with the computed value (stdout ${JSON.stringify(run.stdout.slice(0, 80))})` }
  } catch (error) {
    return { ready: false, detail: `the session did not come up: ${String(error instanceof Error ? error.message : error).slice(0, 160)}` }
  } finally {
    await session.dispose().catch(() => undefined)
  }
}
