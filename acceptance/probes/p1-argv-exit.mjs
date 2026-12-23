/** P1 / F1,F2,I2: argv integrity and exit-code parity against a native WSL reference. */
import { expect, reference } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { mountShell } from '../lib/subject.mjs'

await runProbe('P1-ARGV-EXIT', async () => {
  const { shell } = await mountShell(ROOT, { maxOutputBytes: 4096 })
  const distro = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'
  const workdir = `\\\\wsl.localhost\\${distro}\\tmp`
  const script = "printf '%s\\0' 'a b' '\"q\"' '$HOME' '中文' 'trail ' ''"
  const plan = shell.plan(shell.resolve({ command: script, workdir }))
  const shellFlag = plan.argv.includes('-lc') ? '-lc' : '-c'
  const cIndex = plan.argv.indexOf(shellFlag)
  const payload = plan.argv[cIndex + 1]
  expect(cIndex >= 0 && typeof payload === 'string' && payload.endsWith(script) && plan.argv.length === cIndex + 2,
    { argv: plan.argv }, 'command was split or rewritten instead of carried as one argv element')

  const subjectScript = `cd '/tmp' && ${script}`
  const subj = await shell.run(shell.resolve({ command: script, workdir }))
  const ref = await reference(subjectScript)
  expect(subj.exitCode === ref.code && subj.stdout.text === ref.text,
    { subjCode: subj.exitCode, refCode: ref.code, subjOut: subj.stdout.text, refOut: ref.text },
    'argv output diverged from the native WSL reference')

  const exits = {}
  for (const command of ['exit 9', 'exit 137', 'kill -9 $$']) {
    const s = await shell.run(shell.resolve({ command, workdir }))
    const r = await reference(`cd '/tmp' && ${command}`)
    expect(s.exitCode === r.code,
      { command, subjCode: s.exitCode, refCode: r.code },
      `exit semantics diverged from native for ${command}`)
    exits[command] = { subject: s.exitCode, native: r.code }
  }
  return { argvElements: plan.argv.length, exitParity: exits }
})
