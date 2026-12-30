// Exercise the stock optional bundles beside a generated WSL world. The separate
// worktree-session probe runs the routed profile and verifies persisted sessions.
// The Forge shell trigger is synthetic. No Relay is published by the liveshare arm.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mountedRow as row, mountedPath, inactiveDetail, hostFile } from './host-closure.mjs'
import { consumerProbe, entryOf } from './consumer-probe.mjs'
import { within, message } from './profile-fixture.mjs'
import { finish } from './report.mjs'

const SCRATCH = mkdtempSync(join(tmpdir(), 'dsh-w138-bundles-'))
const { add, agent, arm: run, control, realmOf, report, scratchRepo } = await consumerProbe({
  sessionId: 'agent-w138',
  tag: 'w138', scratch: SCRATCH, finish,
  label: 'W138-OPTIONAL-BUNDLES',
  summary: ' — opt-in-bundle consumers and their service providers',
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

// Let runProfile load the pinned Forge bundle itself. Its rc.5 panel and
// tool share one worktree service at the profile level.
const FORGE_SUPPORT_ROWS = [
  ...row('typert', '@deepseek-ai/dsh-typert-registry'),
  ...row('agent', '@deepseek-ai/dsh-agent'),
  ...row('shell-env', '@deepseek-ai/dsh-shell-env'),
  ...row('bash-sandbox', '@deepseek-ai/dsh-bash-sandbox'),
  ...row('working-directory', '@deepseek-ai/dsh-working-directory'),
]

// ── arm 1: the forge bundle, at the profile level its own patch mounts it in ──
await arm('forge', FORGE_SUPPORT_ROWS, async (ctx, loader) => {
  add('forge-bundle', ctx.profileContext.startedBundles.includes('@deepseek-ai/dsh-experimental-forge-bundle')
    && entryOf(loader, 'worktree')?.fiber?.state === 2
    && entryOf(loader, 'forge-panel')?.options.name === '@deepseek-ai/dsh-experimental-client-ui-forge'
    && entryOf(loader, 'forge-session')?.options.name === '@deepseek-ai/dsh-experimental-forge-session'
    && entryOf(loader, 'forge-panel')?.fiber?.state === 2 && entryOf(loader, 'forge-session')?.fiber?.state === 2,
    'stock Forge bundle and worktree service at profile scope')
  control(loader, ' — the reader cannot separate root from isolate; no realm row below is a reading')
  const panelFs = realmOf(loader, 'forge-panel', 'fs')
  const panelSandbox = realmOf(loader, 'forge-panel', 'sandbox')
  const sessionShell = realmOf(loader, 'forge-session', 'shell')
  add('realm:forge-panel-fs', holdsHost(panelFs) && panelFs.provider === 'LocalFileSystem',
    `forge-panel at profile scope: ${JSON.stringify(panelFs)} · root fs is ${ctx.get('fs', false)?.constructor?.name}`)
  add('realm:forge-panel-sandbox', holdsHost(panelSandbox) && panelSandbox.provider === 'LocalSandboxProvider', JSON.stringify(panelSandbox))
  add('realm:forge-session-shell', holdsHost(sessionShell),
    `${JSON.stringify(sessionShell)} · root shell is ${ctx.get('shell', false)?.constructor?.name}`)

  // diffBases resolves the checkout and runs Git under the profile policy.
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
      const branches = await within(panel.diffBases(agent.session, null, 'w138', AbortSignal.timeout(40_000)), 60_000, 'forgePanel.diffBases')
      add('forge-panel-branches', confineCalls.length > 0 && JSON.stringify(branches).includes('w138-probe-branch'),
        `diffBases() returned ${JSON.stringify(branches).slice(0, 200)} · root sandbox.confine ran ${confineCalls.length} time(s)`
        + `${confineCalls.length > 0 ? ` (first argv: ${JSON.stringify(confineCalls[0]).slice(0, 120)})` : ' — read-only did not reach confine; the sandbox pair is not answered by this call'}`)
    } catch (error) {
      add('forge-panel-branches', false, `diffBases() threw: ${message(error).slice(0, 240)} · confine ran ${confineCalls.length} time(s)`)
    }
  }

  // forge-session's shell consumer: a tools/result listener that runs a gh PR-reference lookup through
  // the shell service it holds. The trigger is the host's own event shape (dsh-tools pipeline.js:584),
  // emitted synthetically against the isolated repository without a remote. The listener
  // and the shell.execute are the real package code; the root shell.execute is instrumented to read the
  // lookup spec it receives.
  const shell = ctx.get('shell', false)
  const shellCalls = []
  let resolved = false
  const originalResolve = shell.resolve.bind(shell)
  shell.resolve = spec => {
    resolved = true
    return originalResolve(spec)
  }
  if (shell?.execute) {
    const originalExecute = shell.execute.bind(shell)
    shell.execute = async (spec) => {
      const started = originalExecute(spec)
      shellCalls.push({ command: spec.command, workdir: spec.workdir, started })
      return started
    }
  }
  const exec = {
    token: {}, name: 'bash', callId: 'w138-probe', agent, parent: undefined,
    signal: AbortSignal.timeout(30_000), arguments: { command: 'gh api repos/:owner/:repo/pulls/1' },
  }
  const result = {
    isError: false,
    value: { kind: 'foreground', cwd: FORGE_REPO, exitCode: 0, signal: null, timedOut: false, aborted: false },
    content: [],
  }
  ctx.emit('tools/result', exec, result)
  const deadline = Date.now() + 5_000
  while (shellCalls.length === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 200))
  if (shellCalls.length === 0) {
    add('forge-session-lookup', false, 'tools/result did not reach shell.execute (resolve reached: ' + resolved + ')')
  } else {
    const call = shellCalls[0]
    let outcome = '(result not awaited)'
    try {
      const value = await within((await call.started).result(), 30_000, 'gh lookup result')
      outcome = `exitCode=${value?.exitCode}`
    } catch (error) { outcome = `threw: ${message(error).slice(0, 140)}` }
    add('forge-session-lookup', resolved && /gh pr view 1/.test(call.command) && call.workdir === FORGE_REPO,
      `listener ran the lookup through the ROOT shell: command=${JSON.stringify(call.command)} workdir=${JSON.stringify(call.workdir)} · ${outcome}`
      + ' · trigger was a synthetic tools/result; the listener/resolve/execute are the real package code')
  }
}, { mode: 'read-only', bundles: ['@deepseek-ai/dsh-experimental-forge-bundle'] })

// ── arm 2: liveshare, at the profile level its own patch mounts it in ──
await arm('liveshare', () => [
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
await arm('terminal-panel', () => [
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
  ...(hostFile('@deepseek-ai/dsh-tool-document')
    ? row('tool-document', '@deepseek-ai/dsh-tool-document')
    : row('tool-office', '@deepseek-ai/dsh-tool-office')),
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
  const tool = ctx.tools.get('document_convert', agent) ?? ctx.tools.get('office_convert', agent)
  if (tool === undefined) {
    add('office-tool-convert-fs', false, 'No conversion tool registered after the Office skill marker')
    return
  }
  const converted = await within(tool.execute({ input: 'probe.docx', format: 'pdf' }, {
    agent,
    signal: AbortSignal.timeout(10_000),
  }), 15_000, 'office_convert')
  add('office-tool-convert-fs', toolBytes > 0 && converted.file !== undefined,
    `${tool.name} consumed ${toolBytes} source byte(s) through resolve/stat/readByteRange/readBytes; converter boundary was substituted`)
})

report()
