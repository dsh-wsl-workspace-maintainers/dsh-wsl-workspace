/**
 * Change observation for the `ctx.fs` seam by polling, because the 9P share
 * cannot start a filesystem watcher: the host answers `EISDIR` for
 * `fs.watch` on a `\\wsl.localhost\…` path, and the inherited watcher would
 * hand a Linux path to a Windows watcher anyway. The skill catalog already
 * polls for the same reason (`host/wsl-skills.ts`); this is the file side.
 *
 * A poll compares a signature string, so one implementation serves both a file
 * (identity, size, modification time) and a directory (its direct entry names).
 * The directory shape is deliberately narrower than the base class's watcher:
 * chokidar at `depth: 0` also reports a direct child whose *content* changed,
 * while this poll sees only the name set — a file inside the directory has to
 * be watched itself for its contents to be observed.
 *
 * @module dsh-wsl-workspace/shared/poll-watch
 */

import { lstat, readdir } from 'node:fs/promises'

/** Reads the value two polls compare; equal strings mean the target has not moved. */
export type Signature = () => Promise<string>

/**
 * A file's change signature. A missing file reads as `-`, so a removal and a
 * later re-appearance are both changes rather than a failed poll.
 * @param path - the file to read.
 * @returns the signature reader.
 */
export function fileSignature(path: string): Signature {
  return async () => {
    try {
      const info = await lstat(path)
      // `ctime` moves with the write even when a caller preserves `mtime`; a
      // same-size rewrite inside one timestamp tick stays invisible, which
      // metadata polling cannot fix.
      return `${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.ino}:${info.mode}`
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '-'
      throw error
    }
  }
}

/**
 * A directory's change signature: its direct entry names, sorted. A file inside
 * the directory changing its content is not a directory change, the same rule
 * the base class's watcher applies at `depth: 0`.
 * @param path - the directory to list.
 * @returns the signature reader.
 */
export function directorySignature(path: string): Signature {
  return async () => {
    try {
      return (await readdir(path)).sort().join('\n')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '-'
      throw error
    }
  }
}

/** One observation: how often to read, what to read, and where to report. */
export interface PollWatchOptions {
  /** Milliseconds between signature reads. */
  intervalMs: number
  /** A suspended watch returns undefined. Its first real read requests a refresh. */
  signature: () => Promise<string | undefined>
  /**
   * An observed change. Called with no argument only.
   *
   * A read failure is never delivered here after observation started, even though the signature
   * reader may throw: the one consumer this feed has (`dsh-api-workspace-files`) treats a failing
   * `changed` as terminal — it aborts the watch and the client ends that target's feed for good —
   * so a transient 9P blip delivered as an error would silently stop automatic refresh until the
   * preview is reopened. A failing read is therefore a tick that observed nothing: the last good
   * signature stands and the next tick tries again. A target that cannot be read at all still
   * rejects `pollWatch` itself, which is the `dsh-fs` contract for a provider that cannot watch.
   */
  changed: (error?: Error) => void
}

/**
 * Poll a target until the returned close runs. Resolves once the first
 * signature is read, so an unreadable target rejects the way a watcher that
 * cannot start does; after that a failing read is retried on the next tick and
 * is never reported as a change (see `changed`).
 * @param options - the interval, the signature reader and the change callback.
 * @returns the async close that stops polling.
 */
export async function pollWatch(options: PollWatchOptions): Promise<() => Promise<void>> {
  const { intervalMs, signature, changed } = options
  let current = await signature()
  // A mutable box rather than a `let`: TypeScript narrows a `let` to `false` after the first check
  // and then rejects the post-await re-check as unreachable, which is exactly the interleaving the
  // close has to defend against.
  const state = { closed: false }
  let timer: NodeJS.Timeout | undefined

  const schedule = () => {
    if (state.closed) return
    timer = setTimeout(tick, intervalMs)
    // An observation must not keep the host process alive on its own.
    timer.unref?.()
  }

  const tick = async () => {
    if (state.closed) return
    let next: string | undefined
    try {
      next = await signature()
    } catch {
      // A read that failed is not a change and not an ending: keep the last good signature and try
      // again next tick. Delivering it through `changed(error)` would end the caller's feed for good.
      schedule()
      return
    }
    // The read may finish after `close()` cleared the timer; that close must still be final, so
    // neither the change nor a new tick may happen once the close has been asked for.
    if (state.closed) return
    if (next !== undefined && next !== current) {
      current = next
      changed()
    }
    schedule()
  }

  schedule()

  return async () => {
    state.closed = true
    if (timer !== undefined) clearTimeout(timer)
  }
}
