import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { workspaceStore } from './support/workspace-store.ts'
import { launchTargetOf } from '../src/host/wsl-subprocess.ts'
import { Context } from '@deepseek-ai/cordis'
import type { ToolDispatchExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { WslFileSystem } from '../src/fs.ts'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { previewFiles } from '../src/host/wsl-preview.ts'
import { routeSkillWatches } from '../src/host/wsl-skill-watches.ts'
import {
  checkGrants, checkRefer, landlockEnforcement, landlockReadFailure, legacyListing, worktreeCommand, worktreeContext,
} from '../src/host/wsl-worktree-context.ts'
import { setWorkspaceUsername } from '../src/shared/wsl-credentials.ts'

test('concurrent worktree operations keep the distro, policy, cwd and Git operands together', async t => {
  const previous = process.env.DSH_WSL_LANDLOCK
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_WSL_LANDLOCK
    else process.env.DSH_WSL_LANDLOCK = previous
  })
  const roots = ['\\\\wsl$\\DemoA\\project', '\\\\wsl.localhost\\DemoB\\project']
  const policy = (workspaceRoot: string) => ({ mode: 'workspace-write', workspaceRoot })
  delete process.env.DSH_WSL_LANDLOCK
  if (process.platform === 'win32') {
    const argv = worktreeCommand(roots[0]!, ['git'], {}, policy(roots[0]!))
    assert.match(argv[argv.indexOf('--ro') - 1]!, /\/vendor\/landlock\/linux-(?:arm64|x64)$/)
  } else assert.throws(() => worktreeCommand(roots[0]!, ['git'], {}, policy(roots[0]!)), /LANDLOCK/)
  process.env.DSH_WSL_LANDLOCK = '/opt/landlock-run'
  const commands = await Promise.all(roots.map(async root => worktreeCommand(root,
    ['git', '--work-tree', root, 'worktree', 'add', '--', root + '\\checkout'],
    { GIT_DIR: undefined, GIT_CONFIG_COUNT: '0' }, policy(root))))
  for (const [i, command] of commands.entries()) {
    assert.equal(command[1], i === 0 ? 'DemoA' : 'DemoB')
    assert.equal(command[command.indexOf('--cd') + 1], '/project')
    assert.deepEqual(command.slice(command.indexOf('--exec') + 1), [
      '/usr/bin/env', '-u', 'GIT_DIR', 'GIT_CONFIG_COUNT=0', '/opt/landlock-run',
      '--ro', '/', '--rw', '/dev/null', '--rw', '/project', '--', '/usr/bin/git',
      '--work-tree', '/project', 'worktree', 'add', '--', '/project/checkout',
    ])
  }
  assert.throws(() => worktreeCommand(roots[0]!, ['git', roots[1]!], {}), /different WSL/)
  assert.throws(() => worktreeCommand(roots[0]!, ['git'], {}, policy(roots[1]!)), /different WSL/)
  const grant = (extras: string[]) => worktreeCommand(roots[0]!, ['git'], {}, {
    ...policy(roots[0]!), additionalWritableRoots: extras,
  })
  const extra = '\\\\wsl.localhost\\DemoA\\extra'
  const added = grant([extra, extra, roots[0]!])
  assert.deepEqual(added.slice(added.indexOf('--ro')), ['--ro', '/', '--rw', '/dev/null',
    '--rw', '/project', '--rw', '/extra', '--', '/usr/bin/git'])
  assert.throws(() => grant([extra + '\\..\\escape']), /canonical/)
  assert.throws(() => grant([roots[1]!]), /different WSL/)
  assert.throws(() => grant(['D:\\unrelated']), /WSL writable root/)
  const readonly = worktreeCommand(roots[0]!, ['git'], {}, { ...policy(roots[0]!), mode: 'read-only', additionalWritableRoots: [extra] })
  assert.deepEqual(readonly.slice(readonly.indexOf('--ro')), ['--ro', '/', '--rw', '/dev/null', '--', '/usr/bin/git'])
})

// `--probe` reports full only on ABI 5+, so every older kernel is "partial".
// Partial is accepted only with the cross-directory link canary's proof that
// REFER is handled (Landlock ABI 2+); ABI 1 always denies reparenting.
test('worktree Landlock enforcement is tiered and partial needs the ABI 2 REFER proof', () => {
  const full = 'landlock: fully enforced\n'
  const partial = 'landlock: partially enforced (older ABI)\n'
  const proof = 'landlock: partial enforcement proven (ABI >= 2)\n'
  assert.equal(landlockEnforcement(full), 'full')
  assert.equal(landlockEnforcement(`  ${full.trim()}  `), 'full')
  assert.equal(landlockEnforcement(full, 'any evidence is irrelevant to full'), 'full')
  assert.equal(landlockEnforcement(partial, proof), 'partial')
  assert.equal(landlockEnforcement(partial, `  ${proof.trim()}  `), 'partial')
  // The partial report alone names no ABI and must never be enough.
  for (const missing of [undefined, '']) {
    assert.throws(() => landlockEnforcement(partial, missing), (error: unknown) =>
      error instanceof Error && /check=landlock-refer-canary/.test(error.message)
      && /partial enforcement is unproven/.test(error.message) && /ABI 2\+/.test(error.message))
  }
  for (const evidence of [
    // ABI 1: the confined link is denied, so the canary reports no proof.
    'landlock: partial enforcement unproven (status=0 report=)\n',
    // The unproven line is not a proof, nor is the launcher's partial report.
    'landlock: partial enforcement unproven (status=0 report=LINKED:arrived)\n',
    'landlock: partially enforced (older ABI)\n',
    'landlock: fully enforced\n',
    // The previous truncate proof claimed the wrong bound and is not accepted.
    'landlock: partial enforcement proven (ABI >= 3)\n',
    'landlock: partial enforcement proven (ABI >= 2)\nextra\n',
    // A launcher that failed before exec reports no canary at all.
    'landlock: partial enforcement unproven (status=125 report=)\n',
  ]) {
    assert.throws(() => landlockEnforcement(partial, evidence), /partial enforcement is unproven/, JSON.stringify(evidence))
  }
  // Unknown, truncated or empty launcher output fails closed even if a proof
  // string is supplied alongside it.
  for (const report of ['', '\n', 'landlock: partially enforced', 'landlock: fully enforced (cached)',
    'landlock: disabled', 'landlock-run: landlock is not enforced by this kernel']) {
    assert.throws(() => landlockEnforcement(report, proof), (error: unknown) =>
      error instanceof Error && /Unsupported WSL Landlock probe report/.test(error.message)
      && /check=landlock-probe/.test(error.message), JSON.stringify(report))
  }
})

