// P70 — end-to-end proof for issue #70 on a real host, a real generated WSL variant,
// a real `wsl_terminal` PTY inside the distribution, and the host's real `sandbox/mode` write path.
//
//   node acceptance/probes/p70-mode-switch.mjs            # fixed composition   -> expect GREEN
//   node acceptance/probes/p70-mode-switch.mjs --baseline # host terminal reg   -> expect RED (#70)
//
// The negative control is what makes this a proof rather than a green that cannot fail: with the
// door's `pty` row pointing at `@deepseek-ai/dsh-terminal` (the pre-fix composition), the host's
// `ensureSandboxModeFence` must reject the mode switch with the exact #70 error.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

import { repoRoot, hostModule, hostRoots, inactiveDetail } from '../../tests/support/host-closure.mjs'

const BASELINE = process.argv.includes('--baseline')
const DISTRO = process.env.WSL_COMPAT_DISTRO ?? 'Ubuntu'
const SCRATCH = mkdtempSync(join(tmpdir(), 'dsh-p70-'))
const lib = file => join(repoRoot, 'lib', file).replaceAll('\\', '/')
const outOf = error => String(error?.message ?? error ?? 'unknown')
const within = (promise, ms, label) => Promise.race([
  Promise.resolve(promise),
  new Promise((_, reject) => { setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms) }),
])

/** The exact rejection #70 reported, from @deepseek-ai/dsh-terminal-bash/src/index.ts:57. */
const FENCE_ERROR = /cannot change sandbox mode from ".*" to ".*" while persistent terminal sessions are open or being created/

function inDistro(command) {
  const run = spawnSync('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-lc', command], { encoding: 'utf8' })
  if (run.status !== 0) throw new Error(`wsl -d ${DISTRO} exited ${run.status}: ${(run.stderr ?? '').trim()}`)
  return (run.stdout ?? '').trim()
}

