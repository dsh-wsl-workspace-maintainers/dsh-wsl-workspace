/** L4 S4: rapid double-submit of a non-idempotent GUI action must execute at most once. */
import { expect, emit, nonce, readBytes, wsl } from '../lib/oracle.mjs'
import { connectCdp, createAndSelectWorkspace, dismissDialogs, sleep } from '../lib/l4-gui.mjs'

const HOST_URL = process.env.DSH_DRILL_HOST_URL
const CDP = process.env.DSH_DRILL_CDP ?? 'http://127.0.0.1:9241'
const STUB = process.env.DSH_DRILL_STUB_URL ?? 'http://127.0.0.1:4455'
const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

function toolMessage(command, id) {
  return { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command, description: 'L4 idempotency probe' }) } }] }
}

async function main() {
  if (!HOST_URL) { emit('S4-REPEAT', { ok: false, skipped: true, reason: 'set DSH_DRILL_HOST_URL' }); return }
  const token = nonce()
  const appendFile = `/tmp/dsh-drill-s4-${token}`
  const wsName = `dsh-l4-s4-${token}`
  const wsLinux = `/tmp/${wsName}`
  await wsl(`mkdir -p '${wsLinux}'; rm -f '${appendFile}'`)

  // perTurn emits the same append command on every new user turn and the final
  // text only after that turn's tool result, so a duplicate submit is observable.
  const q = await fetch(`${STUB}/__queue`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ perTurn: [
      toolMessage(`printf '%s\\n' '${token}' >> '${appendFile}'`, 'call_s4_1'),
      { role: 'assistant', content: 'S4_UI_DONE' },
    ] }),
  }).then(r => r.json())
  expect(q.queued === 0, q, 'stub perTurn setup failed')

  const gui = await connectCdp(CDP, HOST_URL)
  try {
    await dismissDialogs(gui)
    const ws = await createAndSelectWorkspace(gui, `\\\\wsl.localhost\\${DISTRO}\\tmp\\${wsName}`, wsName)
    expect(ws.selected, ws, 'workspace not selected')
    await gui.insertText('run the S4 idempotency check')
    await sleep(250)
    let clicked = false
    for (let i = 0; i < 4 && !clicked; i += 1) {
      clicked = await gui.evaluate(`(() => {
        const send = [...document.querySelectorAll('button[aria-label]')]
          .find(b => /send|发送/i.test(b.getAttribute('aria-label')) && !b.disabled);
        if (!send) return false;
        send.setAttribute('data-s4-send', '1');
        return true;
      })()`)
      if (!clicked) await sleep(400)
    }
    expect(clicked, { clicked }, 'send control not found')
    const doubled = await gui.doubleClickSelector('[data-s4-send="1"]')
    expect(doubled, { doubled }, 'CDP double-click failed')

    let uiSignal = false
    for (let i = 0; i < 60 && !uiSignal; i += 1) {
      const text = await gui.evaluate(`document.body?.innerText || ''`)
      uiSignal = text.includes('S4_UI_DONE')
      if (!uiSignal) await sleep(500)
    }
    await sleep(1000) // give any delayed duplicate execution time to append
    let lines = []
    try {
      lines = (await readBytes(appendFile)).toString('utf8').split('\n').filter(l => l === token)
    } catch { /* append never happened */ }
    expect(uiSignal, { uiSignal, appendCount: lines.length }, 'S4 completion signal never reached UI')
    expect(lines.length === 1, { appendCount: lines.length, token, uiSignal },
      'double-submit executed the non-idempotent WSL append more than once')
    emit('S4-REPEAT', { ok: true, reading: { appendCount: 1, uiSignal: true } })
  } finally {
    gui.close()
    await wsl(`rm -rf '${wsLinux}' '${appendFile}'`)
  }
}

main().catch(error => emit('S4-REPEAT', { ok: false, error: error.message, reading: error.reading ?? null }))
