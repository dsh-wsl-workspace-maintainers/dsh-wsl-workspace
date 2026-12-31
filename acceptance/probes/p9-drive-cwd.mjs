/** D5 / P9: a drive-letter cwd still belongs to the WSL execution world. */
import { expect, nonce, readWinFile, reference, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { mountShell } from '../lib/subject.mjs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

await runProbe('P9-DRIVE-CWD', async () => {
  const winDir = tmpdir()
  const refWsl = await reference(`wslpath -u '${winDir.replace(/\\/g, '\\\\')}'`)
  expect(refWsl.code === 0, { code: refWsl.code, err: refWsl.text }, 'independent wslpath failed')
  const expectedLinuxCwd = refWsl.text.trim()
  expect(expectedLinuxCwd.startsWith('/mnt/'), { expectedLinuxCwd }, 'tmpdir is not a /mnt path')

  const { shell } = await mountShell(ROOT)
  let plan
  try {
    plan = shell.plan({ command: 'echo hi', workdir: winDir })
  } catch (error) {
    if (error.message !== 'wsl-shell: workdir "' + winDir + '" is not in the WSL execution world') throw error
    expect(false, { expectedLinuxCwd, refused: true }, 'executor refused a verified drive cwd', 'drive-refused')
  }
  expect(plan.linuxCwd === expectedLinuxCwd, { planLinuxCwd: plan.linuxCwd, expectedLinuxCwd }, 'drive cwd translated to the wrong Linux path')

  const token = nonce()
  const fileName = `dsh-drill-p9-${token}.txt`
  const run = await shell.run(shell.resolve({ command: `printf '%s' '${token}' > '${fileName}'`, workdir: winDir }))
  expect(run.exitCode === 0, { exitCode: run.exitCode, stderr: run.stderr.text }, 'drive-cwd command failed')
  const written = readWinFile(join(winDir, fileName)).toString('utf8')
  expect(written === token, { written, token }, 'nonce did not land on the Windows drive')
  await wsl(`rm -f '${expectedLinuxCwd}/${fileName}'`)
  return { winDir, expectedLinuxCwd, planLinuxCwd: plan.linuxCwd, nonceLanded: true }
})
