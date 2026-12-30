// #138. Mount optional bundles as shipped. The forge panel isolates only
// worktrees, so its fs and sandbox should still be the host's. W138_ONLY
// selects a diagnostic arm. No Relay is published by the liveshare arm.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mountedRow as row, mountedPath, inactiveDetail } from './host-closure.mjs'
import { consumerProbe, entryOf } from './consumer-probe.mjs'
import { within, message } from './profile-fixture.mjs'
import { finish } from './report.mjs'

const SCRATCH = mkdtempSync(join(tmpdir(), 'dsh-w138-bundles-'))
const { add, agent, arm: run, control, realmOf, report, scratchRepo } = await consumerProbe({
  sessionId: 'session-w138-forge',
  tag: 'w138', scratch: SCRATCH, finish,
  label: 'W138-OPTIONAL-BUNDLES',
  summary: ' — the 0.2.2-rc.1 opt-in-bundle consumers, called, and the realm each holds',
  skip: 'SKIP: optional-bundle-consumers — the realm question is about the Windows fs/sandbox providers beside a WSL isolate; the ubuntu runner cannot answer it',
  cleanup: () => rmSync(SCRATCH, { recursive: true, force: true }),
})

const FORGE_REPO = scratchRepo('forge', 'w138-probe-branch')
const OFFICE_FILE = join(FORGE_REPO, 'probe.docx')
writeFileSync(OFFICE_FILE, Buffer.from('PK\u0003\u0004office-consumer-probe'))

const arm = (name, rows, measure, options) => run(name, rows, measure, { workspaceRoot: FORGE_REPO, ...options })
// The profile level reads as the root service symbol (Symbol(fs)), not 'root' — measured 2026-11-07.
// The signal that a consumer holds the HOST's provider rather than ours is the absence of the
// '#wsl-world' realm suffix our isolate stamps, plus the host provider's constructor name.
const holdsHost = realm => typeof realm === 'object' && !String(realm.realm).includes('#wsl-world')

// The forge bundle's own patch rows, verbatim in shape, names resolved to the release under test.
const FORGE_ROWS = [
  ...row('worktree', '@deepseek-ai/dsh-experimental-worktree'),
  ...row('tool-worktree', '@deepseek-ai/dsh-experimental-tool-worktree'),
  ...row('forge', '@deepseek-ai/dsh-experimental-forge'),
  ...row('forge-github', '@deepseek-ai/dsh-experimental-forge-github'),
  ...row('forge-session', '@deepseek-ai/dsh-experimental-forge-session'),
  '    - id: optional-forge-panel',
  '      name: cordis:group',
  '      group: true',
  '      isolate:',
  '        worktrees: true',
  '      config:',
  '        - id: forge-worktree',
  `          name: '${mountedPath('@deepseek-ai/dsh-experimental-worktree')}'`,
  '        - id: forge-panel',
  `          name: '${mountedPath('@deepseek-ai/dsh-experimental-client-ui-forge')}'`,
]
// The services the forge chain injects that the minimal rc.2 base does not carry.
const FORGE_SUPPORT_ROWS = [
  // The shared base mounts the session store. @deepseek-ai/dsh-session now exports data types and validators.
  ...row('typert', '@deepseek-ai/dsh-typert-registry'),
  ...row('agent', '@deepseek-ai/dsh-agent'),
  ...row('shell-env', '@deepseek-ai/dsh-shell-env'),
  ...row('bash-sandbox', '@deepseek-ai/dsh-bash-sandbox'),
  ...row('working-directory', '@deepseek-ai/dsh-working-directory'),
]

