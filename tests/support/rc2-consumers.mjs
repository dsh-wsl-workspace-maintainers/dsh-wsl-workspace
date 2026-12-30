// #92. Measure working directory and change tracking at the profile level used
// by dsh-base and dsh-web-app. Compare opt-in worktrees beside and inside the
// isolate: the provider depends on the mount point. W92_ONLY selects one arm.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostFile, mountedRow as row, mountedPath, inactiveDetail } from './host-closure.mjs'
import { consumerProbe, entryOf } from './consumer-probe.mjs'
import { within, message } from './profile-fixture.mjs'
import { finish } from './report.mjs'

const SCRATCH = mkdtempSync(join(tmpdir(), 'dsh-w92-consumers-'))
const DISTRO = process.env.WSL_COMPAT_DISTRO ?? 'Ubuntu'
// A directory that exists on this machine's distribution: `workingDirectory.ensure` resolves and stats
// it through the host's local fs, and a fixture that is not there would read as a product failure.
const LINUX_HOME = `\\home\\${process.env.WSL_COMPAT_USER ?? 'ruler'}`
const UNC_CWD = `\\\\wsl.localhost\\${DISTRO}${LINUX_HOME}`
const LINUX_CWD = LINUX_HOME.replaceAll('\\', '/')
// Written through the isolate fs, read back by the host fs, removed by the arm that wrote it. Module-level
// because two rows in arm 2 need the same path and only one of them is skipped when the emitter is absent.
const PROBE_FILE = '/tmp/w92-changes-probe.txt'

const { add, agent, arm: run, control, makeSession, realmOf, report, scratchRepo } = await consumerProbe({
  tag: 'w92', workspaceRoot: UNC_CWD, scratch: SCRATCH, finish,
  label: 'W92-RC2-CONSUMERS',
  summary: ' — the rc.2 consumers, called, and the realm each holds',
  skip: 'SKIP: rc2-consumers — the realm question is about `\\\\wsl.localhost\\…` spellings and the Windows fs provider; the ubuntu runner cannot answer it',
})

const arm = (name, rows, measure, inside) => run(name, rows, measure, { inside })
agent.session = makeSession('session-w92', UNC_CWD)
const working = row('working-directory', '@deepseek-ai/dsh-working-directory')

await arm('wd', working, async (ctx, loader) => {
  control(loader, ' — the reader cannot separate the root realm from the isolate, so no realm row in this file is a reading')
  add('realm:working-directory', typeof realmOf(loader, 'working-directory') === 'object', JSON.stringify(realmOf(loader, 'working-directory')))
  const wd = ctx.get('workingDirectory', false)
  if (wd === undefined) { add('wd-root', false, 'no workingDirectory service even with the row mounted'); return }
  try {
    const ensured = await within(wd.ensure(agent, AbortSignal.timeout(20_000)), 30_000, 'workingDirectory.ensure')
    add('wd-root', typeof ensured === 'string' && ensured.length > 0,
      `ensure() for a WSL session returned ${JSON.stringify(ensured)} · UNC survived = ${String(ensured).includes('wsl.localhost')} · Linux path = ${String(ensured).includes(LINUX_CWD)}`)
  } catch (error) {
    add('wd-root', false, `ensure() threw: ${message(error).slice(0, 180)}`)
  }
})

