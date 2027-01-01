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

// Keep a bounded, path-free reading even if a setup or UI operation throws.
const reading = { stage: 'stub', cleanup: null }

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

  // Only this composer turn may consume the script, even on the first cold web boot.
  const key = `S1KEY_${token}`
  const q = await fetch(`${STUB}/__session`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reset: true, key, steps: [
      toolMessage(`printf '%s\\n' '${token}' "$WSL_DISTRO_NAME" "$(id -u)" "$(pwd -P)" "$PWD" "$(stat -Lc '%d:%i' .)" > '${marker}'; printf 'S1_DONE'`, 'call_s1_1'),
      { role: 'assistant', content: 'S1_UI_DONE' },
    ] }),
  }).then(r => r.json())
  expect(q.ok && q.sessions === 1, q, 'stub session registration failed')

  reading.stage = 'connect'
  const gui = await connectCdp(CDP, HOST_URL)
  let created = false
  try {
    await dismissDialogs(gui)
    reading.stage = 'presets'
    await waitForVariants(gui)
    reading.stage = 'workspace'
    // Create the guest fixture after the cold web boot. Check its identity
    // independently before submission and again from the installed shell.
    const ref = await wsl(`mkdir -m 700 '${wsLinux}' && id -u && stat -Lc '%d:%i' '${wsLinux}'`)
    const [expectedUid, expectedDir] = ref.text.trim().split('\n')
    created = ref.code === 0
    expect(created && /^\d+$/.test(expectedUid) && /^\d+:\d+$/.test(expectedDir),
      { code: ref.code }, 'workspace setup failed')
    const ws = await createAndSelectWorkspace(gui, wsUnc, wsName)
    expect(ws.selected, ws, 'workspace not selected / composer disabled')
    const check = await wsl(`stat -Lc '%d:%i' '${wsLinux}'`)
    expect(check.code === 0 && check.text.trim() === expectedDir, { code: check.code }, 'workspace changed before send')
    reading.stage = 'submit'
    const sent = await sendPrompt(gui, `run the S1 WSL check ${key}`)
    expect(sent.ok, sent, 'composer send failed')

    reading.stage = 'marker'
    let observed = null
    for (let i = 0; i < 120; i += 1) {
      try {
        const bytes = await readBytes(marker)
        observed = bytes.toString('utf8')
        if (observed.split('\n').length === 7) break
      } catch { /* marker not written yet */ }
      await sleep(500)
    }
    const [receipt, distro, uid, cwd, logical, directory] = (observed ?? '').trimEnd().split('\n')
    Object.assign(reading, {
      nonceLanded: receipt === token, distroMatches: distro === DISTRO, uidMatches: uid === expectedUid,
      cwdMatches: cwd === wsLinux, logicalMatches: logical === wsLinux, directoryMatches: directory === expectedDir,
      isolated: process.env.DSH_DRILL_EXPECT_REALM === '1',
    })
    reading.stage = 'ui'
    reading.uiSignal = await gui.until(`(document.body?.innerText || '').includes('S1_UI_DONE')`, 30000)
    reading.stage = 'launchers'
    const launchText = existsSync(process.env.DSH_DRILL_LAUNCHES)
      ? readFileSync(process.env.DSH_DRILL_LAUNCHES, 'utf8') : ''
    const launches = launchText.trim().split('\n')
      .filter(Boolean).map(line => JSON.parse(line)).filter(row => row.workspace === wsName)
    reading.launchers = launches.length
    reading.launchMatches = launches.length === 1 && launches[0].count === 1 && launches[0].isolated === reading.isolated
    reading.stage = 'session'
    expect(reading.nonceLanded && reading.distroMatches && reading.uidMatches && reading.cwdMatches && reading.directoryMatches,
      reading, 'Bash executed in the wrong session world')
    reading.stage = 'completion'
    expect(reading.uiSignal, reading, 'S1 completion signal never reached UI')
    reading.stage = 'launcher-count'
    expect(reading.launchMatches, reading, 'expected a single outer WSL launcher for the selected session')
  } finally {
    gui.close()
    if (created) reading.cleanup = (await wsl(`rm -rf '${wsLinux}' '${marker}'`)).code === 0
  }
  reading.stage = 'cleanup'
  expect(reading.cleanup, reading, 'S1 cleanup failed')
  reading.stage = 'complete'
  emit('S1-NORMAL', { ok: true, reading })
}

main().catch(() => emit('S1-NORMAL', { ok: false, error: `S1 failed at ${reading.stage}`, reading }))
