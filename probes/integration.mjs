/**
 * Integration probe: the two things the table could only audit.
 *
 * A. The cwd guard, driven through the real executor with `loginShell: false` — the path that used to
 *    run a command in `/` instead of refusing. The subprocess service is stubbed with a marker
 *    throw, so "the spawn was reached" and "the guard refused first" are distinguishable readings.
 * B. The plugin mounted in a bare Cordis context that provides none of the 15 services. Every
 *    `ctx.get(...)` runs with `undefined` on this path, which is what §9 audited by reading.
 *    `DSH_HOME` points at a temp directory so variant materialization cannot touch the real profile.
 *
 * Usage: node probes/integration.mjs [distro]
 */
import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

const { WslShellExecutor } = await import('../src/shell.ts')

// The host calls these four methods by name (`ctx.shell.execute(spec)` on 0.2.x). A rename is
// invisible to every behaviour probe that drives `run()` directly, so assert the seam shape.
say('shell-seam-shape', {
  execute: typeof WslShellExecutor.prototype.execute,
  resolve: typeof WslShellExecutor.prototype.resolve,
  run: typeof WslShellExecutor.prototype.run,
  start: typeof WslShellExecutor.prototype.start,
})

function makeExecutor(overrides) {
  const ctx = new Context()
  // The subprocess service is a marker: if a spawn is reached, this throws and the reading says so.
  ctx.provide('subprocess')
  ctx.set('subprocess', {
    spawn() {
      throw new Error('MARKER: spawn reached')
    },
  })
  return new WslShellExecutor(ctx, {
    cwd: '/tmp',
    distro: DISTRO,
    username: '',
    wslPath: 'wsl.exe',
    loginShell: false,
    timeoutMs: 120_000,
    maxTimeoutMs: 600_000,
    maxOutputBytes: 64_000,
    maxSpillBytes: 8 * 1024 * 1024,
    graceMs: 2_000,
    ...overrides,
  })
}

const attempt = async (id, executor, workdir) => {
  const started = Date.now()
  try {
    const spec = executor.resolve({ command: 'echo hi', workdir })
    await executor.run(spec)
    say(id, { outcome: 'ran', ms: Date.now() - started })
  } catch (error) {
    const message = String(error.message)
    say(id, {
      outcome: message.startsWith('MARKER') ? 'spawn reached' : 'refused',
      ms: Date.now() - started,
      message: message.slice(0, 90),
    })
  }
}

// A1: a missing directory. Must refuse, and the spawn must not be reached.
await attempt('guard-missing', makeExecutor({ loginShell: false }), '/dsh-boundary-missing-9c1f')
// A2: the same again — the UNC share is warm now, so this is the steady-state cost.
await attempt('guard-missing-warm', makeExecutor({ loginShell: false }), '/dsh-boundary-missing-9c1f')
// A3: a directory that exists. Must get past the guard and reach the spawn.
await attempt('guard-existing', makeExecutor({ loginShell: false }), '/tmp')
// A4: the login-shell shape never runs the check (its command carries `cd … &&`).
await attempt('guard-login-shell-skipped', makeExecutor({ loginShell: true }), '/tmp')

// B: the whole plugin in an empty context.
const home = mkdtempSync(join(tmpdir(), 'dsh-boundary-home-'))
process.env.DSH_HOME = home
const plugin = await import('../src/index.ts')
say('plugin-import', { ok: true, name: plugin.name ?? null, inject: plugin.inject ?? null })

const mount = async (id, inject) => {
  // Cordis swallows an effect's throw; capturing console.error is how a probe can see it.
  const errors = []
  const warns = []
  const realError = console.error
  const realWarn = console.warn
  console.error = (...parts) => { errors.push(parts.map(String).join(' ').slice(0, 120)) }
  console.warn = (...parts) => { warns.push(parts.map(String).join(' ').slice(0, 120)) }
  const ctx = new Context()
  let ran = false
  const started = Date.now()
  try {
    ctx.plugin({ name: `${plugin.name}-${id}`, inject, apply: (c, config) => { ran = true; plugin.apply(c, config) } }, {})
    await new Promise(r => setTimeout(r, 600))
    console.error = realError
    console.warn = realWarn
    say(id, { ok: true, applyRan: ran, errors: errors.length, warns: warns.length, ms: Date.now() - started })
  } catch (error) {
    console.error = realError
    console.warn = realWarn
    say(id, { ok: false, applyRan: ran, errors: errors.length, warns: warns.length, ms: Date.now() - started, message: String(error.message).slice(0, 140) })
  }
}

// As shipped: `inject: ['webServer']`, and no host provides it here.
await mount('mount-as-shipped', plugin.inject)
// With the module-level inject dropped — the loader quirk `wsl-bash-tool.ts` documents — the apply
// runs against a context that has no webServer, which is the shape the old code threw on.
await mount('mount-inject-dropped', [])