// ── arm 1: the forge bundle, at the profile level its own patch mounts it in ──
await arm('forge', [...FORGE_SUPPORT_ROWS, ...FORGE_ROWS], async (ctx, loader) => {
  control(loader, ' — the reader cannot separate root from isolate; no realm row below is a reading')
  const panelFs = realmOf(loader, 'forge-panel', 'fs')
  const panelSandbox = realmOf(loader, 'forge-panel', 'sandbox')
  const sessionShell = realmOf(loader, 'forge-session', 'shell')
  add('realm:forge-panel-fs', holdsHost(panelFs) && panelFs.provider === 'LocalFileSystem',
    `forge-panel inside optional-forge-panel (isolate cuts only worktrees): ${JSON.stringify(panelFs)} · root fs is ${ctx.get('fs', false)?.constructor?.name}`)
  add('realm:forge-panel-sandbox', holdsHost(panelSandbox) && panelSandbox.provider === 'LocalSandboxProvider', JSON.stringify(panelSandbox))
  add('realm:forge-session-shell', holdsHost(sessionShell),
    `${JSON.stringify(sessionShell)} · root shell is ${ctx.get('shell', false)?.constructor?.name}`)

  // branches() canonicalises through fs. Only workspace-write makes runGit call confine.
  const sandbox = ctx.get('sandbox', false)
  const confineCalls = []
  if (sandbox?.confine) {
    const originalConfine = sandbox.confine.bind(sandbox)
    sandbox.confine = (...args) => { confineCalls.push(args[0]); return originalConfine(...args) }
  }
  const panel = ctx.get('forgePanel', false)
  if (panel === undefined) {
    add('forge-panel-branches', false, `no forgePanel service — entries not activated: ${await inactiveDetail(ctx, loader) || '(all report state 2)'}`)
  } else {
    try {
      const branches = await within(panel.branches(agent.session, AbortSignal.timeout(40_000)), 60_000, 'forgePanel.branches')
      add('forge-panel-branches', true,
        `branches() returned ${JSON.stringify(branches).slice(0, 200)} · root sandbox.confine ran ${confineCalls.length} time(s)`
        + `${confineCalls.length > 0 ? ` (first argv: ${JSON.stringify(confineCalls[0]).slice(0, 120)})` : ' — workspace-write did not reach confine; the sandbox pair is not answered by this call'}`)
    } catch (error) {
      add('forge-panel-branches', false, `branches() threw: ${message(error).slice(0, 240)} · confine ran ${confineCalls.length} time(s)`)
    }
  }

  // Use the pipeline's tools/result shape. Only the event is synthetic:
  // keep the listener and shell execution live and record the lookup handle.
  const shell = ctx.get('shell', false)
  const shellCalls = []
  if (shell?.execute) {
    const originalExecute = shell.execute.bind(shell)
    shell.execute = async (spec) => {
      const handle = await originalExecute(spec)
      shellCalls.push({ command: spec?.command, workdir: spec?.workdir, handle })
      return handle
    }
  }
  const exec = {
    name: 'bash', callId: 'w138-probe', agent, parent: undefined,
    signal: AbortSignal.timeout(30_000), arguments: { command: 'gh pr view 1 --repo cli/cli' },
  }
  const result = {
    isError: false,
    value: { kind: 'foreground', cwd: FORGE_REPO, exitCode: 0, signal: null, timedOut: false, aborted: false },
    content: [],
  }
  ctx.emit('tools/result', exec, result)
  const deadline = Date.now() + 20_000
  while (shellCalls.length === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 200))
  if (shellCalls.length === 0) {
    add('forge-session-lookup', false, 'the tools/result listener never reached shell.execute — either the event shape is wrong or the listener did not register (forge-session inactive?)')
  } else {
    const call = shellCalls[0]
    let outcome = '(result not awaited)'
    try {
      const value = await within(call.handle.result(), 30_000, 'gh lookup result')
      outcome = `exitCode=${value?.exitCode} stdout=${JSON.stringify(value?.stdout?.text ?? value?.stdout ?? '').slice(0, 120)}`
    } catch (error) { outcome = `threw: ${message(error).slice(0, 140)}` }
    add('forge-session-lookup', true,
      `listener ran the lookup through the ROOT shell: command=${JSON.stringify(call.command)} workdir=${JSON.stringify(call.workdir)} · ${outcome}`
      + ' · trigger was a synthetic tools/result (the distribution could not boot); the listener/resolve/execute are the real package code')
  }
}, { mode: 'workspace-write' })

// ── arm 2: liveshare, at the profile level its own patch mounts it in ──
await arm('liveshare', [
  ...row('typert', '@deepseek-ai/dsh-typert-registry'),
  ...row('credentials', '@deepseek-ai/dsh-credentials-local'),
  ...row('connection', '@deepseek-ai/dsh-client-connection'),
  ...row('working-directory', '@deepseek-ai/dsh-working-directory'),
  '    - id: liveshare-share-host',
  `      name: '${mountedPath('@deepseek-ai/dsh-experimental-liveshare')}'`,
  '      config:',
  `        ownerStateFile: "${join(SCRATCH, 'liveshare-owner-state.json').replaceAll('\\', '/')}"`,
], async (ctx, loader) => {
  const shareFs = realmOf(loader, 'liveshare-share-host', 'fs')
  add('realm:liveshare-fs', holdsHost(shareFs) && shareFs.provider === 'LocalFileSystem',
    `${JSON.stringify(shareFs)} · root fs is ${ctx.get('fs', false)?.constructor?.name}`)
  const shares = ctx.get('liveshareShares', false)
  if (shares === undefined) {
    add('liveshare-list', false, `no liveshareShares service — entries not activated: ${await inactiveDetail(ctx, loader) || '(all report state 2)'}`)
  } else {
    try {
      const listed = await within(shares.list(), 20_000, 'liveshareShares.list')
      add('liveshare-list', true, `list() returned ${JSON.stringify(listed).slice(0, 160)} — a real service call, but not the fs consumer`)
    } catch (error) {
      add('liveshare-list', false, `list() threw: ${message(error).slice(0, 180)}`)
    }
  }
  add('liveshare-fs-site', true,
    'the fs consumer is applySourceAccess (lib/index.js:4096 get("fs"), :4110 fs.resolve), reached only after a share publishes to a live Relay (:1195) or on a mode change of a published share (:1306/:1344). '
    + 'With no Relay it is unreachable, so fs x dsh-experimental-liveshare stays mounted-but-uncalled. '
    + 'shell x dsh-experimental-liveshare is a derivation false positive: the only match is a JSDoc comment (`ctx.shell`\'s job, :3266); the package\'s real inject is ["connection"] (:7324) and it never consumes shell.')
})