test('Landlock probe and canary read failures are wrapped with named diagnostics and captured streams', () => {
  const timeout = landlockReadFailure({
    check: 'landlock-refer-canary', stdout: '', stderr: 'partial output', exitCode: null, signal: 'SIGTERM', timedOut: true,
  })
  assert.ok(timeout instanceof Error)
  assert.match(timeout.message, /^WSL Landlock rename canary failed/)
  assert.match(timeout.message, /check=landlock-refer-canary/)
  assert.match(timeout.message, /timeout after 10s/)
  assert.match(timeout.message, /timeout=after 10s/)
  assert.match(timeout.message, /exit=unknown/)
  assert.match(timeout.message, /signal=SIGTERM/)
  assert.match(timeout.message, /stderr="partial output"/)
  assert.doesNotMatch(timeout.message, /Command failed:/)

  const nonzero = landlockReadFailure({
    check: 'landlock-probe', stdout: 'probe stdout', stderr: 'mktemp: failed', exitCode: 125, signal: null, timedOut: false,
  })
  assert.ok(nonzero instanceof Error)
  assert.match(nonzero.message, /^WSL Landlock probe failed/)
  assert.match(nonzero.message, /check=landlock-probe/)
  assert.match(nonzero.message, /exit=125/)
  assert.match(nonzero.message, /stdout="probe stdout"/)
  assert.match(nonzero.message, /stderr="mktemp: failed"/)
  assert.doesNotMatch(nonzero.message, /Command failed:/)

  const spawnFailure = landlockReadFailure({
    check: 'landlock-probe', stdout: '', stderr: '', exitCode: null, signal: null, timedOut: false, spawnError: 'ENOENT',
  })
  assert.ok(spawnFailure instanceof Error)
  assert.match(spawnFailure.message, /check=landlock-probe/)
  assert.match(spawnFailure.message, /spawn error ENOENT/)

  const oversized = landlockReadFailure({
    check: 'landlock-refer-canary', stdout: 'o'.repeat(5000), stderr: 'e'.repeat(5000), exitCode: 1, signal: null, timedOut: false,
  })
  assert.ok(oversized instanceof Error)
  assert.ok(oversized.message.length < 1600, 'captured streams are clipped')
  assert.equal(landlockReadFailure({
    check: 'landlock-probe', stdout: 'landlock: fully enforced\n', stderr: '', exitCode: 0, signal: null, timedOut: false,
  }), undefined)
})

// A cross-directory hard link between two explicitly granted writable
// directories succeeds only when the kernel handles REFER (ABI 2+); ABI 1
// always denies reparenting. The probe names the kernel tier and the canary
// must agree with what the link actually did; neither legal kernel side is
// hard-coded, and a kernel without Landlock skips the real-kernel branch.
function assertCanaryMatchesLink(output: string, linkBuilt: boolean) {
  const report = output.trim()
  if (linkBuilt) {
    assert.equal(report, 'landlock: partial enforcement proven (ABI >= 2)',
      'a cross-directory link that was actually built proves REFER is handled (ABI 2+)')
  } else {
    assert.equal(report, 'landlock: partial enforcement unproven (status=0 report=)',
      'a refused cross-directory link (ABI 1 always denies reparenting) must stay fail-closed')
  }
}

test('the link-reading branch accepts both legal kernel outcomes and rejects a mismatch', () => {
  assert.doesNotThrow(() => assertCanaryMatchesLink('landlock: partial enforcement proven (ABI >= 2)\n', true))
  assert.doesNotThrow(() => assertCanaryMatchesLink('landlock: partial enforcement unproven (status=0 report=)\n', false))
  assert.throws(() => assertCanaryMatchesLink('landlock: partial enforcement proven (ABI >= 2)\n', false))
  assert.throws(() => assertCanaryMatchesLink('landlock: partial enforcement unproven (status=0 report=)\n', true))
})

