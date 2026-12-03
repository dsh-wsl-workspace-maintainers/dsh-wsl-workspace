/**
 * Change observation for the `ctx.fs` seam by polling, because the 9P share
 * cannot start a filesystem watcher: the host answers `EISDIR` for
 * `fs.watch` on a `\\wsl.localhost\…` path, and the inherited watcher would
 * hand a Linux path to a Windows watcher anyway. The skill catalog already
 * polls for the same reason (`host/wsl-skills.ts`); this is the file side.
 *
 * A poll compares a signature string, so one implementation serves both a file
 * (identity, size, modification time) and a directory (its direct entry names,
 * matching the `depth: 0` rule the base class applies).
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
  /** The signature reader; its first settling is what makes observation ready. */
  signature: Signature
  /** An observed change, or a read failure reported once per failing run. */
  changed: (error?: Error) => void
}

/**
 * Poll a target until the returned close runs. Resolves once the first
 * signature is read, so an unreadable target rejects the way a watcher that
 * cannot start does; a later read failure is reported through `changed` once,
 * and polling continues so a transient 9P failure does not end observation.
 * @param options - the interval, the signature reader and the change callback.
 * @returns the async close that stops polling.
 */
export async function pollWatch(options: PollWatchOptions): Promise<() => Promise<void>> {
  const { intervalMs, signature, changed } = options
  let current = await signature()
  let closed = false
  let failing = false
  let timer: NodeJS.Timeout | undefined

  const schedule = () => {
    timer = setTimeout(tick, intervalMs)
    // An observation must not keep the host process alive on its own.
    timer.unref?.()
  }

  const tick = async () => {
    if (closed) return
    let next: string
    try {
      next = await signature()
    } catch (error) {
      if (!failing) {
        failing = true
        changed(error instanceof Error ? error : new Error(String(error)))
      }
      schedule()
      return
    }
    failing = false
    if (next !== current) {
      current = next
      changed()
    }
    schedule()
  }

  schedule()

  return async () => {
    closed = true
    if (timer !== undefined) clearTimeout(timer)
  }
}
