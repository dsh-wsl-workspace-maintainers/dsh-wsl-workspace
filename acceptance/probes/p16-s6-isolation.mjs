/** L4 S6: two concurrent GUI sessions, cancel one, delete the other, verify isolation and cleanup. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, emit, nonce, procToken, readBytes, spillSnapshot, wsl } from '../lib/oracle.mjs'
import { clickCancel, connectCdp, createAndSelectWorkspace, dismissDialogs, sendPrompt, sleep } from '../lib/l4-gui.mjs'

const HOST_URL = process.env.DSH_DRILL_HOST_URL
const CDP = process.env.DSH_DRILL_CDP ?? 'http://127.0.0.1:9241'
const STUB = process.env.DSH_DRILL_STUB_URL ?? 'http://127.0.0.1:4455'
const HOME = process.env.DSH_DRILL_HOME
const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

function toolMessage(command, timeoutMs, id) {
  return { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command, description: 'L4 isolation probe', timeoutMs }) } }] }
}

async function queueSessionScript(key, command, timeoutMs, id, finalText) {
  const r = await fetch(`${STUB}/__session`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key, steps: [toolMessage(command, timeoutMs, id), { role: 'assistant', content: finalText }] }),
  }).then(x => x.json())
  expect(r.ok === true, r, 'stub per-session script setup failed')
}

async function main() {
  if (!HOST_URL || !HOME) { emit('S6-ISOLATION', { ok: false, skipped: true, reason: 'set DSH_DRILL_HOST_URL and DSH_DRILL_HOME' }); return }
  const tA = nonce(); const tB = nonce()
  const wsA = `dsh-l4-s6a-${tA}`; const wsB = `dsh-l4-s6b-${tB}`
  const wsALinux = `/tmp/${wsA}`; const wsBLinux = `/tmp/${wsB}`
  const markerA = `/tmp/dsh-drill-s6-a-${tA}`; const doneA = `/tmp/dsh-drill-s6-a-done-${tA}`
  const markerB = `/tmp/dsh-drill-s6-b-${tB}`
  await wsl(`mkdir -p '${wsALinux}' '${wsBLinux}'; rm -f '${markerA}' '${doneA}' '${markerB}'`)
  const canonicalA = (await wsl(`readlink -f '${wsALinux}'`)).text.trim()
  const canonicalB = (await wsl(`readlink -f '${wsBLinux}'`)).text.trim()
  const expectedA = `${tA}|${canonicalA}`
  const expectedB = `${tB}|${canonicalB}`
  const spillBefore = spillSnapshot()

  const gui = await connectCdp(CDP, HOST_URL)
  try {
    await dismissDialogs(gui)

    // A must still be running after B's cold workspace creation on a slow runner, so
    // it sleeps well past any plausible B setup time and only ends by our explicit cancel.
    await fetch(`${STUB}/__session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reset: true }),
    })
    const keyA = `S6KEYA_${tA}`
    const keyB = `S6KEYB_${tB}`
    await queueSessionScript(keyA,
      `export DSH_DRILL_TOKEN='${tA}'; printf '%s|%s\\n' '${tA}' "$PWD" > '${markerA}'; sleep 600; printf '%s' '${tA}' > '${doneA}'`,
      240_000, 'call_s6_a', 'S6_A_DONE')
    const a = await createAndSelectWorkspace(gui, `\\\\wsl.localhost\\${DISTRO}\\tmp\\${wsA}`, wsA)
    expect(a.selected, a, 'workspace A not selected')
    const sentA = await sendPrompt(gui, `run the S6 session A long check ${keyA}`)
    expect(sentA.ok, sentA, 'session A send failed')
    let startedA = false
    for (let i = 0; i < 40 && !startedA; i += 1) {
      try { startedA = (await readBytes(markerA)).toString('utf8').trim() === expectedA } catch { /* not yet */ }
      if (!startedA) await sleep(250)
    }
    expect(startedA, { startedA }, 'session A never started before session B')
    const sessionAKey = await gui.evaluate(`(() => {
      const row = document.querySelector('[data-row-key^="session:"][class*="selected"]');
      return row?.getAttribute('data-row-key') ?? null;
    })()`)
    expect(Boolean(sessionAKey), { sessionAKey }, 'session A row not found')

    // Session B: concurrent workspace/session while A still holds a Linux child.
    await queueSessionScript(keyB, `printf '%s|%s\\n' '${tB}' "$PWD" > '${markerB}'`, 20_000, 'call_s6_b', 'S6_B_DONE')
    const b = await createAndSelectWorkspace(gui, `\\\\wsl.localhost\\${DISTRO}\\tmp\\${wsB}`, wsB)
    expect(b.selected, b, 'workspace B not selected')
    const sentB = await sendPrompt(gui, `run the S6 session B check ${keyB}`)
    expect(sentB.ok, sentB, 'session B send failed')
    let bText = ''
    let uiB = false
    for (let i = 0; i < 80 && !uiB; i += 1) {
      try { bText = (await readBytes(markerB)).toString('utf8').trim() } catch { /* not yet */ }
      uiB = bText === expectedB && (await gui.evaluate(`document.body?.innerText || ''`)).includes('S6_B_DONE')
      if (!uiB) await sleep(250)
    }
    expect(bText === expectedB && uiB, { bText, expectedB, uiB }, 'session B cwd/output diverged from its own workspace')
    const aliveA = await procToken(tA)
    expect(aliveA.count > 0, aliveA, 'session A was not actually concurrent with session B')

    // Switch back to session A and cancel it; B's result must remain intact.
    const switched = await gui.evaluate(`(() => {
      const row = document.querySelector('[data-row-key=' + ${JSON.stringify(JSON.stringify(sessionAKey))} + ']');
      if (!row) return false;
      row.click();
      return true;
    })()`)
    expect(switched, { switched, sessionAKey }, 'could not switch back to session A')
    await sleep(600)
    const cancel = await clickCancel(gui)
    expect(cancel.ok, cancel, 'cancel control not found for session A')
    let survivors = { count: -1 }
    for (let i = 0; i < 20; i += 1) {
      await sleep(500)
      survivors = await procToken(tA)
      if (survivors.count === 0) break
    }
    expect(survivors.count === 0, survivors, 'Linux child of session A survived GUI cancel')
    const bStillIntact = (await readBytes(markerB)).toString('utf8').trim() === expectedB
    expect(bStillIntact, { bStillIntact }, 'cancelling session A damaged session B output')
    let aCompleted = false
    try { aCompleted = (await readBytes(doneA)).toString('utf8') === tA } catch { /* expected */ }
    expect(!aCompleted, { aCompleted }, 'cancelled session A continued to its normal completion')

    // Delete workspace B through its GUI menu; verify disk registration and spill cleanup.
    const menuOpened = await gui.evaluate(`(() => {
      const b = [...document.querySelectorAll('button[aria-label]')]
        .find(x => x.getAttribute('aria-label').includes(${JSON.stringify(wsB)}) && /操作|actions/i.test(x.getAttribute('aria-label')));
      if (!b) return false;
      b.setAttribute('data-s6-wsmenu', '1');
      return true;
    })()`)
    expect(menuOpened, { menuOpened, wsB }, 'workspace B action menu not found')
    // This mirrored aria button has a 0x0 rect; a DOM click is the only valid trigger.
    await gui.evaluate(`document.querySelector('[data-s6-wsmenu="1"]').click()`)
    await sleep(400)
    const deleteMarked = await gui.evaluate(`(() => {
      const item = [...document.querySelectorAll('[role=menuitem]')]
        .find(x => /删除工作区|Delete workspace/i.test(x.innerText||''));
      if (!item) return null;
      item.setAttribute('data-s6-wsdelete', '1');
      return (item.innerText||'').slice(0, 40);
    })()`)
    const menuDump = await gui.evaluate(`(() => ({
      menus: [...document.querySelectorAll('[role=menu]')].map(m => m.innerText.slice(0, 300)),
      items: [...document.querySelectorAll('[role=menuitem],[role=button],button')].map(x => (x.innerText||'') + '|' + (x.getAttribute('aria-label')||'')).filter(s => /删除|delete|归档|archive/i.test(s)).slice(0, 20),
    }))()`)
    expect(Boolean(deleteMarked), { deleteMarked, menuDump }, 'delete workspace menu item not found')
    await gui.clickSelector('[data-s6-wsdelete="1"]')
    await sleep(1200)
    let store = ''
    try { store = readFileSync(join(HOME, 'wsl-workspaces.json'), 'utf8') } catch { /* no store */ }
    expect(!store.includes(wsB), { wsB, storeLen: store.length }, 'workspace B registration survived GUI deletion')
    const spillAfter = spillSnapshot()
    const spillDelta = [...spillAfter.keys()].filter(path => !spillBefore.has(path))
    expect(spillDelta.length === 0, { spillDelta }, 'spill files leaked after cancel and workspace deletion')
    const survivorsB = await procToken(tB)
    expect(survivorsB.count === 0, survivorsB, 'session B left a Linux child')

    emit('S6-ISOLATION', { ok: true, reading: {
      concurrent: true, bCwdMatchesOwnWorkspace: true, aCancelled: true,
      bIntactAfterCancel: true, workspaceDeleted: true, spillDelta: 0,
    } })
  } finally {
    gui.close()
    try {
      const left = await procToken(tA)
      const pids = left.lines.map(line => line.split(':')[0]).filter(pid => /^\d+$/.test(pid))
      if (pids.length > 0) await wsl(`kill -9 ${pids.join(' ')} 2>/dev/null || true`)
    } catch { /* best-effort cleanup after an already-recorded failure */ }
    await wsl(`rm -rf '${wsALinux}' '${wsBLinux}' '${markerA}' '${doneA}' '${markerB}'`)
  }
}

main().catch(error => emit('S6-ISOLATION', { ok: false, error: error.message, reading: error.reading ?? null }))