// ── arm 3: the optional terminal panel, in the bundle's own terminals isolate ──
await arm('terminal-panel', [
  ...row('typert', '@deepseek-ai/dsh-typert-registry'),
  ...row('working-directory', '@deepseek-ai/dsh-working-directory'),
  ...row('terminal-controller', '@deepseek-ai/dsh-api-terminal-controller'),
  '    - id: optional-persistent-terminals',
  '      name: cordis:group',
  '      group: true',
  '      isolate:',
  '        terminals: true',
  '      config:',
  '        - id: optional-terminal-registry',
  `          name: '${mountedPath('@deepseek-ai/dsh-terminal')}'`,
  '        - id: optional-terminal-panel',
  `          name: '${mountedPath('@deepseek-ai/dsh-terminal-panel')}'`,
  '        - id: optional-tool-terminal',
  `          name: '${mountedPath('@deepseek-ai/dsh-tool-terminal')}'`,
], async (ctx, loader) => {
  const registry = entryOf(loader, 'optional-terminal-registry')
  const terminals = registry?.ctx?.get('terminals', false)
  if (terminals === undefined) {
    add('terminal-panel-backend', false, `no terminals service in the bundle isolate — the optional bundle did not activate: ${await inactiveDetail(ctx, loader) || '(all entries report active)'}`)
    return
  }
  try {
    const backends = await within(Promise.resolve(terminals.listBackends()), 10_000, 'terminals.listBackends')
    const names = backends.map(backend => typeof backend === 'string' ? backend : backend?.name)
    add('terminal-panel-backend', names.includes('shell'),
      `the panel registered its backend at boot: ${JSON.stringify(backends)}`)
  } catch (error) {
    add('terminal-panel-backend', false, `listBackends threw: ${message(error).slice(0, 180)}`)
  }
})

// ── arm 4: Office kit and tool, with only the converter boundary substituted ──
await arm('office', () => [
  ...row('typert', '@deepseek-ai/dsh-typert-registry'),
  ...row('agent', '@deepseek-ai/dsh-agent'),
  ...row('working-directory', '@deepseek-ai/dsh-working-directory'),
  ...row('office-kit', '@deepseek-ai/dsh-office-kit'),
  '      config:',
  `        outputDirectory: "${join(SCRATCH, 'office-output').replaceAll('\\', '/')}"`,
  ...row('tool-office', '@deepseek-ai/dsh-tool-office'),
], async (ctx) => {
  const kit = ctx.get('officeKit', false)
  if (kit === undefined) {
    add('office-kit-render-fs', false, 'no officeKit service — the row did not activate')
    add('office-tool-convert-fs', false, 'no officeKit service — the tool cannot run')
    return
  }
  const fs = ctx.get('fs')
  const target = await fs.resolve(OFFICE_FILE)
  const info = await fs.stat(target)
  const absolutePath = fs.processPath(target)
  ctx.provide('workspaceFiles', {
    readBytes: async () => ({ absolutePath, version: info.version }),
    stat: async () => ({ absolutePath, version: info.version, bytes: info.size }),
  })

  let kitBytes = 0
  kit.convert = async (request, signal) => {
    const read = await request.source.read(signal, 1024)
    kitBytes += read.bytes.byteLength
    return { pdf: Buffer.from('%PDF'), missingFonts: [], generation: kit.generation }
  }
  const rendered = await within(kit.renderFile(
    { sessionId: agent.session.id, workspaceRoot: FORGE_REPO },
    OFFICE_FILE,
    'foreground',
    AbortSignal.timeout(10_000),
  ), 15_000, 'officeKit.renderFile')
  add('office-kit-render-fs', kitBytes > 0 && rendered.bytes === 4,
    `renderFile consumed ${kitBytes} source byte(s) through the root fs; converter boundary was substituted`)

  let toolBytes = 0
  kit.convertTo = async (request, signal) => {
    const read = await request.source.read(signal, 1024)
    toolBytes += read.bytes.byteLength
    return { path: join(kit.outputDirectory, 'probe.pdf'), bytes: 4, missingFonts: [] }
  }
  ctx.emit('tools/result', { name: 'skill', agent, arguments: { name: 'office' } }, { isError: false })
  const tool = ctx.tools.get('office_convert')
  if (tool === undefined) {
    add('office-tool-convert-fs', false, 'office_convert was not registered after the Office skill marker')
    return
  }
  const converted = await within(tool.execute({ input: 'probe.docx', format: 'pdf' }, {
    agent,
    signal: AbortSignal.timeout(10_000),
  }), 15_000, 'office_convert')
  add('office-tool-convert-fs', toolBytes > 0 && converted.file !== undefined,
    `office_convert consumed ${toolBytes} source byte(s) through resolve/stat/readByteRange/readBytes; converter boundary was substituted`)
})

report()
