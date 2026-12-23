/** P5 / F1,I2: cwd resolution for Linux / drive / UNC / symlink / missing directory. */
import { expect, nonce, readBytes, reference, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { mountShell } from '../lib/subject.mjs'
import { tmpdir } from 'node:os'

await runProbe('P5-CWD', async () => {
  const { shell } = await mountShell(ROOT, { maxOutputBytes: 4096 })
  const token = nonce()
  const marker = `/tmp/dsh-drill-p5-${token}`
  const nativeLink = await reference('readlink -f /tmp')
  expect(nativeLink.code === 0, { code: nativeLink.code }, 'native readlink failed')
  const canonicalTmp = nativeLink.text.trim()

  // UNC workdir -> Linux /tmp
  const distro = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'
  const uncWorkdir = `\\\\wsl.localhost\\${distro}\\tmp`
  const planUnc = shell.plan(shell.resolve({ command: 'pwd -P', workdir: uncWorkdir }))
  expect(planUnc.linuxCwd === canonicalTmp, { plan: planUnc.linuxCwd, native: canonicalTmp }, 'UNC cwd landed elsewhere')
  const rUnc = await shell.run(shell.resolve({ command: `pwd -P > '${marker}'`, workdir: uncWorkdir }))
  expect(rUnc.exitCode === 0 && (await readBytes(marker)).toString('utf8').trim() === canonicalTmp,
    { exitCode: rUnc.exitCode }, 'UNC execution did not run in the canonical directory')

  // Drive workdir -> wslpath -u
  const winDir = tmpdir()
  const nativeMnt = await reference(`wslpath -u '${winDir.replace(/\\/g, '\\\\')}'`)
  expect(nativeMnt.code === 0, { code: nativeMnt.code }, 'native wslpath failed')
  const planDrive = shell.plan(shell.resolve({ command: 'pwd -P', workdir: winDir }))
  expect(planDrive.linuxCwd === nativeMnt.text.trim(),
    { plan: planDrive.linuxCwd, native: nativeMnt.text.trim() }, 'drive cwd translated differently from wslpath')

  // Symlink workdir -> canonical target
  const link = `/tmp/dsh-drill-link-${token}`
  await wsl(`ln -s /tmp '${link}'`)
  const linkUnc = `\\\\wsl.localhost\\${distro}\\tmp\\dsh-drill-link-${token}`
  const rLink = await shell.run(shell.resolve({ command: `pwd -P > '${marker}'`, workdir: linkUnc }))
  const rLinkViaSymlink = await reference(`cd '${link}' && pwd -P`)
  const actualLinkCwd = rLink.exitCode === 0 ? (await readBytes(marker)).toString('utf8').trim() : null
  expect(actualLinkCwd === rLinkViaSymlink.text.trim(),
    { actualLinkCwd, nativeLinkCwd: rLinkViaSymlink.text.trim(), exitCode: rLink.exitCode },
    'symlink cwd diverged from native canonical path')

  // Missing Linux directory: must not silently succeed in /
  const missing = `/tmp/dsh-drill-missing-${token}`
  const nativeMissing = await reference(`test -d '${missing}' && echo YES || echo NO`)
  expect(nativeMissing.text.trim() === 'NO', {}, 'missing fixture unexpectedly exists')
  let refused = false
  try {
    const rBad = await shell.run(shell.resolve({ command: `pwd -P > '${marker}-bad'`, workdir: missing }))
    refused = rBad.exitCode !== 0
  } catch {
    refused = true
  }
  expect(refused, { refused }, 'missing cwd was not refused')
  await wsl(`rm -f '${link}' '${marker}' '${marker}-bad'`)
  return { canonicalTmp, driveLinuxCwd: planDrive.linuxCwd, missingCwdRefused: true }
})
