// #51. Run the host's own subprocess first. A bad distribution should
// break that control, a broken executor should leave it green. Exercise
// execute→result, UNC planning and actual tty readiness independently.
import { probeShell, DISTRO } from './shell-profile.mjs'
import { bounded as within } from './profile-fixture.mjs'

await probeShell('w51', '.w51-home-', [], async (ctx, rows) => {
  const add = (id, ok, detail) => rows.push({ id, ok, detail })

  const CONTROL_MARKER = 'W51CONTROL9f3a11'
  let control = false
  try {
    const handle = ctx.get('subprocess').spawn({
      argv: ['wsl.exe', '-d', DISTRO, '--', 'sh', '-c', `echo ${CONTROL_MARKER}`],
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      // Required by the host's targetEnvironment before it attempts a spawn.
      cwd: process.env.SystemRoot ?? 'C:\\',
      env: { ...process.env },
      graceMs: 2_000,
    })
    let seen = ''
    handle.stdout?.on('data', (chunk) => { seen += chunk.toString('utf8') })
    try { await within(handle.done, 45_000, 'control-arm subprocess done') }
    finally { handle.terminate() }
    control = seen.includes(CONTROL_MARKER)
    add('0-control-host-subprocess', control, control
      ? `the host's own subprocess service ran wsl.exe and returned the marker (${seen.replace(/\s+/g, ' ').trim().slice(0, 60)})`
      : `the host's own subprocess service did NOT return the marker — got ${JSON.stringify(seen.slice(0, 160))}; nothing below this line is evidence about this plugin`)
  } catch (error) {
    add('0-control-host-subprocess', false,
      `threw: ${String(error?.stack ?? error?.message ?? error).slice(0, 400)} — nothing below this line is evidence about this plugin`)
  }

  const { WslShellExecutor } = await import('../../lib/shell.js')
  const cwd = `\\\\wsl.localhost\\${DISTRO}\\home`
  const config = {
    cwd,
    distro: DISTRO,
    username: '',
    wslPath: 'wsl.exe',
    loginShell: true,
    timeoutMs: 120_000,
    maxTimeoutMs: 600_000,
    maxOutputBytes: 64_000,
    maxSpillBytes: 8 * 1024 * 1024,
    graceMs: 2_000,
  }
  const executor = new WslShellExecutor(ctx, config)

  const MARKER = 'W51PROBE5b2e77'
  async function measure(id, run) {
    try { await run() }
    catch (error) { add(id, false, `threw: ${String(error?.message ?? error).slice(0, 300)}`) }
  }
  await measure('4-execute-result', async () => {
    const request = executor.resolve({ command: `sh -c "echo ${MARKER}"` })
    const process_ = await within(executor.execute(request), 60_000, 'executor.execute')
    const result = await within(process_.result(), 30_000, 'ShellRunResult.result')
    // CollectedOutput carries text separately. Preserve the full object on a miss.
    const stdout = result.stdout
    const text = typeof stdout === 'string' ? stdout : (stdout?.text ?? '')
    const carried = text.includes(MARKER)
    add('4-execute-result', carried,
      carried
        ? `execute→result returned the marker (stdout ${JSON.stringify(text.slice(0, 60))})`
        : `execute→result returned no marker — stdout ${JSON.stringify(stdout)?.slice(0, 160)}, exit ${result.exitCode}`)
  })

  // --cd must carry the Linux path. Node cannot start with a UNC cwd.
  await measure('1-unc-cwd-not-spawn-cwd', () => {
    const plan = executor.plan(executor.resolve({ command: 'pwd', workdir: cwd }))
    const isUnc = String(plan.windowsCwd).startsWith('\\\\')
    add('1-unc-cwd-not-spawn-cwd', !isUnc,
      isUnc
        ? `plan kept the UNC path as windowsCwd: ${plan.windowsCwd} — node.exe crashes on that`
        : `windowsCwd=${plan.windowsCwd} (a plain Windows directory), --cd carries the Linux side`)
    add('1-argv-carries-linux-cwd', String(plan.argv).includes('--cd'),
      `argv=${JSON.stringify(plan.argv).slice(0, 200)}`)
  })

  // The relay's readiness wait must settle even when the tty fails.
  await measure('2-3-tty-start', async () => {
    const tty = executor.resolve({ command: 'echo ready', tty: true })
    const started = executor.start(tty)
    try {
      const settled = await Promise.race([
        started.done.then(() => true),
        new Promise(resolve => setTimeout(() => resolve(false), 45_000)),
      ])
      add('2-3-tty-start', settled, settled
        ? `a tty start settled (status=${started.status})`
        : 'a tty start was still running after 45s — the relay\'s readiness wait did not settle')
    } finally { started.kill() }
  })

  const verdict = control
    ? 'CENSUS-CONTROL-GREEN — the host answers on its own, so any red below belongs to this plugin'
    : 'CENSUS-CONTROL-RED — the host did not answer on its own, so no red below is evidence about this plugin'
  return { verdict }
})