async function main() {
  const { transformPresetForWsl } = await import(pathToFileURL(join(repoRoot, 'src', 'host', 'variants.ts')).href)
  const presetFile = join(repoRoot, 'ci', 'deps', 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets', 'standard.patch.yml')
  const lines = readFileSync(presetFile, 'utf8').split('\n')
  const indentOf = line => line.match(/^[ ]*/)[0].length
  const at = lines.findIndex(line => /^[ ]+plugins:[ ]*$/.test(line))
  const base = indentOf(lines[at])
  const body = []
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== '' && indentOf(line) <= base - 2) break
    body.push(line.slice(Math.min(base + 2, line.length)))
  }
  const variant = transformPresetForWsl(
    body.join('\n'),
    lib('shell.js'),
    lib('fs.js'),
    {
      relayPath: lib('wsl-relay.js'),
      nodePath: process.execPath.replaceAll('\\', '/'),
      sandboxPath: lib('wsl-sandbox.js'),
      bashPath: lib('wsl-bash-tool.js'),
      terminalTool: lib('wsl-terminal-tool.js'),
      // The negative control is the production path's fallback: no override -> host registry.
      terminalService: BASELINE ? undefined : lib('wsl-terminal-service.js'),
      mode: 'session',
    },
    lib('wsl-search.js'),
    lib('wsl-jobs.js'),
    lib('wsl-image-tool.js'),
  )
  const doorRow = variant.split('\n').find(line => line.includes('id: terminal-door'))
  if (doorRow === undefined) throw new Error('generated variant has no terminal-door group')
  const ptyRow = variant.split('\n').find(line => line.includes('name:') && (line.includes('wsl-terminal-service.js') || line.includes("'@deepseek-ai/dsh-terminal'")))
  console.log(`P70 arm=${BASELINE ? 'BASELINE (unfixed)' : 'FIXED'} door-pty=${ptyRow?.trim()}`)

  const profileBootFile = hostRoots()
    .map(root => join(root, '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js'))
    .find(candidate => { try { readFileSync(candidate); return true } catch { return false } })
  if (profileBootFile === undefined) throw new Error('@deepseek-ai/dsh/profile-boot.js absent — run `node ci/install-pinned.mjs`')
  const { runProfile } = await import(pathToFileURL(profileBootFile).href)
  const { createLaunchEnvironmentSnapshot } = (await hostModule('@deepseek-ai/dsh-launch-environment')).namespace
  const providers = {
    'system-prompt': await hostModule('@deepseek-ai/dsh-system-prompt'),
    tools: await hostModule('@deepseek-ai/dsh-tools'),
    'fs-local': await hostModule('@deepseek-ai/dsh-fs-local'),
    attachment: await hostModule('@deepseek-ai/dsh-attachment-local'),
    llm: await hostModule('@deepseek-ai/dsh-llm'),
    'tool-fs': await hostModule('@deepseek-ai/dsh-tool-fs'),
    webserver: await hostModule('@deepseek-ai/dsh-host-webserver'),
    'working-directory': await hostModule('@deepseek-ai/dsh-working-directory'),
    'session-projection': await hostModule('@deepseek-ai/dsh-session-projection'),
    subprocess: await hostModule('@deepseek-ai/dsh-subprocess-local'),
    'sandbox-policy': await hostModule('@deepseek-ai/dsh-sandbox-policy'),
    'sandbox-local': await hostModule('@deepseek-ai/dsh-sandbox-local'),
    'jobs-local': await hostModule('@deepseek-ai/dsh-jobs-local'),
    'tool-jobs': await hostModule('@deepseek-ai/dsh-tool-jobs'),
    agents: await hostModule('@deepseek-ai/dsh-agent'),
    terminal: await hostModule('@deepseek-ai/dsh-terminal'),
    sessions: await hostModule('@deepseek-ai/dsh-session'),
  }
  const row = (id, file) => [`    - id: ${id}`, `      name: '${file.replaceAll('\\', '/')}'`]
  const worldAt = variant.split('\n').findIndex(line => line === '- id: wsl-world')
  if (worldAt < 0) throw new Error('generated variant carries no `- id: wsl-world` group')
  const worldRows = variant.split('\n').slice(worldAt)
    .filter(line => line.trim() !== '')
    .map((line, index) => (index === 0 ? `    - ${line.replace(/^- /, '')}` : `    ${line}`))

  const home = join(SCRATCH, 'home')
  const profileDir = join(home, 'profiles', 'p70')
  const scope = join(profileDir, 'node_modules', '@deepseek-ai')
  mkdirSync(scope, { recursive: true })
  const closure = join(repoRoot, 'ci', 'deps', 'node_modules', '@deepseek-ai')
  for (const pkg of ['dsh-tool-fs', 'dsh-attachment-local', 'dsh-attachment']) {
    symlinkSync(join(closure, pkg), join(scope, pkg), 'junction')
  }
  writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify({
    name: 'dsh-profile-p70', private: true, dependencies: {}, dsh: { profile: { bundles: [] } },
  }, null, 2)}\n`, 'utf8')
  const overlayRows = [
    ...row('system-prompt', providers['system-prompt'].file),
    ...row('tools', providers.tools.file),
    ...row('attachment', providers.attachment.file),
    ...row('llm', providers.llm.file),
    ...row('fs-local', providers['fs-local'].file),
    ...row('tool-fs', providers['tool-fs'].file),
    ...row('session-projection', providers['session-projection'].file),
    ...row('working-directory', providers['working-directory'].file),
    ...row('subprocess', providers.subprocess.file),
    ...row('sandbox-local', providers['sandbox-local'].file),
    ...row('sandbox-policy', providers['sandbox-policy'].file),
    ...row('jobs-local', providers['jobs-local'].file),
    ...row('tool-jobs', providers['tool-jobs'].file),
    ...row('agents', providers.agents.file),
    ...row('terminal', providers.terminal.file),
    ...row('sessions', providers.sessions.file),
    ...row('webserver', providers.webserver.file),
    '      config:',
    '        host: 127.0.0.1',
    '        port: 0',
    ...worldRows,
  ]
  writeFileSync(join(profileDir, 'overlay.yml'), ['- insert:', ...overlayRows, ''].join('\n'), 'utf8')
  process.env.DSH_HOME = home
  const environment = createLaunchEnvironmentSnapshot([{ source: 'process', values: { ...process.env } }])

  const linuxHome = inDistro('printf %s "$HOME"')
  const uncCwd = `\\\\wsl.localhost\\${DISTRO}${linuxHome.replaceAll('/', '\\')}`
  const { setSandboxMode } = providers['sandbox-policy'].namespace

  const boot = await within(runProfile({ environment, profile: 'p70', patchFiles: [join(profileDir, 'overlay.yml')], args: [] }), 120_000, 'boot p70')
  const ctx = boot.ctx
  try {
    const inactive = await inactiveDetail(ctx, ctx.get('loader'))
    if (inactive !== '') throw new Error(`loader entries did not activate: ${inactive}`)
    console.log('P70 world-rows-activated: OK')

    // `sessions.create()` enters AND announces `session/created`, which the session log
    // requires before it will accept `sandbox/mode` appends.
    const session = ctx.get('sessions').create('p70-session', { meta: { cwd: uncCwd } })
    // A live agent registered in the host's agent registry: `dsh-terminal` checks exact object
    // identity (`ctx.get('agents')?.get(owner.id) === owner`) before spawning a PTY.
    const agent = {
      id: session.id,
      session,
      ctx,
      options: { provider: 'p70-probe', model: 'p70-probe' },
    }
    ctx.get('agents').enter(agent)
    const execution = () => ({ signal: AbortSignal.timeout(60_000), agent })

    // Open the real keyboard door: a real PTY in the distribution, registered in the door realm.
    const tool = ctx.get('tools').get('wsl_terminal')
    if (tool === undefined) throw new Error('wsl_terminal is not registered in this world')
    const open = await within(tool.execute({ action: 'open' }, execution()), 60_000, 'wsl_terminal.open')
    const list = await within(tool.execute({ action: 'list' }, execution()), 30_000, 'wsl_terminal.list')
    console.log(`P70 wsl_terminal.open: ${JSON.stringify({ sessionId: open.sessionId, keys: Object.keys(open) })}`)
    console.log(`P70 wsl_terminal.list: ${JSON.stringify(list).trim().replace(/\s+/g, ' ')}`)

    // Observe the exact event the host's fence listens to, so a green cannot come from
    // a synthetic session whose dispatch never reaches `internal/dispatch`.
    let observed = false
    ctx.on('internal/dispatch', (_mode, name, args) => {
      if (name === 'session/event' && args[1]?.type === 'sandbox/mode') {
        observed = true
        console.log(`P70 dispatch: session/event sandbox/mode -> ${args[1].data?.mode}`)
      }
    }, { global: true })
    const policy = ctx.get('sandboxPolicy')
    const initial = policy.overrideOf(session) ?? policy.defaultMode
    const target = initial === 'read-only' ? 'workspace-write' : 'read-only'
    console.log(`P70 initial-mode: ${initial}, target-mode: ${target}`)

    // The host's real mode-change write path: setSandboxMode -> session.append('sandbox/mode').
    let rejection = null
    try {
      setSandboxMode(session, target)
    } catch (error) {
      rejection = outOf(error)
    }
    const mode = policy.overrideOf(session) ?? policy.defaultMode
    console.log(`P70 mode-after-switch: ${mode}; rejection: ${rejection ?? 'NONE'}`)

    const expected = observed && (BASELINE ? FENCE_ERROR.test(rejection ?? '') : rejection === null && mode === target)
    const verdict = expected ? 'GREEN' : 'RED'
    console.log(`P70 VERDICT ${verdict} (arm=${BASELINE ? 'baseline' : 'fixed'})`)
    if (!expected) process.exitCode = 1

    // Close the door before tearing down the profile.
    try {
      const sessions = JSON.parse(JSON.stringify(list))
      const id = sessions?.sessions?.[0]?.sessionId ?? sessions?.[0]?.sessionId
      if (id !== undefined) await within(tool.execute({ action: 'close', sessionId: id }, execution()), 15_000, 'wsl_terminal.close')
    } catch { /* teardown best-effort */ }
  } finally {
    await Promise.resolve(ctx.dispose?.()).catch(() => {})
    rmSync(SCRATCH, { recursive: true, force: true })
  }
  // The relay child and webserver can keep the event loop alive after teardown.
  process.exit(process.exitCode ?? 0)
}

main().catch((error) => {
  console.error(`P70 HARNESS ERROR: ${outOf(error)}`)
  try { rmSync(SCRATCH, { recursive: true, force: true }) } catch { /* ignore */ }
  process.exit(2)
})
