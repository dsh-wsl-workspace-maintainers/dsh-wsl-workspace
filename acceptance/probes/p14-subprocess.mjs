/** P14 / F1,I2: opt-in subprocess realm executes inside the distribution, not on Windows. */
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, nonce, readBytes, reference, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { fileUrl } from '../lib/subject.mjs'

await runProbe('P14-SUBPROCESS', async () => {
  const { Context } = await import(fileUrl(join(ROOT, 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js')))
  const { WslSubprocessRuntime, buildWslArgv } = await import(fileUrl(join(ROOT, 'lib', 'wsl-subprocess.js')))
  const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'
  const ctx = new Context()
  const runtime = new WslSubprocessRuntime(ctx, { distro: DISTRO })

  const argv = buildWslArgv('wsl.exe', { distro: DISTRO, linuxCwd: '/tmp' }, ['bash', '-c', 'echo hi'])
  expect(argv.join('|') === `wsl.exe|-d|${DISTRO}|--cd|/tmp|--|bash|-c|echo hi`,
    { argv }, 'subprocess argv does not target the Linux realm', 'realm-argv')

  const token = nonce()
  const marker = `/tmp/dsh-drill-p14-${token}`
  const h1 = runtime.spawn({
    argv: ['bash', '-c', `printf '%s' '${token}' > '${marker}'; printf 'WORLD=OK'`],
    cwd: `\\\\wsl.localhost\\${DISTRO}\\tmp`,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
  })
  const o1 = await h1.done
  expect(o1.exitCode === 0, { o1 }, 'subprocess spawn failed')
  const stdout1 = h1.collected.stdout.readFrom(0).text
  expect(stdout1.includes('WORLD=OK'), { stdout1 }, 'subprocess stdout did not carry the expected marker')
  const bytes = await readBytes(marker)
  expect(bytes.toString('utf8') === token, { bytes: bytes.toString('utf8'), token }, 'nonce did not land inside the distribution')

  const winDir = tmpdir()
  const nativeMnt = await reference(`wslpath -u '${winDir.replace(/\\/g, '\\\\')}'`)
  const h2 = runtime.spawn({
    argv: ['pwd', '-P'], cwd: winDir,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
  })
  await h2.done
  const out2 = h2.collected.stdout.readFrom(0).text.trim()
  expect(out2 === nativeMnt.text.trim(), { out2, native: nativeMnt.text.trim() }, 'drive cwd landed outside the native /mnt path')

  let terminalRefused = false
  try {
    await runtime.spawnTerminal({})
  } catch (error) {
    terminalRefused = /delegated to the host runtime.*no host/.test(error.message)
  }
  expect(terminalRefused, { terminalRefused }, 'subprocess realm must refuse terminal allocation when the host delegate is missing')
  await wsl(`rm -f '${marker}'`)
  return { argvHead: argv.slice(0, 5).join(' '), nonceLanded: true, driveCwd: out2, terminalRefused: true }
})
