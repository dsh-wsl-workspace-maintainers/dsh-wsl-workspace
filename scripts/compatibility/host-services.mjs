// A fresh Cordis context per arm. The host now separates session storage,
// projections, tool contributions and the registry that exposes them.
import { Context } from '@deepseek-ai/cordis'
import { hostModule, repoRoot } from '../../tests/support/host-closure.mjs'
import { detachedSession, sessionPackages, toolPackages } from '../../tests/support/profile-fixture.mjs'
import { load, plane } from './plane.mjs'

export const distro = process.env.WSL_COMPAT_DISTRO ?? 'Ubuntu'
export const username = process.env.WSL_COMPAT_USER ?? 'root'
export const linuxHome = username === 'root' ? '/root' : `/home/${username}`
export const sessionCwd = `\\\\wsl.localhost\\${distro}${linuxHome.replaceAll('/', '\\')}`
export const frame = () => `plane=${plane()}, distro=${distro}, user=${username}`

export function observations() {
  const results = []
  function check(name, pass, detail) {
    results.push({ name, pass: pass === true })
    console.log(`  ${pass === true ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' — ' + detail}`)
  }
  return { results, check, passed: () => results.filter(r => r.pass).length }
}

// A resolved fiber can still be waiting for injections. Report that plugin
// here, before a missing registry looks like a difference between tools.
export async function mount(ctx, name, config) {
  const { namespace } = await hostModule(name)
  const fiber = ctx.plugin(namespace.default ?? namespace, config)
  await fiber
  if (fiber.state !== 2) throw new Error(`${name} did not activate (state ${fiber.state})`)
}

export async function hostContext() {
  const ctx = new Context()
  await mount(ctx, '@deepseek-ai/dsh-subprocess-local')
  await mount(ctx, '@deepseek-ai/dsh-shell-env')
  for (const [, name] of [...sessionPackages, ...toolPackages]) await mount(ctx, name)
  await mount(ctx, '@deepseek-ai/dsh-fs-local')
  await mount(ctx, '@deepseek-ai/dsh-working-directory')
  return ctx
}

export async function ownerOf(ctx, id, cwd = sessionCwd) {
  return { id, ctx, session: await detachedSession(ctx, id, cwd) }
}

export async function shellExecutor() {
  const mod = await load('shell')
  return mod.default ?? mod.WslShellExecutor
}

export async function mountShell(ctx, executor, timeoutMs, maxSpillBytes) {
  await ctx.plugin(executor, {
    cwd: sessionCwd, distro, username, timeoutMs, maxTimeoutMs: 60_000,
    maxOutputBytes: 64 * 1024, maxSpillBytes, graceMs: 500,
  })
}

export async function oneShot(executor, id, maxSpillBytes) {
  const ctx = await hostContext()
  await mountShell(ctx, executor, 30_000, maxSpillBytes)
  await mount(ctx, '@deepseek-ai/dsh-tool-bash')
  return { ctx, owner: await ownerOf(ctx, id) }
}

// Enter through ctx.plugin. Direct apply() bypasses the product's injection
// checks, which once let a missing subprocess dependency pass every probe.
export async function mountSession(ctx, config = {}) {
  const mod = await load('wsl-bash-tool')
  const fiber = ctx.plugin(mod.default ?? mod, { ...mod.PROBE_CONFIG, distro, username, ...config })
  await fiber
  return { fiber, tool: ctx.tools.get('bash') }
}

export function render(tool, args, result) {
  return (tool.output?.render?.(args, result) ?? []).map(part => String(part?.text ?? '')).join('')
}

// Both real PTY arms start in /tmp. The distribution's default user may
// have no access to /root. The relay reads workspace identity from the store.
export async function terminalHost(id, options = {}) {
  const ctx = await hostContext()
  const cwd = `\\\\wsl.localhost\\${distro}\\tmp`
  const owner = await ownerOf(ctx, id, cwd)
  await mount(ctx, '@deepseek-ai/dsh-agent')
  await ctx.agents.register(owner)
  await mount(ctx, '@deepseek-ai/dsh-sandbox-policy', { mode: 'danger-full-access', workspaceRoot: cwd })
  await mount(ctx, '@deepseek-ai/dsh-terminal')
  const { resolveRelayNode } = await import('../../src/shared/relay-node.ts')
  const relay = await resolveRelayNode()
  await mount(ctx, '@deepseek-ai/dsh-terminal-bash', {
    backendType: 'wsl', shellDialect: 'bash', shellPath: relay?.path ?? process.execPath,
    shellArgs: [`${repoRoot}/lib/wsl-relay.js`], ...options,
  })
  return { ctx, owner, cwd }
}