// The ABI-1-faithful double executes the confined shell but swaps only `ln` for
// a failing binary, so the unproven/refusal branch stays covered without an old
// kernel. The real-kernel branch below reads the kernel's own verdict: `--probe`
// exit/output decides skip vs check, and an independent link attempt decides
// which self-consistent canary line is expected.
test('the REFER canary matches what the real kernel link does, and cleans up its normal paths', {
  skip: process.platform !== 'linux' ? 'the launcher is a Linux executable; the Windows WSL path runs in test:worktree' : false,
}, t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-refer-canary-')))
  const double = (name: string, lines: string[]) => {
    const file = join(dir, name)
    writeFileSync(file, lines.join('\n') + '\n', { mode: 0o755 })
    return file
  }
  const run = (runner: string) => execFileSync('/bin/sh', ['-c', checkRefer, 'check', runner, ''], {
    encoding: 'utf8', env: { ...process.env, TMPDIR: dir }, timeout: 10_000,
  }).trim()
  try {
    // ABI 1: the ruleset is enforced and the confined shell runs, but the
    // kernel refuses to reparent the inode into the other granted directory.
    const abi1 = double('landlock-abi1', [
      '#!/bin/sh',
      'while [ "$1" != "--" ]; do shift; done; shift',
      'test "$1" = /bin/sh && test "$2" = -c || exit 1',
      'snippet=$(printf "%s" "$3" | /usr/bin/sed "s#/usr/bin/ln#/bin/false#g")',
      'shift 3',
      'exec /bin/sh -c "$snippet" "$@"',
    ])
    assert.equal(run(abi1), 'landlock: partial enforcement unproven (status=0 report=)')
    // A launcher that fails before running the command never counts as proof.
    const broken = double('landlock-broken', ['#!/bin/sh', 'exit 125'])
    assert.equal(run(broken), 'landlock: partial enforcement unproven (status=125 report=)')
    // The real kernel: copy the vendored launcher executable into the test dir
    // (the checkout file is not executable) and ask its own probe first.
    const arch = process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'arm64' : undefined
    if (arch !== undefined) {
      const launcher = join(dir, 'landlock-run')
      cpSync(fileURLToPath(new URL(`../vendor/landlock/linux-${arch}`, import.meta.url)), launcher)
      chmodSync(launcher, 0o755)
      const probeAttempt = spawnSync(launcher, ['--probe'], { encoding: 'utf8', timeout: 10_000 })
      if (probeAttempt.error !== undefined) {
        t.skip(`real-kernel branch skipped: the vendored launcher --probe could not run (${probeAttempt.error.message})`)
        return
      }
      if (probeAttempt.status !== 0) {
        t.skip(`real-kernel branch skipped: this kernel does not enforce Landlock (--probe exit=${probeAttempt.status ?? 'unknown'}, signal=${probeAttempt.signal ?? 'none'}, stderr=${JSON.stringify((probeAttempt.stderr ?? '').trim().slice(0, 200))})`)
        return
      }
      const probe = (probeAttempt.stdout ?? '').trim()
      if (probe !== 'landlock: fully enforced' && probe !== 'landlock: partially enforced (older ABI)') {
        t.skip(`real-kernel branch skipped: --probe reported neither full nor partial Landlock enforcement (${JSON.stringify(probe.slice(0, 200))})`)
        return
      }
      // Independent observation of the kernel's own behaviour: with the same
      // two granted directories, ask for a cross-directory hard link and look
      // at whether the inode actually arrived. ABI 1 refuses reparenting; ABI
      // 2+ allows it with REFER granted on both roots. This decides the expected
      // canary line, never a hard-coded kernel version or a fixed side.
      const from = join(dir, 'observe-from')
      const to = join(dir, 'observe-to')
      mkdirSync(from)
      mkdirSync(to)
      writeFileSync(join(from, 'canary'), 'canary')
      const attempt = spawnSync(launcher, ['--ro', '/', '--rw', '/dev/null', '--rw', from, '--rw', to, '--',
        '/bin/sh', '-c', '/usr/bin/ln -- "$1" "$2"', 'sh', join(from, 'canary'), join(to, 'canary')],
      { encoding: 'utf8', timeout: 10_000 })
      const linked = attempt.status === 0 && existsSync(join(to, 'canary'))
        && statSync(join(to, 'canary')).ino === statSync(join(from, 'canary')).ino
      // A kernel that calls itself fully enforced (ABI 5+) can never be ABI 1:
      // a refused link there is an inconsistency, not a legal old-kernel reading.
      if (probe === 'landlock: fully enforced') {
        assert.equal(linked, true, 'a kernel reporting full Landlock enforcement must allow the cross-directory link')
      }
      assertCanaryMatchesLink(run(launcher), linked)
    }
    // Normal and denied canaries remove their private directory via the shell
    // trap (verified above for the double runs and for this run). A timeout
    // that kills wsl.exe may skip the trap and leave a dsh-wsl-landlock-*
    // directory under TMPDIR; that known limitation is documented in
    // reports/candidate.md §5 and the commit message, not asserted here.
    assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('dsh-wsl-landlock-')), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Spawn-layer seam: what the real launcher checks are replaced by a scripted
// reader, while worktreeContext's own policy/probe/canary/refusal flow runs.
// Removing the canary call or its verdict from spawn() makes these cases red.
test('spawn runs the canary on a partial report, refuses without proof, and caches a proven target', async () => {
  const previous = process.env.DSH_WSL_LANDLOCK
  process.env.DSH_WSL_LANDLOCK = '/opt/landlock-run'
  const originalWarn = console.warn
  const originalError = console.error
  const warnings: string[] = []
  const errors: string[] = []
  console.warn = ((...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }) as typeof console.warn
  console.error = ((...args: unknown[]) => { errors.push(args.map(String).join(' ')) }) as typeof console.error
  try {
    type Step = { check: string; args: string[] }
    const setup = (probe: string, canary: string | Error) => {
      const services: Record<string, any> = {}
      const scope = { provide(name: string, value: unknown) { services[name] = value; return scope } } as unknown as Context
      const steps: Step[] = []
      const spawned: { argv: string[] }[] = []
      const ctx = {
        fs: {},
        subprocess: {
          spawn(spec: { argv: string[] }) {
            spawned.push(spec)
            return {
              stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
              done: Promise.resolve({ exitCode: 0 }), collected: {}, terminate() {},
              waitForExit: async () => ({ exitCode: 0 }),
            }
          },
          async resolveExecutable(command: string) { return command },
        },
      } as unknown as Context
      worktreeContext(ctx, scope, async (_target, args, check) => {
        steps.push({ check, args: [...args] })
        if (check === 'landlock-probe') return probe
        if (canary instanceof Error) throw canary
        return canary
      })
      const spawnConfined = async (root = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\project') => {
        const policy = { mode: 'workspace-write', workspaceRoot: root } as never
        const confined = await services.sandbox.confine(['git', 'rev-parse', '--show-toplevel'], policy)
        const handle = services.subprocess.spawn({
          argv: confined.argv, cwd: root, env: {},
          stdio: { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }, signal: undefined,
        })
        await handle.done
      }
      return { steps, spawned, spawnConfined }
    }
    const partial = 'landlock: partially enforced (older ABI)\n'
    const proof = 'landlock: partial enforcement proven (ABI >= 2)\n'

    // Full enforcement never pays for a canary call.
    const full = setup('landlock: fully enforced\n', 'not-called')
    await full.spawnConfined()
    assert.deepEqual(full.steps.map(step => step.check), ['landlock-probe'])
    assert.equal(full.spawned.length, 1)

    // Partial: the canary is invoked with the launcher identity, and only its
    // proof line lets the real command spawn.
    const proven = setup(partial, proof)
    await proven.spawnConfined()
    assert.deepEqual(proven.steps.map(step => step.check), ['landlock-probe', 'landlock-refer-canary'])
    assert.deepEqual(proven.steps[0]!.args.slice(0, 3), ['/bin/sh', '-c', checkGrants])
    assert.deepEqual(proven.steps[1]!.args.slice(0, 3), ['/bin/sh', '-c', checkRefer])
    assert.deepEqual(proven.steps[1]!.args.slice(3), ['check', '/opt/landlock-run', ''])
    assert.equal(proven.spawned.length, 1)
    assert.match(proven.spawned[0]!.argv[0]!, /wsl\.exe$/)
    assert.ok(proven.spawned[0]!.argv.includes('/opt/landlock-run'))
    assert.equal(warnings.filter(line => line.includes('partial Landlock enforcement')).length, 1)
    // Same (distro, account, launcher): the proof is cached in this private
    // context, so the second spawn runs only the probe.
    const before = proven.steps.length
    await proven.spawnConfined()
    assert.deepEqual(proven.steps.slice(before).map(step => step.check), ['landlock-probe'])
    assert.equal(proven.spawned.length, 2)
    assert.equal(warnings.filter(line => line.includes('partial Landlock enforcement')).length, 1)
    // A second private context keeps its own state and proves again.
    const secondContext = setup(partial, proof)
    await secondContext.spawnConfined()
    assert.deepEqual(secondContext.steps.map(step => step.check), ['landlock-probe', 'landlock-refer-canary'])
    assert.equal(warnings.filter(line => line.includes('partial Landlock enforcement')).length, 2)

    // Unproven canary output: the command is refused, the host spawn never
    // runs, the error names the failed check, and the plugin leaves a log line.
    const unproven = setup(partial, 'landlock: partial enforcement unproven (status=0 report=)\n')
    await assert.rejects(unproven.spawnConfined(), (error: unknown) =>
      error instanceof Error && /check=landlock-refer-canary/.test(error.message)
      && /partial enforcement is unproven/.test(error.message))
    assert.equal(unproven.spawned.length, 0)
    assert.deepEqual(unproven.steps.map(step => step.check), ['landlock-probe', 'landlock-refer-canary'])
    assert.ok(errors.some(line => line.includes('dsh-wsl-workspace: restricted worktree Landlock check failed:')
      && line.includes('check=landlock-refer-canary')))

    // Canary read failures (timeout, non-zero exit, malformed output) are all
    // refusals with the named check; none reaches host.spawn.
    const cases: { label: string; canary: string | Error; pattern: RegExp }[] = [
      {
        label: 'timeout',
        canary: landlockReadFailure({ check: 'landlock-refer-canary', stdout: '', stderr: '', exitCode: null, signal: 'SIGTERM', timedOut: true })!,
        pattern: /WSL Landlock rename canary failed.*check=landlock-refer-canary.*timeout=after 10s/,
      },
      {
        label: 'exit',
        canary: landlockReadFailure({ check: 'landlock-refer-canary', stdout: '', stderr: 'mktemp: failed', exitCode: 125, signal: null, timedOut: false })!,
        pattern: /WSL Landlock rename canary failed.*check=landlock-refer-canary.*exit=125.*stderr="mktemp: failed"/,
      },
      {
        label: 'malformed',
        canary: 'landlock: unexpectedly green\n',
        pattern: /partial enforcement is unproven.*check=landlock-refer-canary/,
      },
    ]
    for (const item of cases) {
      const failing = setup(partial, item.canary)
      await assert.rejects(failing.spawnConfined(), (error: unknown) =>
        error instanceof Error && item.pattern.test(error.message), item.label)
      assert.equal(failing.spawned.length, 0, `${item.label}: no command may spawn`)
      assert.deepEqual(failing.steps.map(step => step.check), ['landlock-probe', 'landlock-refer-canary'], item.label)
      assert.ok(errors.some(line => line.includes('dsh-wsl-workspace: restricted worktree Landlock check failed:')
        && line.includes('check=landlock-refer-canary')), `${item.label}: logged`)
    }
  } finally {
    console.warn = originalWarn
    console.error = originalError
    if (previous === undefined) delete process.env.DSH_WSL_LANDLOCK
    else process.env.DSH_WSL_LANDLOCK = previous
  }
})

test('worktree children inherit the registered Linux user and reject conflicting user paths', () => {
  const previousHome = process.env.DSH_HOME
  const previousUser = process.env.DSH_WSL_USER
  const home = mkdtempSync(join(tmpdir(), 'dsh-worktree-user-'))
  const workspace = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\My Project\\repo'
  const child = workspace + '\\.agents\\worktrees\\topic'
  const legacyChild = '\\\\wsl$\\Ubuntu\\home\\alice\\My Project\\repo\\.agents\\worktrees\\legacy'
  const otherUser = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\other'
  try {
    process.env.DSH_HOME = home
    delete process.env.DSH_WSL_USER
    setWorkspaceUsername(workspace, 'alice')
    setWorkspaceUsername(otherUser, 'bob')
    const command = worktreeCommand(child, ['git', '--work-tree', child, 'status'], {})
    assert.deepEqual(command.slice(0, command.indexOf('--exec')), [
      '-d', 'Ubuntu', '-u', 'alice', '--cd', '/home/alice/My Project/repo/.agents/worktrees/topic',
    ])
    assert.deepEqual(command.slice(command.indexOf('--exec') + 1), [
      '/usr/bin/env', '/usr/bin/git', '--work-tree', '/home/alice/My Project/repo/.agents/worktrees/topic', 'status',
    ])
    const legacy = worktreeCommand(child, ['git', '--work-tree', legacyChild, 'status'], {})
    assert.equal(legacy[legacy.indexOf('--cd') + 1], '/home/alice/My Project/repo/.agents/worktrees/topic')
    assert.equal(legacy.at(-2), '/home/alice/My Project/repo/.agents/worktrees/legacy')
    assert.throws(() => worktreeCommand(child, ['git', otherUser], {}), /different WSL distributions or users/)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (previousUser === undefined) delete process.env.DSH_WSL_USER
    else process.env.DSH_WSL_USER = previousUser
    rmSync(home, { recursive: true, force: true })
  }
})

test('Git 2.34 line-oriented worktree listings become the NUL records Forge expects', async () => {
  const listing = legacyListing()
  const chunks: Buffer[] = []
  listing.on('data', chunk => chunks.push(Buffer.from(chunk)))
  listing.write(Buffer.from('worktree /tmp/checkout\nHEAD 0123456789abcdef0123456789abcdef01234567\n', 'latin1'))
  listing.end(Buffer.from('branch refs/heads/feature\nlocked by test\n\n', 'latin1'))
  await new Promise<void>((resolve, reject) => {
    listing.once('end', resolve)
    listing.once('error', reject)
  })
  assert.equal(Buffer.concat(chunks).toString('latin1'),
    'worktree /tmp/checkout\0HEAD 0123456789abcdef0123456789abcdef01234567\0branch refs/heads/feature\0locked by test\0\0')
})

test('Git 2.34 listing rejects records whose path, HEAD or annotations are ambiguous', async () => {
  const listing = legacyListing()
  const error = new Promise<Error>(resolve => listing.once('error', resolve))
  listing.end(Buffer.from('worktree /tmp/checkout\nHEAD nope\ndetached\n\n', 'latin1'))
  assert.match((await error).message, /Ambiguous legacy worktree listing/)
})

test('#130 an edited preview keeps its 5s cadence across idle thresholds', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let version = 1
  const changed: number[] = []
  const close = await WslFileSystem.prototype.watch.call({
    watchPollMs: 5000, observePreview: async () => String(version),
  } as unknown as WslFileSystem, { targetKey: sessionCwd('ActivePreview') } as never,
  () => changed.push(Date.now()), new AbortController().signal)
  t.after(close)
  for (let second = 1; second <= 130; second++) {
    t.mock.timers.tick(1000)
    if (second === 61 || second === 121) version++
    await new Promise<void>(done => setImmediate(done))
  }
  assert.deepEqual(changed, [65000, 125000])
})

