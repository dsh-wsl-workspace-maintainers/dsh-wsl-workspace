/**
 * L3: the real host, the real route, the real distribution.
 *
 * Everything here goes through the *running* DSH host at 127.0.0.1:<port>: its web server, its mounted
 * copy of this plugin, its webServer route, and `wsl.exe` underneath. Nothing is stubbed.
 *
 * Two things this can and cannot settle:
 *   - it settles the deployment shape (route → dispatch → WSL) for the build the host has loaded;
 *   - it does NOT settle today's branch: the host runs the installed copy, not this worktree. Tool-level
 *     calls (bash/terminal/read_image through a session) need the backroom sessions door or the test
 *     bridge, and both are disabled here — that is reported as skipped, never as a pass.
 *
 * Usage: node probes/L3-host.mjs [--port=3586] [--key=<k>]
 */
import { existsSync, readFileSync } from 'node:fs'

const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.split('=').slice(1).join('=')
const PORT = arg('port') ?? '3586'
const WORKTREE_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const KEY = arg('key') ?? process.env.DSH_BACKROOM_SESSION_KEY ?? (existsSync('D:\\Temp\\dsh-backroom-key.txt') ? readFileSync('D:\\Temp\\dsh-backroom-key.txt', 'utf8').trim() : undefined)
const BASE = `http://127.0.0.1:${PORT}`
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

async function json(path, init) {
  const response = await fetch(`${BASE}${path}`, { ...init, signal: AbortSignal.timeout(30_000) })
  const text = await response.text()
  try {
    return { status: response.status, body: JSON.parse(text) }
  } catch {
    return { status: response.status, body: text.slice(0, 200) }
  }
}

const call = (method, params) => json('/wsl-workspace/api', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ method, params }),
})

// 1. Is there a host at all?
let probe
try {
  probe = await json('/dsh-backroom/probe')
} catch (error) {
  say('host', { skipped: true, reason: `no host at ${BASE}: ${String(error.message).slice(0, 60)}` })
  process.exit(0)
}
say('host', { ok: probe.status === 200 && probe.body?.ok === true, port: PORT, appliedAt: probe.body?.plugin?.appliedAt ?? null })

// 2. The plugin's own route, on the deployed build.
const describe = await call('describe', {})
const deployedVersion = describe.body?.value?.version ?? null
say('describe', {
  status: describe.status,
  ok: describe.body?.ok === true,
  version: deployedVersion,
  worktreeVersion: WORKTREE_VERSION,
  // The host runs `lib/` from this worktree; a mismatch means the deployed build is stale.
  versionMatchesWorktree: deployedVersion === WORKTREE_VERSION,
  methods: Array.isArray(describe.body?.value?.methods) ? describe.body.value.methods.length : null,
})

// 3. Real materialization: the host's own report of what it published this boot.
const variants = await call('variantStatus', {})
say('variant-status', {
  status: variants.status,
  state: variants.body?.value?.state ?? null,
  produced: variants.body?.value?.produced ?? null,
  sources: variants.body?.value?.sources ?? null,
})

// 4. The roster the host actually serves (wsl-* rows exist only if materialization worked).
const presets = await json('/dsh-backroom/presets')
const ids = Array.isArray(presets.body?.agentPresets?.presets) ? presets.body.agentPresets.presets.map(p => p.id) : []
say('presets', { ok: ids.some(id => String(id).startsWith('wsl-')), wslIds: ids.filter(id => String(id).startsWith('wsl-')) })

// 5. Real WSL through the host.
const distros = await call('listDistros', {})
say('list-distros', {
  status: distros.status,
  ok: distros.body?.ok === true,
  hasUbuntu: Array.isArray(distros.body?.value) && distros.body.value.includes('Ubuntu'),
})

const exists = await call('check', { distro: 'Ubuntu', path: '/tmp' })
say('check-exists', { status: exists.status, exists: exists.body?.value?.exists ?? null })
const absent = await call('check', { distro: 'Ubuntu', path: '/dsh-boundary-absent-9c1f' })
say('check-absent', { status: absent.status, exists: absent.body?.value?.exists ?? null })

const listing = await call('listDir', { distro: 'Ubuntu', path: '/tmp' })
say('list-dir', { status: listing.status, ok: listing.body?.ok === true, entries: Array.isArray(listing.body?.value?.entries) ? listing.body.value.entries.length : null })

const connection = await call('wslConnectionCheck', { distro: 'Ubuntu' })
say('connection', {
  status: connection.status,
  supported: connection.body?.ok === true,
  statusValue: connection.body?.value?.status ?? null,
  skew: connection.body?.ok === false ? String(connection.body?.error ?? '') : null,
})

// 6. The door a tool-level L3 would need.
const sessions = await json(`/dsh-backroom/sessions?key=${encodeURIComponent(KEY ?? '')}`)
say('sessions-door', {
  status: sessions.status,
  disabled: sessions.body?.reason === 'disabled' || sessions.status === 403,
  note: sessions.body?.reason ?? null,
})

// 7. What the host says about this plugin's own errors during all of the above.
const logs = await json('/dsh-backroom/logs?level=error&limit=20')
const lines = Array.isArray(logs.body?.lines) ? logs.body.lines : []
say('errors', { count: lines.length, sample: lines.slice(0, 2).map(line => String(line?.text ?? line).slice(0, 80)) })