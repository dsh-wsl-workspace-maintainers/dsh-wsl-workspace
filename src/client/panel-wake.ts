/**
 * A Desktop visibility change is not permission to start WSL. After a hidden
 * interval Forge opens a new follow stream (which inspects Git immediately)
 * and asks for a revisit. The environment row also checks its directory on
 * window focus. Defer those requests until input, without guessing whether
 * the guest is still running. A click, keyboard activation or explicit refresh
 * can proceed immediately. Preview and catalog observers are independent.
 */
type Call = (...args: unknown[]) => unknown
interface Stream extends AsyncIterable<unknown> { dispose(): void }
interface Resource { kind?: string; path?: string }

export interface PanelWakeOptions {
  events: EventTarget
  session(id: string): boolean
  path(path: string): boolean
}

// These are configurable accessors on the host's RemoteNamespaceService.
// Its getter captures the Cordis *caller's* context. Read it on the original
// receiver at every access, never on the plugin's own scope at install time.
function wrap(api: object, key: string, intercept: (invoke: Call, args: unknown[], owner: object) => unknown) {
  const descriptor = Object.getOwnPropertyDescriptor(api, key)
  const read = descriptor?.get
  if (!read || !descriptor.configurable || descriptor.set) return
  let attached = true
  const get = function (this: object) {
    const original = read.call(this)
    if (typeof original !== 'function') return original
    // Cordis creates a new shadow context for every read. Its fiber stays
    // stable for the lifetime of this caller, even across many focus events.
    const caller = Reflect.get(this, 'ctx')
    const owner = caller?.fiber ?? caller ?? this
    const invoke: Call = (...args) => original.apply(this, args)
    return (...args: unknown[]) => attached ? intercept(invoke, args, owner) : invoke(...args)
  }
  Object.defineProperty(api, key, { ...descriptor, get })
  return () => {
    attached = false
    if (Object.getOwnPropertyDescriptor(api, key)?.get === get) Object.defineProperty(api, key, descriptor)
  }
}

function deferredStream(invoke: () => Stream, wait: (signal: AbortSignal) => Promise<void>, signal: AbortSignal): Stream {
  const closed = new AbortController()
  const lifetime = AbortSignal.any([signal, closed.signal])
  let inner: Stream | undefined
  async function* frames() {
    await wait(lifetime)
    if (lifetime.aborted) return
    inner = invoke()
    yield* inner
  }
  return Object.assign(frames(), {
    dispose() {
      closed.abort()
      inner?.dispose()
    },
  })
}

export function panelWake(api: object, kind: 'forge' | 'workspace', options: PanelWakeOptions) {
  const { events } = options
  let passive = false
  const waiting = new Set<() => void>()
  const lifetime = new AbortController()
  const wait = (signal: AbortSignal) => new Promise<void>(resolve => {
    if (!passive || signal.aborted) return resolve()
    const done = () => {
      waiting.delete(done)
      signal.removeEventListener('abort', done)
      resolve()
    }
    waiting.add(done)
    signal.addEventListener('abort', done, { once: true })
  })
  const pause = (event: Event) => {
    // Element focus within a panel must not suspend the click that opened it.
    if (event.type === 'visibilitychange' || event.target === events) passive = true
  }
  const resume = (event: Event) => {
    if (!event.isTrusted) return
    passive = false
    for (const done of waiting) done()
  }
  const onSession = (value: unknown) => typeof value === 'string' && options.session(value)
  const later = async (invoke: Call, args: unknown[]) => {
    const last = args.at(-1)
    const signal = last instanceof AbortSignal ? AbortSignal.any([last, lifetime.signal]) : lifetime.signal
    await wait(signal)
    signal.throwIfAborted()
    return invoke(...args)
  }
  // A passive window may regain focus many times. Share identical pending
  // reads only within the same caller fiber, never across sessions or
  // independently cancellable calls. Do not cache a completed response.
  const pending = new WeakMap<object, Map<string, Promise<unknown>>>()
  const enqueue = (owner: object, invoke: Call, args: unknown[]) => {
    if (args.length !== 1) return later(invoke, args)
    const key = JSON.stringify(args[0])
    const calls = pending.get(owner) ?? new Map<string, Promise<unknown>>()
    const previous = calls.get(key)
    if (previous) return previous
    const result = later(invoke, args).finally(() => { calls.delete(key) })
    // An automatic revisit has no consumer for a rejection on plugin unload.
    void result.catch(() => {})
    pending.set(owner, calls)
    calls.set(key, result)
    return result
  }
  const detach = kind === 'forge' ? [
    wrap(api, 'follow', (invoke, args) => {
      const [id, signal] = args
      if (!passive || !onSession(id) || !(signal instanceof AbortSignal)) return invoke(...args)
      return deferredStream(() => invoke(...args) as Stream, wait, AbortSignal.any([signal, lifetime.signal]))
    }),
    wrap(api, 'revisit', (invoke, args, owner) => passive && onSession(args[0]) ? enqueue(owner, invoke, args) : invoke(...args)),
  ] : [
    wrap(api, 'checkResources', (invoke, args, owner) => {
      const resources = (args[0] as { resources?: Resource[] } | undefined)?.resources
      if (!passive || !Array.isArray(resources) || !resources.some(resource =>
        resource?.kind === 'dir' && typeof resource.path === 'string' && options.path(resource.path))) return invoke(...args)
      return enqueue(owner, invoke, args)
    }),
  ]
  if (!detach.some(Boolean)) return () => {}
  const inputs = ['pointerdown', 'keydown', 'click', 'beforeinput', 'drop']
  events.addEventListener('focus', pause, true)
  events.addEventListener('visibilitychange', pause, true)
  for (const name of inputs) events.addEventListener(name, resume, true)
  return () => {
    lifetime.abort()
    events.removeEventListener('focus', pause, true)
    events.removeEventListener('visibilitychange', pause, true)
    for (const name of inputs) events.removeEventListener(name, resume, true)
    for (const restore of detach) restore?.()
  }
}