/** L4 S1: GUI prompt -> deterministic model tool call -> real WSL execution -> side-channel proof. */
import { existsSync, readFileSync } from 'node:fs'
import { expect, emit, nonce, readBytes, wsl } from '../lib/oracle.mjs'
import { connectCdp, createAndSelectWorkspace, dismissDialogs, sendPrompt, sleep, waitForVariants } from '../lib/l4-gui.mjs'

const HOST_URL = process.env.DSH_DRILL_HOST_URL
const CDP = process.env.DSH_DRILL_CDP ?? 'http://127.0.0.1:9241'
const STUB = process.env.DSH_DRILL_STUB_URL ?? 'http://127.0.0.1:4455'
const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

function toolMessage(command, id) {
  return { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command, description: 'L4 probe command' }) } }] }
}

async function main() {
  if (!HOST_URL) {
    emit('S1-NORMAL', { ok: false, skipped: true, reason: 'set DSH_DRILL_HOST_URL' })
    return
  }
  const token = nonce()
  const marker = `/tmp/dsh-drill-s1-${token}`
  const wsName = `dsh-l4-ws-${token}`
  const wsLinux = `/tmp/${wsName}`
  const wsUnc = `\\\\wsl.localhost\\${DISTRO}\\tmp\\${wsName}`
  const ref = await wsl(`mkdir -p '${wsLinux}' && id -u`)
  expect(ref.code === 0 && /^\d+$/.test(ref.text.trim()), { code: ref.code }, 'workspace setup failed')

  // Only this composer turn may consume the script, even on the first cold web boot.
  const key = `S1KEY_${token}`
  const q = await fetch(`${STUB}/__session`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reset: true, key, steps: [
      toolMessage(`printf '%s\\n' '${token}' "$WSL_DISTRO_NAME" "$(id -u)" "$(pwd -P)" > '${marker}'; printf 'S1_DONE'`, 'call_s1_1'),
      { role: 'assistant', content: 'S1_UI_DONE' },
    ] }),
  }).then(r => r.json())
  expect(q.ok && q.sessions === 1, q, 'stub session registration failed')

  const gui = await connectCdp(CDP, HOST_URL)
  try {
    await dismissDialogs(gui)
    await waitForVariants(gui)
    const ws = await createAndSelectWorkspace(gui, wsUnc, wsName)
    expect(ws.selected, ws, 'workspace not selected / composer disabled')
    const sent = await sendPrompt(gui, `run the S1 WSL check ${key}`)
    expect(sent.ok, sent, 'composer send failed')

    let observed = null
    for (let i = 0; i < 120; i += 1) {
      try {
        const bytes = await readBytes(marker)
        observed = bytes.toString('utf8')
        if (observed.split('\n').length === 5) break
      } catch { /* marker not written yet */ }
      await sleep(500)
    }
    let uiText = ''
    let uiSignal = false
    for (let i = 0; i < 20 && !uiSignal; i += 1) {
      uiText = await gui.evaluate(`document.body?.innerText || ''`)
      uiSignal = uiText.includes('S1_DONE') || uiText.includes('S1_UI_DONE')
      if (!uiSignal) await sleep(250)
    }
    const [receipt, distro, uid, cwd] = (observed ?? '').trimEnd().split('\n')
    const isolated = process.env.DSH_DRILL_EXPECT_REALM === '1'
    const launchText = existsSync(process.env.DSH_DRILL_LAUNCHES)
      ? readFileSync(process.env.DSH_DRILL_LAUNCHES, 'utf8') : ''
    const launches = launchText.trim().split('\n')
      .filter(Boolean).map(line => JSON.parse(line)).filter(row => row.workspace === wsName)
    const reading = {
      nonceLanded: receipt === token, distro, uid, cwd, uiSignal,
      launches: launches.map(({ workspace: _workspace, ...row }) => row),
    }
    expect(reading.nonceLanded && distro === DISTRO && uid === ref.text.trim() && cwd === wsLinux,
      reading, 'Bash executed in the wrong session world')
    expect(launches.length === 1 && launches[0].count === 1 && launches[0].isolated === isolated,
      { ...reading, isolated }, 'expected a single outer WSL launcher for the selected session')
    emit('S1-NORMAL', { ok: true, reading: { ...reading, sendLabel: sent.sendLabel, isolated, launchers: launches[0].count } })
  } finally {
    gui.close()
    await wsl(`rm -rf '${wsLinux}' '${marker}'`)
  }
}

main().catch(error => emit('S1-NORMAL', { ok: false, error: error.message, reading: error.reading ?? null }))