test('#130 suspended first watch and resubscription avoid all stat calls, then refresh once', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let running = false
  let reads = 0
  let changes = 0
  let version = 1
  const signal = new AbortController().signal
  const watch = () => WslFileSystem.prototype.watch.call({
    watchPollMs: 5000,
    stat: async () => { reads++; throw new Error('must not touch the share') },
    observePreview: async (distro: string) => {
      assert.equal(distro, 'PreviewLab')
      return running ? String(version) : undefined
    },
  } as unknown as WslFileSystem, { targetKey: sessionCwd('PreviewLab') } as never, () => { changes++ }, signal)
  const tick = async () => {
    t.mock.timers.tick(5000)
    await new Promise<void>(done => setImmediate(done))
  }
  await (await watch())()
  const close = await watch()
  for (let i = 0; i < 18; i++) await tick()
  assert.deepEqual([reads, changes], [0, 0])
  running = true
  await tick()
  await tick()
  await tick()
  assert.equal(changes, 1)
  running = false
  const previous = reads
  version++
  await tick()
  assert.equal(reads, previous)
  running = true
  await tick()
  await tick()
  await tick()
  assert.equal(changes, 2)
  await close()
  version++
  await tick()
  assert.equal(changes, 2)
  assert.equal(reads, 0)
})