// ── arm 2: does a write through OUR fs still reach the host's change tracker? ──
// The tool emits a target object. The root recorder reads targetKey through its
// own fs.processPath. Check the crossing, mapping and visibility independently:
// summary needs both a live turn/start and tools/pre-execute to attach.
await arm('changes', [
  ...working,
  ...row('workspace-changes', '@deepseek-ai/dsh-workspace-changes'),
], async (ctx, loader) => {
  const worldFs = realmOf(loader, 'fs-wsl')
  const recorderFs = realmOf(loader, 'workspace-changes')
  add('realm:workspace-changes', typeof recorderFs === 'object', JSON.stringify(recorderFs))
  // Both sides of the boundary in one reading, so the claim below cannot be mistaken for an assumption:
  // `fs-wsl` is this plugin's provider inside the isolate, `workspace-changes` is the recorder outside it.
  add('realm:fs-wsl', typeof worldFs === 'object', `inside wsl-world ${JSON.stringify(worldFs)} · as the recorder sees it ${JSON.stringify(recorderFs)}`)
  const arrived = []
  for (const event of ['fs/write-intent', 'fs/edit-intent']) {
    ctx.on?.(event, (...args) => {
      const target = args[0]
      arrived.push({
        event,
        argTypes: args.map(value => value === null ? 'null' : value === undefined ? 'undefined'
          : typeof value === 'object' ? value.constructor?.name ?? 'object' : typeof value).join(','),
        targetKey: String(target?.targetKey),
        fields: target === null || typeof target !== 'object' ? '(not an object)' : Object.keys(target).join(','),
      })
    })
  }
  const tools = ctx.get('tools', false)
  const write = tools?.get?.('write')
  let emitterRan = false
  if (write === undefined) {
    // Missing peer under legacy-peer-deps is a named skip. With the peer
    // installed, an absent emitter must fail and report unmet injections.
    if (hostFile('@deepseek-ai/dsh-attachment') === null) {
      console.error('SKIP: w92 arm changes (fs x dsh-workspace-changes) — `dsh-tool-fs`, the emitter of fs/write-intent,'
        + ' needs its peer @deepseek-ai/dsh-attachment, which npm does not install under ci/deps/.npmrc legacy-peer-deps;'
        + ' the crossing was measured on a tree that carried it (2026-10-19) and is not measurable in this closure')
    } else {
      add('changes-write', false, 'no `write` tool in the booted world although its package is in the closure'
        + ` · entries not activated: ${await inactiveDetail(ctx, loader) || '(all entries report state 2)'}`)
    }
  } else {
    const target = PROBE_FILE
    try {
      const value = await within(write.execute({ file_path: target, content: 'W92_CHANGES_PROBE\n' },
        { signal: AbortSignal.timeout(30_000), agent }), 45_000, 'write.execute')
      emitterRan = true
      add('changes-write', !/error/i.test(JSON.stringify(value).slice(0, 200)),
        `wrote ${target} through the world's fs: ${JSON.stringify(value).slice(0, 120)}`)
    } catch (error) {
      add('changes-write', false, `write threw: ${message(error).slice(0, 180)}`)
    }
    add('changes-intent', arrived.length > 0, arrived.length === 0
      ? `NO fs/write-intent or fs/edit-intent reached the root realm for a write through the isolate's fs — the change tracker cannot see WSL edits`
      : `crossed to the root realm: ${JSON.stringify(arrived)}`)
    const intent = arrived.find(entry => entry.event === 'fs/write-intent')
    const rootFs = ctx.get('fs', false)
    if (intent === undefined) {
      add('changes-resolve', false, 'no write-intent target to resolve — the previous row already says the intent did not cross')
    } else {
      // Rebuild the target the way the emitter holds it: `targetKey` is the one field capture() reads, so a
      // `{ targetKey }` object is the same input the recorder gets, not a stand-in for the whole class.
      const mapped = (() => {
        try { return String(rootFs?.processPath?.({ targetKey: intent.targetKey }) ?? '(processPath returned nothing)') }
        catch (error) { return `threw: ${message(error).slice(0, 120)}` }
      })()
      const hostSeesIt = existsSync(mapped) && !mapped.startsWith('threw')
      add('changes-resolve', true,
        `root-realm fs.processPath({targetKey:${JSON.stringify(intent.targetKey)}}) = ${JSON.stringify(mapped)} · the host filesystem has that file = ${hostSeesIt}`
        + ` — this is the recorder's own resolve step: whatever it answers is the path the change panel stats, so a mapping that lands outside the distribution is what makes the panel blind even when the intent arrives`)
    }
  }
  const changes = ctx.get('workspaceChanges', false)
  if (changes === undefined) add('changes-service', false, 'workspaceChanges service absent with the row mounted')
  else {
    const summary = changes.summary(agent.session.id, 0)
    add('changes-service', true, `summary(${agent.session.id}, 0) = ${JSON.stringify(summary ?? undefined)} · undefined is the reading, not a failure: a recorder only attaches on a live turn/start plus tools/pre-execute, neither of which this arm has`)
  }
  const bash = tools?.get?.('bash', agent) ?? tools?.get?.('bash')
  if (bash !== undefined) {
    try {
      const value = await within(bash.execute({ command: `test -f ${PROBE_FILE} && echo WAS_IN_DISTRO; rm -f ${PROBE_FILE}; pwd`, description: 'w92: the host bash tool now asks workingDirectory for a cwd' },
        { signal: AbortSignal.timeout(30_000), agent }), 45_000, 'bash.execute')
      const body = JSON.stringify(value ?? null)
      add('bash-cwd', body.includes(LINUX_CWD) || body.includes(UNC_CWD),
        `cwd field=${JSON.stringify(value?.cwd)} · answer carries the Linux path = ${body.includes(LINUX_CWD)} · the write really landed in the distribution = ${emitterRan ? `${body.includes('WAS_IN_DISTRO')} (probe file then removed)` : 'not attempted (the emitter arm is skipped on this closure)'} · ${body.slice(0, 90)}`)
    } catch (error) {
      add('bash-cwd', false, `threw: ${message(error).slice(0, 200)}`)
    }
  }
})

