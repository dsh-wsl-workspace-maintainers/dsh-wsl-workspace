/** D2 / P6: caller cancellation must be classified as cancelled, never timedOut. */
import { expect, nonce, procToken, readBytes, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { mountShell } from '../lib/subject.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

await runProbe('P6-TERMINATION', async () => {
  const { shell } = await mountShell(ROOT, { timeoutMs: 5_000 })
  const token = nonce()
  const marker = `/tmp/dsh-drill-p6-${token}`
  const controller = new AbortController()
  const spec = shell.resolve({
    command: `printf '%s' '${token}' > '${marker}'; export DSH_DRILL_TOKEN='${token}'; sleep 30`,
    workdir: '/tmp',
    signal: controller.signal,
    timeoutMs: 5_000,
  })
  const handle = await shell.execute(spec)
  let started = false
  for (let i = 0; i < 30 && !started; i += 1) {
    const r = await wsl(`test -s '${marker}' && echo YES || echo NO`)
    started = r.text.trim() === 'YES'
    if (!started) await sleep(100)
  }
  expect(started, { marker }, 'command never started in WSL')
  await sleep(200)
  controller.abort(new Error('drill-cancel'))
  let result
  try { result = await handle.result() } catch (error) { result = { error: String(error) } }
  const classified = { timedOut: result.timedOut, aborted: result.aborted, error: result.error ?? null }
  expect(
    result.timedOut === false && result.aborted === true,
    classified,
    `cancellation misclassified: ${JSON.stringify(classified)}`, 'cancel-kind',
  )
  await sleep(1200)
  const sideMarker = (await readBytes(marker)).toString('utf8')
  expect(sideMarker === token, { sideMarker, token }, 'side-channel marker does not match')
  const survivors = await procToken(token)
  expect(survivors.count === 0, survivors, `residual process with token ${token}`)
  await wsl(`rm -f '${marker}'`)
  return { classified, sideMarkerMatches: true, survivors: survivors.count }
})
