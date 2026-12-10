/**
 * Chain probe: preset-variant materialization (chain 10), bottom up.
 *
 * `apply` asks `agentPresets.list()` for the roster, then per entry either registers a declaration row
 * (0.1.7+) or writes a directory under `$DSH_HOME/.agent-presets/`. Both bottoms are driven here with
 * a stub roster; the outcome is read back through the plugin's own `variantStatus` route method, so
 * the reading comes from the product's report rather than from the stub's counters.
 *
 * Usage: node probes/chain10-materialize.mjs
 */
import { Context } from '@deepseek-ai/cordis'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

const COMPOSITION = ['- id: tool-bash', '- id: tool-fs', '- id: tool-fs-search', '- id: tool-fs-image'].join('\n')

/** Prepare a temp preset source directory and return the roster entry pointing at it. */
function presetSource(root, id) {
  const dir = join(root, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'agent.cordis.yml'), COMPOSITION, 'utf8')
  writeFileSync(join(dir, 'preset.yml'), `name: ${id} source\norder: 3\n`, 'utf8')
  return { id, name: `${id} source`, path: join(dir, 'agent.cordis.yml'), order: 3 }
}

async function run(id, { withRegister }) {
  const work = mkdtempSync(join(tmpdir(), 'dsh-chain10-src-'))
  const home = mkdtempSync(join(tmpdir(), 'dsh-chain10-home-'))
  process.env.DSH_HOME = home

  const entry = presetSource(work, 'standard')
  const registered = []
  const ctx = new Context()
  const routes = []
  ctx.provide('webServer')
  ctx.set('webServer', { register(route) { routes.push(route); return () => {} } })
  ctx.provide('agentPresets')
  ctx.set('agentPresets', {
    async list() { return [entry, { id: 'broken-one', broken: 'unreadable', path: '/nowhere' }] },
    async readDocument() { return { content: COMPOSITION, name: 'standard source' } },
    ...(withRegister ? {
      async register(declaration) {
        console.log('REGISTER-CALLED', declaration.id, declaration.plugins?.length)
        registered.push(declaration)
        return () => {}
      },
    } : {}),
  })

  say(id + '-stub', { registerType: typeof ctx.get('agentPresets')?.register, home })
  const plugin = await import('../src/index.ts')
  ctx.plugin({ name: `chain10-${id}`, inject: [], apply: (c, config) => plugin.apply(c, config) }, {})
  // Materialization runs in a later effect; poll for the product's own report to settle.
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 150))
    if (registered.length > 0) break
    if (existsSync(join(home, '.agent-presets')) && readdirSync(join(home, '.agent-presets')).length > 0) break
  }

  const handler = routes[0]?.handler
  let status = null
  if (handler !== undefined) {
    const seen = { body: null }
    await handler(
      {
        method: 'POST',
        headers: { host: '127.0.0.1', 'content-type': 'application/json' },
        socket: { remoteAddress: '127.0.0.1' },
        async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ method: 'variantStatus', params: {} })) },
      },
      { writeHead() {}, end(text) { seen.body = text } },
    )
    try { status = JSON.parse(seen.body ?? 'null') } catch { status = seen.body }
  }

  const presetsDir = join(home, '.agent-presets')
  const written = existsSync(presetsDir) ? readdirSync(presetsDir) : []
  const firstWritten = written.length > 0 ? join(presetsDir, written[0]) : undefined
  say(id, {
    registered: registered.length,
    registeredId: registered[0]?.id ?? null,
    registeredPlugins: Array.isArray(registered[0]?.plugins) ? registered[0].plugins.length : null,
    written,
    writtenHasComposition: firstWritten !== undefined && existsSync(join(firstWritten, 'agent.cordis.yml')),
    writtenCompositionHead: firstWritten !== undefined && existsSync(join(firstWritten, 'agent.cordis.yml'))
      ? readFileSync(join(firstWritten, 'agent.cordis.yml'), 'utf8').split('\n').filter(l => l.trim() !== '').slice(0, 4)
      : null,
    status: status?.value ? { state: status.value.state, produced: status.value.produced, sources: status.value.sources, failed: status.value.failed?.length ?? null } : status,
  })
}

const mode = process.argv[2] ?? 'declaration'
await run(mode === 'declaration' ? 'declaration-mode' : 'directory-mode', { withRegister: mode === 'declaration' })