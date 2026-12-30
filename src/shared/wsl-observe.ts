/**
 * One metadata channel per poll, scoped to an already-running WSL instance.
 * The WSL service atomically refuses a stopped target. Neither a status reply
 * nor a timer ever permits opening a UNC handle or launching wsl.exe -d.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { rmdirSync, unlinkSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeWslOutput, execFileResult } from './wsl.ts'

/** Check the private service ABI before using its method table. Unknown
 * releases retain foreground reads and must never fall back to UNC polling. */
export function supportsObserver(version: string): boolean {
  const match = /^WSL[^\d\r\n]*(\d+)\.(\d+)\.(\d+)\.0\s*$/i.exec(version.trim().split(/\r?\n/)[0] ?? '')
  if (!match) return false
  const release = match[1] + '.' + match[2]
  const patch = Number(match[3])
  switch (release) {
    case '2.5': return patch >= 8 && patch <= 10
    case '2.6': return patch <= 3
    case '2.7': return patch <= 14
    case '2.8': return patch <= 12
    case '2.9': return patch <= 13 && patch !== 2
    case '3.0': return patch <= 5
    default: return false
  }
}

/** Share initialization across previews and skill scans. Only a rejected
 * attempt can be retried. An unsupported ABI resolves to a permanent stop.
 * A later poll drives each retry, never a timer or a guest launch. */
export function observerLoader(build: () => Promise<string | undefined>, now = () => performance.now()) {
  let ready: Promise<string | undefined> | undefined
  let retryAfter = 0
  let delay = 3000
  return async () => {
    if (now() < retryAfter) return undefined
    return ready ??= build().catch(() => {
      ready = undefined
      retryAfter = now() + delay
      delay = Math.min(delay * 2, 60_000)
      return undefined
    })
  }
}

const loadObserver = observerLoader(prepare)
let warned = false

// Build the small, inspectable bridge once, with the Windows .NET Framework
// compiler. No installation, elevation, shell, downloaded executable or SDK.
async function prepare(): Promise<string | undefined> {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return undefined
  const system = process.env.SystemRoot
  const version = await execFileResult(join(system, 'System32', 'wsl.exe'), ['--version'], {
    windowsHide: true, encoding: 'buffer', timeout: 10000,
  })
  if (!supportsObserver(decodeWslOutput(version.stdout))) return undefined
  const framework = join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const base = import.meta.url.endsWith('.ts') ? '../../' : '../'
  const source = fileURLToPath(new URL(base + 'native/wsl-observe.cs', import.meta.url))
  if (![source, tmpdir()].every(path => /^[a-zA-Z]:[\\/]/.test(path))) return undefined
  const dir = await mkdtemp(join(tmpdir(), 'dsh-wsl-observe-'))
  const file = join(dir, 'observe.exe')
  const cleanup = () => {
    try { unlinkSync(file) } catch { /* unavailable or still running */ }
    try { rmdirSync(dir) } catch { /* never remove another file */ }
  }
  try {
    await execFileResult(join(framework, 'csc.exe'), [
      '/nologo', '/noconfig', '/nostdlib+', '/reference:' + join(framework, 'mscorlib.dll'),
      '/reference:' + join(framework, 'System.dll'), '/target:exe', '/platform:anycpu', '/optimize+', '/out:' + file, source,
    ], { cwd: dir, windowsHide: true, timeout: 20000 })
  } catch (error) {
    cleanup()
    throw error
  }
  process.once('exit', cleanup)
  return file
}

export type Operation = 'list' | 'stat' | 'link' | 'preview'
export type Observe = (operation: Operation, path: string) => Promise<string[]>
interface Pending {
  accept: (result: string[]) => void
  reject: (error: Error) => void
}

/** Multiplex the 16-wide BFS on one ordered stream. A partial frame, exit
 * or transport timeout suspends the entire sample, including queued reads. */
export function metadataStream(child: ChildProcessWithoutNullStreams, signal: AbortSignal): Observe {
  let buffer = ''
  let closed = false
  const pending: Pending[] = []
  const stop = () => {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', stop)
    clearTimeout(deadline)
    child.stdin.end()
    if (pending.length) child.kill()
    else if (child.exitCode === null) {
      const reap = setTimeout(() => child.kill(), 2000)
      reap.unref?.()
      child.once('close', () => clearTimeout(reap))
    }
    for (const request of pending.splice(0)) request.reject(new Error('WSL observation interrupted'))
  }
  const deadline = setTimeout(stop, 15000)
  deadline.unref?.()
  signal.addEventListener('abort', stop, { once: true })
  child.on('error', stop)
  child.on('close', stop)
  child.stdin.on('error', stop)
  child.stdout.on('error', stop)
  child.stderr.resume()
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (data: string) => {
    if (closed) return
    buffer += data
    if (buffer.length > 8 * 1024 * 1024) return stop()
    let end
    while ((end = buffer.indexOf('\0\0')) !== -1) {
      const request = pending.shift()
      if (!request) return stop()
      const fields = buffer.slice(0, end).split('\0')
      buffer = buffer.slice(end + 2)
      deadline.refresh()
      request.accept(fields)
    }
  })
  if (signal.aborted) stop()
  return (op, path) => new Promise((accept, reject) => {
    if (closed || !path.startsWith('/') || path.includes('\0')) return reject(new Error('Unavailable WSL observation'))
    pending.push({ accept, reject })
    child.stdin.write(op + '\0' + path + '\0')
  })
}

/** Each poll owns the returned stream until the caller aborts its scope. */
export async function openObservation(distro: string, signal: AbortSignal): Promise<Observe> {
  signal.throwIfAborted()
  const exe = await loadObserver()
  signal.throwIfAborted()
  if (!exe) {
    if (!warned) {
      warned = true
      console.warn('dsh-wsl-workspace: automatic WSL refresh unavailable. Check WSL version and .NET Framework compiler access.')
    }
    throw new Error('WSL observer unavailable')
  }
  return metadataStream(spawn(exe, [distro], { windowsHide: true, stdio: 'pipe' }), signal)
}

export async function previewSignature(distro: string, path: string, signal: AbortSignal): Promise<string | undefined> {
  const controller = new AbortController()
  try {
    const read = await openObservation(distro, AbortSignal.any([signal, controller.signal]))
    const [kind, ...parts] = await read('preview', path)
    if (kind === 'file' && parts.length === 1) return 'f:' + parts[0]
    if (kind === 'directory') return 'd:' + parts.sort().join('\0')
    if (kind === 'missing') return '-'
    return undefined
  } catch {
    return undefined
  } finally {
    controller.abort()
  }
}
