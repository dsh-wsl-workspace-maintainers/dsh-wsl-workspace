/**
 * Desktop can look up the catalog in the standard preset before switching to
 * its WSL variant. The native provider then retains a watchFile on each
 * absent project root, even after switching. Keep its candidates, ranks and
 * shared roots, excluding only WSL projects from its watcher registrations.
 */
import { Context, type Fiber } from '@deepseek-ai/cordis'
import { parseWslUnc } from '../shared/paths.ts'
import type { WslSkillsRegistryFace } from './wsl-skills.ts'

interface Root {
  projectRoot?: string
}
interface NativeWatcher {
  observeRoots(roots: readonly Root[]): Promise<void>
}

function registryFor(native: WslSkillsRegistryFace): WslSkillsRegistryFace {
  return {
    registerProvider(create) {
      return native.registerProvider(control => {
        const provider = create(control)
        // This manager belongs to this registration alone. Do not patch a
        // prototype, Node's filesystem, other providers, or their settings.
        const manager = (provider as { watchManager?: NativeWatcher }).watchManager
        if (typeof manager?.observeRoots === 'function') {
          const observe = manager.observeRoots.bind(manager)
          manager.observeRoots = roots => observe(roots.filter(root =>
            !root.projectRoot || !parseWslUnc(root.projectRoot)))
        }
        return provider
      })
    },
  }
}

/** Preset plugins are fibers, not necessarily top-level loader entries. */
export function routeSkillWatches(host: Context): void {
  const attached = new Map<Fiber, () => void>()
  const update = (fiber: Fiber) => {
    if (fiber.uid === null) {
      attached.get(fiber)?.()
      attached.delete(fiber)
      return
    }
    if (fiber.runtime?.name !== 'skill-filesystem' || !('skills' in fiber.inject) || attached.has(fiber)) return
    const ctx = fiber.ctx
    const previous = ctx[Context.isolate]
    if (previous.skills !== host[Context.isolate].skills) return
    // Resolve before isolating, so registration and disposal still belong to
    // the original preset's layer, never to the router or a different preset.
    const native = ctx.get('skills') as unknown as WslSkillsRegistryFace | undefined
    if (!native?.registerProvider) return
    const scope = host.isolate('skills')
    const dispose = scope.provide('skills', registryFor(native))
    const local = Object.create(previous)
    local.skills = scope[Context.isolate].skills
    ctx[Context.isolate] = local
    attached.set(fiber, () => {
      if (ctx[Context.isolate] === local) ctx[Context.isolate] = previous
      if (fiber.uid !== null) host.reflect.notify(['skills'], context => context === ctx)
      void dispose()
    })
    if (fiber.state !== 0) scope.reflect.notify(['skills'], context => context === ctx)
  }
  host.effect(() => () => {
    for (const detach of attached.values()) detach()
    attached.clear()
  })
  host.on('internal/plugin', update)
  for (const runtime of host.registry.values()) {
    if (runtime.name === 'skill-filesystem') for (const fiber of runtime.fibers) update(fiber)
  }
}
