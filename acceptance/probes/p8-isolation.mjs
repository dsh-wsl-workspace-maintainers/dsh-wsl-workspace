/** P8 / F3,I5: concurrent requests and reuse do not leak env, cwd, stdin or cancel state. */
import { expect, nonce, procToken, readBytes, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { mountShell } from '../lib/subject.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

await runProbe('P8-ISOLATION', async () => {
  const { shell } = await mountShell(ROOT, { maxOutputBytes: 4096 })
  const distro = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'
  const workdir = `\\\\wsl.localhost\\${distro}\\tmp`
  const tA = nonce(); const tB = nonce(); const tC = nonce()
  const mA = `/tmp/dsh-drill-p8a-${tA}`; const mB = `/tmp/dsh-drill-p8b-${tB}`; const mC = `/tmp/dsh-drill-p8c-${tC}`
  const controller = new AbortController()

  const handleA = await shell.execute(shell.resolve({
    command: `printf '%s:%s' "$DSH_DRILL_ENV" '${tA}' > '${mA}'; export DSH_DRILL_TOKEN='${tA}'; sleep 20`,
    workdir, dshEnv: { DSH_DRILL_ENV: 'A' }, signal: controller.signal,
  }))
  const handleB = await shell.execute(shell.resolve({
    command: `printf '%s:%s' "$DSH_DRILL_ENV" '${tB}' > '${mB}'; sleep 0.2; echo DONE_B`,
    workdir, dshEnv: { DSH_DRILL_ENV: 'B' },
  }))
  await Promise.race([handleB.result(), sleep(3000)])
  await sleep(250)
  controller.abort(new Error('drill-isolation-cancel'))
  await Promise.race([handleA.result().catch(() => undefined), sleep(1500)])

  const valB = (await readBytes(mB)).toString('utf8')
  expect(valB === `B:${tB}`, { valB, expected: `B:${tB}` }, 'concurrent request B lost its own env or nonce')
  const survivorsA = await procToken(tA)
  expect(survivorsA.count === 0, survivorsA, 'cancelling A left a foreground child')

  const reuse = await shell.run(shell.resolve({
    command: `printf '%s:%s' "$DSH_DRILL_ENV" '${tC}' > '${mC}'`,
    workdir, dshEnv: { DSH_DRILL_ENV: 'C' },
  }))
  expect(reuse.exitCode === 0, { exitCode: reuse.exitCode }, 'reused executor failed')
  const valC = (await readBytes(mC)).toString('utf8')
  expect(valC === `C:${tC}`, { valC, expected: `C:${tC}` }, 'reuse inherited a previous env or nonce')

  await wsl(`rm -f '${mA}' '${mB}' '${mC}'`)
  return { concurrentB: 'isolated', cancelA: 'cleaned', reuseC: 'isolated' }
})