// ── arm 3: the host's terminal tools, called through the terminals service in this world ──
await arm('terminals', [
  ...working,
  ...row('terminal', '@deepseek-ai/dsh-terminal'),
  ...row('tool-terminal', '@deepseek-ai/dsh-tool-terminal'),
], async (ctx, loader) => {
  const entry = entryOf(loader, 'tool-terminal')
  add('terminal-mounted', entry !== undefined, entry === undefined ? 'row did not activate' : entry.fiber?.state ?? 'present')
  const list = ctx.get('tools', false)?.get?.('terminal_list')
  if (list === undefined) {
    const names = (ctx.get('tools', false)?.schemas?.() ?? []).map(schema => schema?.name).filter(Boolean)
    add('terminal-list', false, `terminal_list not registered; names at this scope: ${names.slice(0, 14).join(',') || '(none read)'}`)
    return
  }
  try {
    const value = await within(list.execute({ description: 'w92: list terminals' }, { signal: AbortSignal.timeout(15_000), agent }), 25_000, 'terminal_list')
    add('terminal-list', true, `called through the terminals service in this world: ${JSON.stringify(value).slice(0, 160)}`)
  } catch (error) {
    add('terminal-list', false, `threw: ${message(error).slice(0, 200)}`)
  }
})

// ── arm 4: the worktree provider, called for real against a scratch git repo ──
// Root worktree reaches the host sandbox. Only the next mount can test ours.
await arm('worktree', [
  ...working,
  ...row('worktree', '@deepseek-ai/dsh-experimental-worktree'),
], async (ctx, loader) => {
  add('realm:worktree', typeof realmOf(loader, 'worktree') === 'object', JSON.stringify(realmOf(loader, 'worktree')))
  add('realm:worktree-sandbox', true, `mounted beside the isolate, ${JSON.stringify(realmOf(loader, 'worktree', 'sandbox'))}`)
  const worktrees = ctx.get('worktrees', false)
  if (worktrees === undefined) { add('worktree-call', false, 'no worktrees service with the row mounted at the root realm'); return }
  let winCwd
  try { winCwd = scratchRepo('root') } catch (error) {
    add('worktree-call', false, message(error))
    return
  }
  const wtAgent = { ...agent, id: 'agent-w92-git', session: makeSession('session-w92-git', winCwd) }
  try {
    const created = await within(worktrees.create(wtAgent, { name: 'w92-probe' }, AbortSignal.timeout(40_000)), 60_000, 'worktrees.create')
    add('worktree-call', true, `create() returned ${JSON.stringify(created).slice(0, 220)} · the checkout exists on disk = ${existsSync(String(created?.path ?? ''))}`)
  } catch (error) {
    add('worktree-call', false, `create() threw: ${message(error).slice(0, 260)}`)
  }
})

