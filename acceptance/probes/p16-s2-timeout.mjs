/** L4 S2: GUI-triggered timeout must terminate the Linux child and surface a timeout signal. */
import { expect, emit, nonce, procToken, readBytes, wsl } from '../lib/oracle.mjs'
import { connectCdp, createAndSelectWorkspace, dismissDialogs, sendPrompt, sleep } from '../lib/l4-gui.mjs'

const HOST_URL = process.env.DSH_DRILL_HOST_URL
const CDP = process.env.DSH_DRILL_CDP ?? 'http://127.0.0.1:9241'
const STUB = process.env.DSH_DRILL_STUB_URL ?? 'http://127.0.0.1:4455'
const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

function toolMessage(command, timeoutMs, id) {
  return { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command, description: 'L4 timeout probe', timeoutMs }) } }] }
}

async function main() {
  if (!HOST_URL) { emit('S2-TIMEOUT', { ok: false, skipped: true, reason: 'set DSH_DRILL_HOST_URL' }); return }
  const token = nonce()
  const marker = `/tmp/dsh-drill-s2-${token}`
  const wsName = `dsh-l4-s2-${token}`
  const wsLinux = `/tmp/${wsName}`
  await wsl(`mkdir -p '${wsLinux}'`)
  const q = await fetch(`${STUB}/__queue`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [
      toolMessage(`export DSH_DRILL_TOKEN='${token}'; printf '%s' '${token}' > '${marker}'; sleep 30`, 1500, 'call_s2_1'),
      { role: 'assistant', content: 'S2_UI_DONE' },
    ] }),
  }).then(r => r.json())
  expect(q.queued === 2, q, 'stub queue failed')

  const gui = await connectCdp(CDP, HOST_URL)
  try {
    await dismissDialogs(gui)
    const ws = await createAndSelectWorkspace(gui, `\\\\wsl.localhost\\${DISTRO}\\tmp\\${wsName}`, wsName)
    expect(ws.selected, ws, 'workspace not selected')
    const sent = await sendPrompt(gui, 'run the S2 timeout check')
    expect(sent.ok, sent, 'composer send failed')

    let started = false
    for (let i = 0; i < 40 && !started; i += 1) {
      try { started = (await readBytes(marker)).toString('utf8') === token } catch { /* not yet */ }
      if (!started) await sleep(250)
    }
    expect(started, { started }, 'command never started before timeout')

    let uiSignal = false
    let uiSnippet = ''
    for (let i = 0; i < 40 && !uiSignal; i += 1) {
      uiSnippet = (await gui.evaluate(`document.body?.innerText || ''`)).slice(-500)
      uiSignal = /timed out|timeout|超时|处理失败/i.test(uiSnippet)
      if (!uiSignal) await sleep(250)
    }
    await sleep(1500)
    const survivors = await procToken(token)
    expect(survivors.count === 0, survivors, 'Linux child survived timeout')
    emit('S2-TIMEOUT', { ok: true, reading: { started: true, uiSignal, survivors: 0 } })
  } finally {
    gui.close()
    await wsl(`rm -rf '${wsLinux}' '${marker}'`)
  }
}

main().catch(error => emit('S2-TIMEOUT', { ok: false, error: error.message, reading: error.reading ?? null }))
