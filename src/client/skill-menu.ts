/**
 * The Desktop skill source caches its initial catalog until a preset change.
 * Refresh on a WSL slash query, using the same retained-session API and search
 * index. Never start a request on a timer or from a lexicon read.
 */
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { fileAddressFor } from './references.ts'

interface Session { sessionId: string }
interface Query { query: string; signal: AbortSignal }
interface Candidate { name: string; description: string }
interface Skill extends Candidate { modelInvocable: boolean; path?: string }
interface Source {
  trigger: string
  name: string
  candidates(session: Session, options: Query): Promise<Candidate[]>
  lexicon(session: Session): string[] | undefined
  openReference(session: Session, options: { ref: string }): boolean
}
interface Binding { session: { getSnapshot(): { openState: string } } }
interface Sessions {
  binding(id: string): Binding | undefined
  subagentAddress(id: string): unknown
  using<T>(id: string, options: { source: string; signal: AbortSignal },
    read: (reference: { binding: Binding }) => Promise<T>): Promise<T>
}
interface Skills {
  list(input: Session, signal: AbortSignal): Promise<{ ok: true; value: { skills: Skill[] } } | { ok: false }>
}

export interface SkillMenuHost {
  get(key: string): unknown
  workspace(id: string): { cwd: string; preset: string } | undefined
  userOnly(): string
}

interface Catalog {
  cwd: string
  preset: string
  skills: Skill[]
}

/** Reconcile the optional trigger service when its consumers load or unload. */
export function skillMenu(host: SkillMenuHost) {
  const triggers = host.get('inputTriggers') as {
    live?: { sources: Source[] }
    sessionOf?(scope: unknown): { refreshLexicon?(): void }
  } | undefined
  const sessions = host.get('sessions') as Sessions & { scope?(id: string): unknown }
  let current: Source | undefined
  let detach = () => {}
  const attach = (source: Source) => {
    const original = { candidates: source.candidates, lexicon: source.lexicon, openReference: source.openReference }
    const catalogs = new WeakMap<Binding['session'], Catalog>()
    const pending = new WeakMap<Binding['session'], AbortSignal>()
    const lifetime = new AbortController()
    const lookup = (id: string) => {
      const workspace = host.workspace(id)
      if (!workspace || sessions.subagentAddress(id) !== undefined) return
      const session = sessions.binding(id)?.session
      if (!session) return
      const saved = catalogs.get(session)
      const catalog = saved?.cwd === workspace.cwd && saved.preset === workspace.preset ? saved.skills : undefined
      return { ...workspace, session, catalog }
    }
    const candidates: Source['candidates'] = async (projection, options) => {
      const { sessionId } = projection
      const api = host.get('remote.skills') as Skills | undefined
      if (!host.workspace(sessionId) || typeof api?.list !== 'function') {
        return original.candidates.call(source, projection, options)
      }
      const context = lookup(sessionId)
      if (!context || options.signal.aborted) return []
      const { session, cwd, preset } = context
      const signal = AbortSignal.any([options.signal, lifetime.signal])
      pending.set(session, signal)
      const skills = await sessions.using(sessionId, { source: 'skillCatalog', signal }, async reference => {
        if (reference.binding.session !== session || session.getSnapshot().openState !== 'open' || signal.aborted) return
        const result = await api.list({ sessionId }, signal)
        if (!result.ok) throw new Error('WSL skill catalog unavailable')
        return result.value.skills
      })
      const live = lookup(sessionId)
      if (!skills || signal.aborted || pending.get(session) !== signal || live?.session !== session
        || live.cwd !== cwd || live.preset !== preset) return []
      const previous = source.lexicon(projection)
      catalogs.set(session, { cwd, preset, skills })
      // Refresh highlighting only. Notifying menu listeners would recursively
      // fetch the catalog and cancel the input that requested this update.
      if (previous?.length !== skills.length || skills.some((skill, i) => skill.name !== previous[i])) {
        const scope = sessions.scope?.(sessionId)
        if (scope) triggers?.sessionOf?.(scope)?.refreshLexicon?.()
      }
      return new TextSearchIndex(skills, skill => ({ fuzzy: [skill.name] })).search(options.query).map(skill => ({
        name: skill.name,
        description: skill.modelInvocable ? skill.description : host.userOnly() + ' · ' + skill.description,
      }))
    }
    const lexicon: Source['lexicon'] = projection =>
      lookup(projection.sessionId)?.catalog?.map(skill => skill.name) ?? original.lexicon.call(source, projection)
    const openReference: Source['openReference'] = (projection, options) => {
      const { sessionId } = projection
      const live = lookup(sessionId)
      if (!live?.catalog) return original.openReference.call(source, projection, options)
      const path = live.catalog.find(skill => '/' + skill.name === options.ref)?.path
      const sidebar = host.get('sidebarRight') as { openResourceIn?(id: string, address: string): void } | undefined
      if (!path || !sidebar?.openResourceIn) return false
      sidebar.openResourceIn(sessionId, fileAddressFor(sessionId, live.cwd, path))
      return true
    }
    Object.assign(source, { candidates, lexicon, openReference })
    return () => {
      lifetime.abort()
      if (source.candidates === candidates) source.candidates = original.candidates
      if (source.lexicon === lexicon) source.lexicon = original.lexicon
      if (source.openReference === openReference) source.openReference = original.openReference
    }
  }
  const sync = () => {
    const sources = triggers?.live?.sources
    const source = Array.isArray(sources) ? sources.find(row => row.trigger === '/' && row.name === 'skill') : undefined
    if (source === current) return
    detach()
    current = source
    if (!source || typeof source.candidates !== 'function' || typeof source.lexicon !== 'function'
      || typeof source.openReference !== 'function' || typeof sessions?.using !== 'function'
      || typeof sessions.binding !== 'function' || typeof sessions.subagentAddress !== 'function'
      || !Object.isExtensible(source)) return
    detach = attach(source)
  }
  return { sync, dispose: () => detach() }
}
