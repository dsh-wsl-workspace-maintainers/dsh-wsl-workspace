/** D4 / P7: cancellation must stop the Linux foreground child, not just the Windows launcher. */
import { expect, nonce, procToken, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { mountShell } from '../lib/subject.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

await runProbe('P7-CLEANUP', async () => {
  const { shell } = await mountShell(ROOT, { timeoutMs: 10_000 })
  const token = nonce()
  const marker = `/tmp/dsh-drill-p7-${token}`
  const controller = new AbortController()
  // Ordinary foreground child (not setsid): the product must propagate the abort
  // to the subprocess layer so the Linux child dies with the launcher.
  const spec = shell.resolve({
    command: `printf '%s' '${token}' > '${marker}'; export DSH_DRILL_TOKEN='${token}'; sleep 30`,
    workdir: '/tmp',
    signal: controller.signal,
    timeoutMs: 10_000,
  })
  const handle = await shell.execute(spec)
  let started = false
  for (let i = 0; i < 30 && !started; i += 1) {
    const r = await wsl(`test -s '${marker}' && echo YES || echo NO`)
    started = r.text.trim() === 'YES'
    if (!started) await sleep(100)
  }
  expect(started, { marker }, 'command never started in WSL')
  await sleep(150)
  controller.abort(new Error('drill-cleanup-cancel'))
  // Do not await result(): when cleanup is broken the handle never settles
  // before the 30 s child exits, which would hide the leak from the scanner.
  await Promise.race([handle.result().catch(() => undefined), sleep(1200)])
  const survivors = await procToken(token)
  if (survivors.count > 0) {
    const pids = survivors.lines.map(line => line.split(':')[0]).filter(Boolean)
    if (pids.length > 0) await wsl(`kill -9 ${pids.join(' ')} 2>/dev/null || true`)
  }
  expect(survivors.count === 0, survivors, `foreground child survived cancellation: ${JSON.stringify(survivors)}`, 'foreground-exit')
  await wsl(`rm -f '${marker}'`)
  return { survivors: 0, token }
})