const sessionCwd = (distro: string) => `\\\\wsl.localhost\\${distro}\\home\\user\\project`

function referenceWorldRegistry(ctx: Context): Context {
  ctx.provide('agentPresets', { serviceFor: (agent: { ctx?: Context }, name: string) =>
    (agent.ctx ?? ctx).get(name as never) } as never)
  return ctx
}

test('cwd-blind file tools inherit the calling session distribution', async () => {
  const ctx = referenceWorldRegistry(new Context())
  await ctx.plugin(WslFileSystem, { distro: 'DefaultDistro' })
  const fs = ctx.fs as WslFileSystem
  // The middleware under test reads one field off the dispatch (`agent?.session.header.cwd`),
  // while `waterfall` types its payload as the registry's complete execution — a full
  // `SessionHeader` here would be noise about the event shape, not about this behaviour.
  const translate = (cwd: string) => ctx.waterfall(
    'tools/execute',
    { agent: { session: { header: { cwd } } } } as unknown as ToolDispatchExecution,
    async () => (fs as unknown as { translate(path: string): { input: string } })
      .translate('/tmp/file').input as unknown as ToolExecutionResult,
  )

  assert.deepEqual(await Promise.all([
    translate(sessionCwd('Ubuntu')),
    translate(sessionCwd('Debian')),
  ]), [
    '\\\\wsl.localhost\\Ubuntu\\tmp\\file',
    '\\\\wsl.localhost\\Debian\\tmp\\file',
  ])
})

test('filesystem containment and reference bindings agree on distro case without folding Linux names', async () => {
  const { observeReferenceDistro, referenceBinding } = await import('../src/shared/reference-world.ts')
  const fs = new WslFileSystem(new Context(), { cwd: sessionCwd('Debian'), diffBasisMaxBytes: 1024 })
  const target = (targetKey: string) => ({ targetKey } as never)
  const root = target('//wsl$/Debian/Repo')
  assert.equal(fs.contains(root, target('//wsl.localhost/debian/Repo/docs')), true)
  assert.equal(fs.contains(root, target('//wsl.localhost/debian/repo/docs')), false)
  assert.equal(fs.contains(root, target('//wsl.localhost/Alpine/Repo/docs')), false)
  assert.equal(fs.contains(target('D:/Repo'), target('d:/repo/docs')), true)
  assert.equal(fs.contains(target('D:/Repo'), target('//wsl$/Debian/mnt/d/Repo/docs')), false)
  const id = 'case-alias'
  for (const distro of ['Debian', 'debian']) observeReferenceDistro(distro, id)
  assert.deepEqual(referenceBinding(id), { status: 'bound', distro: 'Debian' })
  for (const distro of ['Alpine', 'Debian']) observeReferenceDistro(distro, id)
  assert.deepEqual(referenceBinding(id), { status: 'ambiguous' })
})