// ── arm 5: the same package, mounted INSIDE the isolate our providers live in ──
// Variant only: put worktree inside the group, leave workingDirectory and subprocess above it.
await arm('worktree-in-world', working, async (ctx, loader) => {
  const sandboxRealm = realmOf(loader, 'worktree', 'sandbox')
  const holdsOurs = typeof sandboxRealm === 'object' && sandboxRealm.provider === 'WslSandboxProvider'
  add('realm:worktree-sandbox-in-world', holdsOurs, `mounted inside wsl-world, ${JSON.stringify(sandboxRealm)}`
    + (holdsOurs ? '' : ' — the row did not land in the isolate, so this arm did not reach our provider and the sandbox row stays unanswered'))
  // A hidden service and an inactive entry need different diagnostics.
  const wtEntry = entryOf(loader, 'worktree')
  const lookup = {
    byNameFromEntry: wtEntry?.ctx?.get?.('worktrees', false),
    byNameFromRoot: ctx.get('worktrees', false),
    keys: Object.getOwnPropertySymbols(wtEntry?.ctx?.reflect?.store ?? {}).map(String).join(','),
    fiberState: wtEntry?.fiber?.state ?? '(no fiber read)',
  }
  const worktrees = lookup.byNameFromEntry ?? lookup.byNameFromRoot
  if (worktrees === undefined) {
    add('worktree-confine', false, `no worktrees service reachable — entry fiber ${JSON.stringify(lookup.fiberState)}, `
      + `service slots in that scope: ${lookup.keys}`)
    return
  }
  let winCwd
  try { winCwd = scratchRepo('isolate') } catch (error) {
    add('worktree-confine', false, message(error))
    return
  }
  // A missing cwd also gives ENOENT. Launch the same git in both spellings
  // to separate launch failure from a refusal by the sandbox.
  const wtFs = wtEntry?.ctx?.get?.('fs', false)
  let shaped = '(fs service not reachable from the isolated entry)'
  let control = '(no control run)'
  try {
    const target = await within(wtFs.resolve(winCwd, { cwd: winCwd, signal: AbortSignal.timeout(15_000) }), 25_000, 'isolated fs.resolve')
    shaped = String(wtFs.processPath(target))
    const inWindowsSpelling = spawnSync('git', ['--version'], { cwd: winCwd, encoding: 'utf8' })
    const inOurSpelling = spawnSync('git', ['--version'], { cwd: shaped, encoding: 'utf8' })
    control = `git in the Windows spelling rc=${inWindowsSpelling.status}${inWindowsSpelling.error ? ` ${inWindowsSpelling.error.code}` : ''} · git in our spelling rc=${inOurSpelling.status}${inOurSpelling.error ? ` ${inOurSpelling.error.code}` : ''}`
  } catch (error) {
    control = `resolve threw: ${message(error).slice(0, 140)}`
  }
  add('worktree-path-shape', true, `our isolated fs answers ${JSON.stringify(shaped)} for the repo directory · ${control}`
    + ' · this is the string a host package launches git with when it lives inside wsl-world')
  const wtAgent = { ...agent, id: 'agent-w92-git-wt', session: makeSession('session-w92-git-wt', winCwd) }
  // Unexpected success invalidates the premise that a Linux cwd prevents launch.
  try {
    const created = await within(worktrees.create(wtAgent, { name: 'w92-confine-probe' }, AbortSignal.timeout(40_000)), 60_000, 'worktrees.create')
    add('worktree-confine', false, `create() SUCCEEDED inside the isolate: ${JSON.stringify(created).slice(0, 200)}`
      + ' — our no-op confinement passed the command and the launch worked, so the premise of this arm (a Linux-spelled cwd breaks a Windows spawn) no longer holds; re-judge the sandbox row before trusting any reading below')
  } catch (error) {
    const threw = message(error)
    const launchFailure = /ENOENT|spawn|EACCES| EINVAL/i.test(threw)
    add('worktree-confine', launchFailure, launchFailure
      ? `create() failed on the launch, as this shape predicts: ${threw.slice(0, 200)} · our confine() returned the argv unchanged (src/host/wsl-sandbox.ts:37), so the answer to "refuse or pass" is PASS — the command died one step later, on the path our fs handed back, not on confinement`
      : `create() failed for a reason that is not a launch: ${threw.slice(0, 220)} — this arm cannot answer the confinement question`)
  }
}, [['worktree', mountedPath('@deepseek-ai/dsh-experimental-worktree')]])

report()
