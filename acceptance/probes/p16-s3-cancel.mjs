/** L4 S3: GUI cancel stops the Linux child and leaves the session reusable. */
import { expect, emit, nonce, procToken, readBytes, wsl } from '../lib/oracle.mjs'
import { clickCancel, connectCdp, createAndSelectWorkspace, dismissDialogs, sendPrompt, sleep } from '../lib/l4-gui.mjs'

const HOST_URL = process.env.DSH_DRILL_HOST_URL
const CDP = process.env.DSH_DRILL_CDP ?? 'http://127.0.0.1:9241'
const STUB = process.env.DSH_DRILL_STUB_URL ?? 'http://127.0.0.1:4455'
const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

function toolMessage(command, timeoutMs, id) {
  return { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command, description: 'L4 cancel probe', timeoutMs }) } }] }
}

async function main() {
  if (!HOST_URL) { emit('S3-CANCEL', { ok: false, skipped: true, reason: 'set DSH_DRILL_HOST_URL' }); return }
  const t1 = nonce(); const t2 = nonce()
  const marker = `/tmp/dsh-drill-s3-${t1}`
  const marker2 = `/tmp/dsh-drill-s3-recover-${t2}`
  const wsName = `dsh-l4-s3-${t1}`
  const wsLinux = `/tmp/${wsName}`
  await wsl(`mkdir -p '${wsLinux}'`)
  const q = await fetch(`${STUB}/__queue`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [
      toolMessage(`export DSH_DRILL_TOKEN='${t1}'; printf '%s' '${t1}' > '${marker}'; sleep 30`, 30_000, 'call_s3_1'),
      toolMessage(`printf '%s' '${t2}' > '${marker2}'`, 10_000, 'call_s3_2'),
      { role: 'assistant', content: 'S3_RECOVERED' },
    ] }),
  }).then(r => r.json())
  expect(q.queued === 3, q, 'stub queue failed')

  const gui = await connectCdp(CDP, HOST_URL)
  try {
    await dismissDialogs(gui)
    const ws = await createAndSelectWorkspace(gui, `\\\\wsl.localhost\\${DISTRO}\\tmp\\${wsName}`, wsName)
    expect(ws.selected, ws, 'workspace not selected')
    const sent = await sendPrompt(gui, 'run the S3 cancel check')
    expect(sent.ok, sent, 'composer send failed')

    let started = false
    for (let i = 0; i < 40 && !started; i += 1) {
      try { started = (await readBytes(marker)).toString('utf8') === t1 } catch { /* not yet */ }
      if (!started) await sleep(250)
    }
    expect(started, { started }, 'command never started before cancel')

    const cancel = await clickCancel(gui)
    expect(cancel.ok, cancel, 'cancel control not found')
    await sleep(1500)
    const survivors = await procToken(t1)
    const uiSnippet = (await gui.evaluate(`document.body?.innerText || ''`)).slice(-500)
    expect(survivors.count === 0, { ...survivors, cancelLabel: cancel.label, uiSnippet }, 'Linux child survived GUI cancel')

    // Session recovery: a second prompt must still execute in the same workspace.
    const sent2 = await sendPrompt(gui, 'run the S3 recovery check')
    expect(sent2.ok, sent2, 'reuse composer send failed')
    let recovered = false
    for (let i = 0; i < 80 && !recovered; i += 1) {
      try { recovered = (await readBytes(marker2)).toString('utf8') === t2 } catch { /* not yet */ }
      if (!recovered) await sleep(250)
    }
    expect(recovered, { recovered }, 'session did not recover after cancel')
    emit('S3-CANCEL', { ok: true, reading: { started: true, cancelLabel: cancel.label, survivors: 0, sessionRecovered: true } })
  } finally {
    gui.close()
    await wsl(`rm -rf '${wsLinux}' '${marker}' '${marker2}'`)
  }
}

main().catch(error => emit('S3-CANCEL', { ok: false, error: error.message, reading: error.reading ?? null }))