test('agentless file calls retain the configured distribution fallback', async () => {
  const ctx = referenceWorldRegistry(new Context())
  await ctx.plugin(WslFileSystem, { distro: 'ConfiguredDistro' })
  const fs = ctx.fs as WslFileSystem
  const translated = (fs as unknown as { translate(path: string): { input: string } }).translate('/tmp/file')
  assert.equal(translated.input, '\\\\wsl.localhost\\ConfiguredDistro\\tmp\\file')
})


test('reference binding records actual per-source filesystem selection, never another session', async () => {
  const { referenceBinding } = await import('../src/shared/reference-world.ts')
  const contexts: Context[] = []
  {
    for (const [id, distro] of [['ref-ubuntu', 'Ubuntu-20.04'], ['ref-debian', 'Debian']] as const) {
      const ctx = referenceWorldRegistry(new Context()); contexts.push(ctx)
      await ctx.plugin(WslFileSystem, { distro })
      await ctx.waterfall('tools/execute', { agent: { session: { id, header: { cwd: 'D:/projects/demo' } } } } as unknown as ToolDispatchExecution,
        async () => (ctx.fs as unknown as { translate(path: string): unknown }).translate('/root/same.md') as ToolExecutionResult)
      assert.deepEqual(referenceBinding(id!), { status: 'bound', distro })
    }
    assert.deepEqual(referenceBinding('ref-unknown'), { status: 'unknown' })
    // A contradictory observation cannot remap older links to the latest world.
    await contexts[1]!.waterfall('tools/execute', { agent: { session: { id: 'ref-ubuntu', header: { cwd: 'D:/projects/demo' } } } } as unknown as ToolDispatchExecution,
      async () => (contexts[1]!.fs as unknown as { translate(path: string): unknown }).translate('/root/same.md') as ToolExecutionResult)
    assert.deepEqual(referenceBinding('ref-ubuntu'), { status: 'ambiguous' })
  }
})

test('default-distro selection is observed at execution time, not recomputed by reference lookup', async () => {
  const cp = (await import('node:child_process')).default
  const { syncBuiltinESMExports } = await import('node:module')
  const { referenceBinding } = await import('../src/shared/reference-world.ts')
  const original = cp.execFileSync
  const guid = '{ce0fc2a6-29d7-467c-996a-eab37c96b876}'
  let calls = 0
  cp.execFileSync = ((file: string, args: string[]) => {
    assert.equal(file, 'reg.exe'); calls++
    return Buffer.from(args.includes('DefaultDistribution')
      ? `DefaultDistribution REG_SZ ${guid}` : 'DistributionName REG_SZ DefaultAtExecution')
  }) as typeof cp.execFileSync
  syncBuiltinESMExports()
  const ctx = referenceWorldRegistry(new Context())
  try {
    await ctx.plugin(WslFileSystem, {})
    await ctx.serial('agent/created', { agent: { session: { id: 'ref-default', header: { cwd: 'D:/projects/demo' } } }, source: 'create' } as never)
    assert.deepEqual(referenceBinding('ref-default'), { status: 'bound', distro: 'DefaultAtExecution' }, 'ready before the first tool call')
    await ctx.waterfall('tools/execute', { agent: { session: { id: 'ref-default', header: { cwd: 'D:/projects/demo' } } } } as unknown as ToolDispatchExecution,
      async () => (ctx.fs as unknown as { translate(path: string): unknown }).translate('/home/same.md') as ToolExecutionResult)
    assert.equal(calls, 2)
    cp.execFileSync = (() => { throw new Error('a click must not reselect the default') }) as typeof cp.execFileSync
    syncBuiltinESMExports()
    assert.deepEqual(referenceBinding('ref-default'), { status: 'bound', distro: 'DefaultAtExecution' })
    assert.deepEqual(referenceBinding('ref-missing'), { status: 'unknown' })
  } finally { cp.execFileSync = original; syncBuiltinESMExports() }
})


test('a registered drive selects the same file and subprocess target without a default', async t => {
  workspaceStore(t, { 'r:\\project': { distro: 'Registered' } })
  const cwd = 'R:/Project'
  const ctx = referenceWorldRegistry(new Context())
  await ctx.plugin(WslFileSystem, {})
  await ctx.serial('agent/created', { agent: { session: { id: 'drive-session', header: { cwd } } }, source: 'create' } as never)
  const { referenceBinding } = await import('../src/shared/reference-world.ts')
  assert.deepEqual(referenceBinding('drive-session'), { status: 'bound', distro: 'Registered' })
  assert.deepEqual(launchTargetOf(cwd, undefined), { distro: 'Registered', linuxCwd: '/mnt/r/Project' })
  assert.equal(launchTargetOf(cwd, 'Configured').distro, 'Configured')
})

test('a newly composed WSL agent publishes its provider coordinate before any tool call', async () => {
  const { createScope, scopeTarget } = await import('@deepseek-ai/dsh-scope')
  const { referenceBinding } = await import('../src/shared/reference-world.ts')
  const root = referenceWorldRegistry(new Context())
  const keyA = {}, keyB = {}
  const a = createScope(root, keyA), b = createScope(root, keyB)
  try {
    const realmA = a.ctx.isolate('fs'), realmB = b.ctx.isolate('fs')
    await realmA.plugin(WslFileSystem, { distro: 'Ubuntu-20.04' })
    await realmB.plugin(WslFileSystem, { distro: 'Debian' })
    const agent = { ctx: realmA, session: { id: 'fresh-before-tools', header: { cwd: 'D:/projects/demo' } } }
    await root.serial(scopeTarget(agent, keyA) as never, 'agent/created', { agent, source: 'create' } as never)
    assert.deepEqual(referenceBinding('fresh-before-tools'), { status: 'bound', distro: 'Ubuntu-20.04' })
    const other = { ctx: realmB, session: { id: 'fresh-other', header: { cwd: 'D:/projects/demo' } } }
    await root.serial(scopeTarget(other, keyB) as never, 'agent/created', { agent: other, source: 'create' } as never)
    assert.deepEqual(referenceBinding('fresh-other'), { status: 'bound', distro: 'Debian' })
  } finally { await a.dispose(); await b.dispose() }
})


