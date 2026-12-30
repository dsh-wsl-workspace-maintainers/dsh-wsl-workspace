/**
 * Desktop opens the sidebar in the host's workspace-files service. Only its
 * WSL subscription needs a different backend. Keep the native resolver,
 * sandbox, identity keys, foreground reads and non-WSL watchers intact.
 */
import type { Context } from '@deepseek-ai/cordis'
import { FsError, type FsTarget } from '@deepseek-ai/dsh-fs'
import { parseWslUnc } from '../shared/paths.ts'
import { pollWatch } from '../shared/poll-watch.ts'
import { previewSignature } from '../shared/wsl-observe.ts'

export const previewInterval = 5_000

export async function watchTarget(
  intervalMs: number,
  signature: (lifetime: AbortSignal) => Promise<string | undefined>,
  changed: (error?: Error) => void,
  signal: AbortSignal,
): Promise<() => Promise<void>> {
  const controller = new AbortController()
  const lifetime = AbortSignal.any([signal, controller.signal])
  if (lifetime.aborted) throw new FsError('watch aborted', 'FS_ABORTED')
  const stop = await pollWatch({ intervalMs, signature: () => signature(lifetime), changed })
  const close = async () => {
    controller.abort()
    signal.removeEventListener('abort', close)
    await stop()
  }
  if (lifetime.aborted) {
    await close()
    throw new FsError('watch aborted', 'FS_ABORTED')
  }
  signal.addEventListener('abort', close, { once: true })
  return close
}

export function previewFiles(native: Context['fs'], observe = previewSignature): Context['fs'] {
  const watch = (target: FsTarget, changed: (error?: Error) => void, signal: AbortSignal) => {
    const unc = parseWslUnc(String(target.targetKey))
    if (!unc) return native.watch(target, changed, signal)
    return watchTarget(previewInterval, lifetime => observe(unc.distro, unc.linuxPath, lifetime), changed, signal)
  }
  // A native service is already bound to its Cordis context. Do not forward
  // Cordis tracking symbols or make the adapter the receiver of its methods.
  return new Proxy({} as Context['fs'], {
    get(_target, key) {
      if (key === 'watch') return watch
      if (typeof key !== 'string') return undefined
      const value = Reflect.get(native, key)
      return typeof value === 'function' ? value.bind(native) : value
    },
  })
}
