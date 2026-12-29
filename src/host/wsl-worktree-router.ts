/**
 * Private Cordis contexts for the native consumers that run in the host
 * plane, outside the WSL preset. Mounting a second worktree service would
 * split projections and reclamation. Static patches miss later installs.
 */
import { Context } from '@deepseek-ai/cordis'
import { worktreeContext } from './wsl-worktree-context.ts'
import { routeSkillWatches } from './wsl-skill-watches.ts'
import { previewFiles } from './wsl-preview.ts'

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

function route(host: Context, loader: Loader, routed: Context, names: ReadonlySet<string>,
  keys: readonly (typeof services)[number][]) {
  const labels = routed[Context.isolate]
  const attached = new Set<Entry>()
  const update = (entry: Entry) => {
    const local = entry.ctx[Context.isolate]
    if (entry.disabled || !names.has(entry.options.name ?? '')) return
    // Never change the shared profile map or override a custom provider.
    if (local === host[Context.isolate] || local === host[Context.root][Context.isolate]) return
    if (keys.some(key => local[key] !== host[Context.isolate][key] && local[key] !== labels[key])) return
    if (keys.every(key => local[key] === labels[key])) return
    for (const key of keys) local[key] = labels[key]!
    attached.add(entry)
    routed.reflect.notify([...keys], scope => scope[Context.isolate] === local)
  }
  host.effect(() => () => {
    for (const entry of attached) {
      const local = entry.ctx[Context.isolate]
      for (const key of keys) if (local[key] === labels[key]) delete local[key]
      host.reflect.notify([...keys], scope => scope[Context.isolate] === local)
    }
    attached.clear()
  })
  // Rejoin rebuilt isolation maps without persisting any user YAML edits.
  const events = host as unknown as LoaderEvents
  events.on('loader/patch-context', async (entry, next) => {
    await next()
    update(entry)
  })
  for (const entry of loader.entries()) update(entry)
  return (name: string) => [...attached].some(entry => !entry.disabled
    && entry.options.name === name && keys.every(key => entry.ctx[Context.isolate][key] === labels[key]))
}

export function apply(ctx: Context): void {
  if (process.platform !== 'win32') return
  const loader = ctx.get('loader') as unknown as Loader | undefined
  if (!loader?.entries || !ctx.reflect.notify) return
  ctx.inject(['skills'], routeSkillWatches)
  ctx.inject(['fs'], host => {
    const scope = host.isolate('fs')
    scope.provide('fs', previewFiles(host.fs))
    route(host, loader, scope, new Set(['@deepseek-ai/dsh-api-workspace-files']), ['fs'])
  })
  ctx.inject([...services], host => {
    const active = route(host, loader, worktreeContext(host), consumers, services)
    host.provide('wslWorktreeRouting', {
      active: () => active('@deepseek-ai/dsh-experimental-worktree'),
    })
  })
}