test('a first binding request resumes on world creation and cancels without polling', async () => {
  const { waitForReferenceBinding, referenceBinding } = await import('../src/shared/reference-world.ts')
  const abort = new AbortController()
  let settled = false
  const pending = waitForReferenceBinding('first-click-await-world', abort.signal).then(value => { settled = true; return value })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  const ctx = referenceWorldRegistry(new Context())
  await ctx.plugin(WslFileSystem, { distro: 'Ubuntu-20.04' })
  await ctx.serial('agent/created', { agent: { session: { id: 'first-click-await-world', header: { cwd: 'D:/projects/demo' } } }, source: 'create' } as never)
  assert.deepEqual(await pending, { status: 'bound', distro: 'Ubuntu-20.04' })
  const cancelled = new AbortController()
  const missing = waitForReferenceBinding('cancelled-first-click', cancelled.signal)
  cancelled.abort()
  assert.deepEqual(await missing, { status: 'unknown' })
  assert.deepEqual(referenceBinding('never-existed'), { status: 'unknown' })
})


test('standing WSL worlds do not initialize another composition or a native Windows agent', async () => {
  const { referenceBinding } = await import('../src/shared/reference-world.ts')
  const root = referenceWorldRegistry(new Context())
  const a = root.isolate('fs'), b = root.isolate('fs')
  const fa = a.plugin(WslFileSystem, { distro: 'Ubuntu-20.04' })
  const fb = b.plugin(WslFileSystem, { distro: 'Debian' })
  try {
    await fa; await fb
    // Deliberately broadcast: on affected hosts all standing compositions hear
    // this event. Only serviceFor's exact selected provider may initialize it.
    await root.serial('agent/created', { agent: { ctx: a, session: { id: 'standing-selected', header: { cwd: 'D:/projects/demo' } } }, source: 'create' } as never)
    assert.deepEqual(referenceBinding('standing-selected'), { status: 'bound', distro: 'Ubuntu-20.04' })
    await root.serial('agent/created', { agent: { ctx: root, session: { id: 'standing-native', header: { cwd: 'D:/projects/demo' } } }, source: 'create' } as never)
    assert.deepEqual(referenceBinding('standing-native'), { status: 'unknown' })
  } finally { await fa.dispose(); await fb.dispose() }
})


test('manually selecting WSL on a fresh Windows agent initializes before its first tool call', async () => {
  const { referenceBinding } = await import('../src/shared/reference-world.ts')
  const root = referenceWorldRegistry(new Context())
  const world = root.isolate('fs')
  const agent = { ctx: root, session: { id: 'fresh-manual-selection', header: { cwd: 'D:/projects/demo' } } }
  root.provide('agents', { get: (id: string) => id === agent.session.id ? agent : undefined } as never)
  const fiber = world.plugin(WslFileSystem, { distro: 'Ubuntu-20.04' })
  try {
    await fiber
    await root.serial('agent/created', { agent, source: 'create' } as never)
    assert.deepEqual(referenceBinding(agent.session.id), { status: 'unknown' }, 'initial native Windows composition')
    agent.ctx = world
    root.emit('agent-preset/selected', agent.session.id as never, 'wsl-standard')
    assert.deepEqual(referenceBinding(agent.session.id), { status: 'bound', distro: 'Ubuntu-20.04' }, 'post-mount selection needs no tool prewarm')
  } finally { await fiber.dispose() }
})

