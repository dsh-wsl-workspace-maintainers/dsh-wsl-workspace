/**
 * Give only the two native Git consumers a private execution context.
 * Mounting another worktree service would split projections and reclamation.
 * Static profile patches also miss Forge when it is installed after us.
 */
import { Context } from '@deepseek-ai/cordis'
import { worktreeContext } from './wsl-worktree-context.ts'

export const name = 'wsl-worktree-router'

const consumers = new Set([
  '@deepseek-ai/dsh-experimental-worktree',
  '@deepseek-ai/dsh-experimental-client-ui-forge',
])
const services = ['fs', 'sandbox', 'subprocess'] as const

interface Entry {
  options: { name?: string }
  ctx: Context
  disabled: boolean
}
interface LoaderEvents {
  on(name: 'loader/patch-context', hook: (entry: Entry, next: () => Promise<void>) => Promise<void>): void
}
interface Loader {
  entries(): Iterable<Entry>
}

export function apply(ctx: Context): void {
  if (process.platform !== 'win32') return
  const loader = ctx.get('loader') as unknown as Loader | undefined
  if (!loader?.entries || !ctx.reflect.notify) return
  ctx.inject([...services], host => {
    const routed = worktreeContext(host)
    const labels = routed[Context.isolate]
    const attached = new Set<Entry>()
    const update = (entry: Entry) => {
      const local = entry.ctx[Context.isolate]
      if (entry.disabled || !consumers.has(entry.options.name ?? '')) return
      // Never change the shared profile map or override a custom provider.
      if (local === host[Context.isolate] || local === host[Context.root][Context.isolate]) return
      if (services.some(key => local[key] !== host[Context.isolate][key] && local[key] !== labels[key])) return
      if (services.every(key => local[key] === labels[key])) return
      for (const key of services) local[key] = labels[key]!
      attached.add(entry)
      routed.reflect.notify([...services], scope => scope[Context.isolate] === local)
    }
    host.effect(() => () => {
      for (const entry of attached) {
        const local = entry.ctx[Context.isolate]
        for (const key of services) if (local[key] === labels[key]) delete local[key]
        host.reflect.notify([...services], scope => scope[Context.isolate] === local)
      }
      attached.clear()
    })
    // The loader rebuilds the isolation map when a row changes. Join the
    // newly composed scope without persisting any edits to the user's YAML.
    const events = host as unknown as LoaderEvents
    events.on('loader/patch-context', async (entry, next) => {
      await next()
      update(entry)
    })
    for (const entry of loader.entries()) update(entry)
    host.provide('wslWorktreeRouting', {
      active: () => [...attached].some(entry => !entry.disabled
        && entry.options.name === '@deepseek-ai/dsh-experimental-worktree'
        && services.every(key => entry.ctx[Context.isolate][key] === labels[key])),
    })
  })
}