test('[invariant] the file change feed observes by default and only refuses when explicitly disabled', async () => {
  // Default capability contract: a provider for a share that cannot watch still owes a live
  // change feed unless the caller opted out with `watchPollMs: 0`. Refusing by default is the bug class.
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'wsl-watch-inv-'))
  const file = join(dir, 'doc.md')
  const target = { targetKey: file, displayPath: file } as never
  writeFileSync(file, 'one')

  try {
    const defaultCtx = referenceWorldRegistry(new Context())
    const defaultFiber = defaultCtx.plugin(WslFileSystem, { distro: 'DefaultFeedDistro' })
    await defaultFiber
    try {
      const close = await (defaultCtx.fs as unknown as WslFileSystem).watch(target, () => {}, new AbortController().signal)
      assert.equal(typeof close, 'function', 'default watch must resolve to a close function, not refuse observation')
      await close()
      await close()
    } finally { await defaultFiber.dispose() }

    const offCtx = referenceWorldRegistry(new Context())
    const offFiber = offCtx.plugin(WslFileSystem, { distro: 'DefaultFeedDistro', watchPollMs: 0 })
    await offFiber
    try {
      await assert.rejects((offCtx.fs as unknown as WslFileSystem).watch(target, () => {}, new AbortController().signal),
        'watchPollMs: 0 is the explicit opt-out and must refuse')
    } finally { await offFiber.dispose() }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('[invariant] file translation refuses unspellable Linux names while Windows drive paths keep their separators', () => {
  const base = sessionCwd('Ubuntu')
  const fs = new WslFileSystem(new Context(), { cwd: base, distro: 'Ubuntu', diffBasisMaxBytes: 1024 * 1024 })
  const translate = (path: string, cwd?: string) =>
    (fs as unknown as { translate(path: string, cwd?: string): { input: string } }).translate(path, cwd)

  for (const bad of [
    '/home/user/back\\slash.txt',
    '/mnt/d/back\\slash.txt',
    'sub\\relative.txt',
    '\\\\wsl.localhost\\Ubuntu\\home\\user\\a?b.txt',
    '/home/user/a*b.txt',
    '/home/user/a"b.txt',
    '/home/user/dir /file.txt',
    '/home/user/file.txt ',
  ]) {
    assert.throws(() => translate(bad), /bash|different file/, `expected a named refusal for ${JSON.stringify(bad)}`)
  }

  // Windows drive paths are Win32 inputs, not Linux names: backslashes in them remain separators.
  assert.equal(translate('D:\\work\\sub\\file.txt').input, 'D:\\work\\sub\\file.txt')
  // A spellable `/mnt` path still dual-accesses the Windows drive, and interior spaces stay legal.
  assert.equal(translate('/mnt/d/work/my file.txt').input.toLowerCase(), 'd:\\work\\my file.txt')
})

test('WslFileSystem.processPathFromHostPath maps host attachment paths into the WSL world, never by identity', () => {
  const fs = new WslFileSystem(new Context(), { cwd: sessionCwd('Ubuntu'), distro: 'Ubuntu', diffBasisMaxBytes: 1024 * 1024 })
  assert.equal(fs.processPathFromHostPath('C:\\Temp\\dsh-attachments\\a1\\copy.png'), '/mnt/c/Temp/dsh-attachments/a1/copy.png')
  assert.equal(fs.processPathFromHostPath('D:/work/图片.png'), '/mnt/d/work/图片.png')
  assert.equal(fs.processPathFromHostPath('\\\\wsl.localhost\\Ubuntu\\home\\ruler\\x.png'), '/home/ruler/x.png')
  assert.equal(fs.processPathFromHostPath('\\\\wsl$\\Ubuntu\\home\\ruler\\x.png'), '/home/ruler/x.png')
  assert.equal(fs.processPathFromHostPath('\\\\server\\share\\x.png'), undefined)
  assert.equal(fs.processPathFromHostPath('relative/x.png'), undefined)
})

test('[invariant] host attachment mapping round-trips back to the same file through the world resolver', () => {
  const fs = new WslFileSystem(new Context(), { cwd: sessionCwd('Ubuntu'), distro: 'Ubuntu', diffBasisMaxBytes: 1024 * 1024 })
  const translate = (path: string) =>
    (fs as unknown as { translate(path: string): { input: string } }).translate(path)
  for (const hostPath of ['C:\\Temp\\attachments\\a.png', 'D:/photos/2026/cat.png']) {
    const linux = fs.processPathFromHostPath(hostPath)
    assert.ok(linux !== undefined && linux.startsWith('/mnt/'))
    // Feeding the world path back through the file provider must reach the same Windows file
    // (compare in one separator spelling; drive letter case is normalised by Windows).
    const normalize = (value: string) => value.replace(/\//g, '\\').toLowerCase()
    assert.equal(normalize(translate(linux).input), normalize(hostPath))
  }
})

test('#130 Desktop previews route only UNC watches and retain native filesystem method receivers', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const calls: string[] = []
  const native = {
    watch(target: { targetKey: string }) {
      assert.equal(this, native)
      calls.push('native:' + target.targetKey)
      return Promise.resolve(async () => {})
    },
    processPath(target: { targetKey: string }) {
      assert.equal(this, native)
      return target.targetKey
    },
  }
  let version: string | undefined
  const files = previewFiles(native as unknown as Context['fs'], async (distro, path) => {
    calls.push(distro + ':' + path)
    return version
  })
  const win = { targetKey: 'D:\\project\\native.txt' } as never
  const unc = { targetKey: '\\\\wsl$\\Desk\\tmp\\test.txt' } as never
  const scope = new AbortController()
  await (await files.watch(win, assert.fail, scope.signal))()
  assert.equal(files.processPath(unc), '\\\\wsl$\\Desk\\tmp\\test.txt')
  let changes = 0
  const close = await files.watch(unc, () => { changes++ }, scope.signal)
  const tick = async () => {
    t.mock.timers.tick(5000)
    await new Promise<void>(done => setImmediate(done))
  }
  await tick()
  assert.equal(changes, 0)
  version = 'active'
  await tick()
  await tick()
  assert.equal(changes, 1)
  scope.abort()
  await tick()
  await close()
  assert.deepEqual(calls, ['native:D:\\project\\native.txt', ...Array(4).fill('Desk:/tmp/test.txt')])
})

test('#130 only WSL project watchers are excluded, even for early preset lookup and router reload', async () => {
  const ctx = new Context()
  const watched: string[][] = []
  const roots = ['D:\\project', '\\\\wsl$\\Desk\\tmp\\test', '\\\\wsl.localhost\\Desk\\repo']
  const shared = { path: 'user' }
  const registry = {
    registerProvider(create: (control: object) => unknown) {
      create({})
      return () => {}
    },
  }
  ctx.provide('skills', registry)
  const preset = {
    name: 'skill-filesystem',
    inject: ['skills'],
    apply(scope: Context) {
      const provider = { watchManager: {
        async observeRoots(entries: { path: string }[]) { watched.push(entries.map(entry => entry.path)) },
      } }
      const skills = scope.get('skills') as unknown as typeof registry
      skills.registerProvider(() => provider)
      return provider.watchManager.observeRoots([shared, ...roots.map(path => ({ projectRoot: path, path }))])
    },
  }
  const initial = await ctx.plugin(preset)
  const all = ['user', ...roots]
  const local = all.slice(0, 2)
  assert.deepEqual(watched, [all])
  const first = await ctx.plugin(routeSkillWatches)
  await initial.await()
  const late = await ctx.plugin(preset)
  assert.deepEqual(watched, [all, local, local])
  await late.dispose()
  await first.dispose()
  await initial.await()
  assert.deepEqual(watched.at(-1), all)
  const second = await ctx.plugin(routeSkillWatches)
  await initial.await()
  assert.deepEqual(watched.at(-1), local)
  assert.equal(ctx.get('skills'), registry)
  await initial.dispose()
  await second.dispose()
})

test('relative files follow the selected worktree in concurrent tool dispatches', async () => {
  const ctx = referenceWorldRegistry(new Context())
  const base = sessionCwd('Ubuntu')
  ctx.provide('workingDirectory', { get: (session: { current: string }) => session.current } as never)
  await ctx.plugin(WslFileSystem, {})
  const fs = ctx.fs as unknown as { translate(path: string): { cwd: string } }
  const roots = [base, base + '\\.agents\\worktrees\\first', base + '\\.agents\\worktrees\\second']
  const result = await Promise.all(roots.map(current => ctx.waterfall('tools/execute',
    { agent: { session: { current, header: { cwd: base } } } } as unknown as ToolDispatchExecution,
    async () => {
      await Promise.resolve()
      return fs.translate('notes.txt').cwd as unknown as ToolExecutionResult
    })))
  assert.deepEqual(result, roots)
})
