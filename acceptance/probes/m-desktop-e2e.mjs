/**
 * M layer (Desktop/Electron shell, real desktop session):
 * M1 real BrowserWindow + dsh-app:// client + plugin entry + tarball proof
 * M2 GUI prompt in the desktop window -> real WSL nonce + timeout cleanup
 * M3 cancel in the desktop window -> window reload recovery + state intact
 */
import { expect, emit, nonce, procToken, readBytes, wsl } from '../lib/oracle.mjs'
import { clickCancel, connectCdp, createAndSelectWorkspace, dismissDialogs, sendPrompt, sleep } from '../lib/l4-gui.mjs'

const CDP = process.env.DSH_DRILL_CDP
const STUB = process.env.DSH_DRILL_STUB_URL
const HOME = process.env.DSH_DRILL_HOME
const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

function toolMessage(command, timeoutMs, id) {
  return { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command, description: 'Desktop M probe', timeoutMs }) } }] }
}

async function queuePerTurn(command, timeoutMs, id, finalText) {
  const q = await fetch(`${STUB}/__queue`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ perTurn: [toolMessage(command, timeoutMs, id), { role: 'assistant', content: finalText }] }),
  }).then(r => r.json())
  expect(q.queued === 0, q, 'stub perTurn setup failed')
}

async function main() {
  if (!CDP || !STUB || !HOME) {
    emit('M-DESKTOP', { ok: false, skipped: true, reason: 'run via acceptance/run-m.ps1' })
    return
  }
  const targets = await fetch(`${CDP}/json/list`).then(r => r.json())
  const appPage = targets.find(t => t.type === 'page' && t.url.startsWith('dsh-app://'))
  expect(Boolean(appPage), { targets: targets.map(t => ({ type: t.type, url: t.url })) }, 'no Electron dsh-app:// page target')

  const token = nonce()
  const wsA = `dsh-m-a-${token}`; const wsLinux = `/tmp/${wsA}`
  const m1Marker = `/tmp/dsh-m1-${token}`
  const m2Marker = `/tmp/dsh-m2-${token}`
  const m3Marker = `/tmp/dsh-m3-${token}`
  await wsl(`mkdir -p '${wsLinux}'`)

  const gui = await connectCdp(CDP, 'dsh-app://app/')
  try {
    await gui.until(`document.readyState === 'complete'`, 15000)
    const ready = await gui.until(`(() => {
      const t = document.body?.innerText || '';
      return !t.includes('Loading plugins') && Boolean(document.querySelector('[contenteditable="true"]')) && document.querySelectorAll('button[aria-label]').length > 10;
    })()`, 60000)
    expect(ready, { body: await gui.evaluate(`document.body?.innerText.slice(0, 400)`) }, 'desktop renderer never finished loading plugins')
    await dismissDialogs(gui)

    // ---- M1: real OS window + desktop shell + plugin from isolated desktop profile ----
    const windowInfo = await gui.evaluate(`({
      outerWidth: window.outerWidth, outerHeight: window.outerHeight,
      protocol: location.protocol, href: location.href,
    })`)
    const { spawnSync } = await import('node:child_process')
    const ud = process.env.DSH_DRILL_USER_DATA ?? ''
    const winScript = `$c = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'DeepSeek Harness.exe' -and $_.CommandLine -match [regex]::Escape('${ud.replace(/'/g, "''")}') }; $h = @($c | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "$($_.Id):$($_.MainWindowHandle):$($_.MainWindowTitle)" }); if ($h) { 'WIN=' + ($h -join ';') } else { 'CANDIDATES=' + (@($c | ForEach-Object { "$($_.ProcessId):ppid=$($_.ParentProcessId)" }) -join ';') }`
    let osWindows = ''
    for (let i = 0; i < 20 && !osWindows.startsWith('WIN='); i += 1) {
      osWindows = (spawnSync('powershell.exe', ['-NoProfile', '-Command', winScript], { encoding: 'utf8', windowsHide: true }).stdout || '').trim()
      if (!osWindows.startsWith('WIN=')) await sleep(500)
    }
    expect(osWindows.startsWith('WIN='), { osWindows, ud, windowInfo }, 'no OS-level window handle for this isolated Electron instance')
    expect(windowInfo.protocol === 'dsh-app:' && windowInfo.outerWidth > 0, { osWindows, windowInfo }, 'desktop window geometry/protocol unexpected')

    const installedIndex = `${HOME}/profiles/desktop/node_modules/dsh-wsl-workspace/lib/index.js`
    const { existsSync: existsFile, readFileSync: readFile } = await import('node:fs')
    expect(existsFile(installedIndex) && readFile(installedIndex, 'utf8').includes('wsl-workspace:methods-v1'),
      { installedIndex }, 'desktop profile did not install the target tarball')

    // Exercise the plugin's own GUI entry in the Electron window.
    const hasWEntry = await gui.until(`Boolean(document.querySelector('.dww-action'))`, 20000)
    expect(hasWEntry, { body: await gui.evaluate(`document.body.innerText.slice(0, 300)`) }, 'plugin W entry never rendered in Electron window')
    await gui.evaluate(`document.querySelector('.dww-action').click()`)
    const dialogOk = await gui.until(`Boolean(document.querySelector('#dww-path'))`, 10000)
    expect(dialogOk, {}, 'plugin dialog did not open in Electron window')
    const healthyErrors = await gui.evaluate(`document.querySelectorAll('.dww-error').length`)
    expect(healthyErrors === 0, { healthyErrors }, 'plugin dialog rendered error strip in healthy desktop shell')
    // Close dialog via Escape key before continuing session checks.
    await gui.evaluate(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.querySelector('.dww-cancel,[aria-label*="取消"],[aria-label="关闭"]')?.click(); })()`)
    await sleep(300)

    // ---- M2: GUI prompt -> WSL execution -> timeout cleanup in desktop session ----
    await queuePerTurn(`export DSH_DRILL_TOKEN='${token}'; printf '%s' '${token}' > '${m2Marker}'; sleep 20`, 2000, 'call_m2_1', 'M2_TIMEOUT_TEXT')
    const ws = await createAndSelectWorkspace(gui, `\\\\wsl.localhost\\${DISTRO}\\tmp\\${wsA}`, wsA)
    expect(ws.selected, ws, 'desktop workspace/composer not selected')
    const sent2 = await sendPrompt(gui, 'run the M2 desktop timeout check')
    expect(sent2.ok, sent2, 'desktop composer send failed')
    let m2Landed = false
    for (let i = 0; i < 80 && !m2Landed; i += 1) {
      try { m2Landed = (await readBytes(m2Marker)).toString('utf8') === token } catch { /* not yet */ }
      if (!m2Landed) await sleep(250)
    }
    expect(m2Landed, { m2Landed }, 'M2 tool never wrote nonce into real WSL')
    await sleep(3500)
    const m2Survivors = await procToken(token)
    expect(m2Survivors.count === 0, m2Survivors, 'M2 Linux child survived desktop timeout')

    // ---- M3: cancel + window reload recovery ----
    await queuePerTurn(`export DSH_DRILL_TOKEN='${token}'; printf '%s' '${token}' > '${m3Marker}'; sleep 25`, 30_000, 'call_m3_1', 'M3_RECOVERED_TEXT')
    const sent3 = await sendPrompt(gui, 'run the M3 desktop cancel check')
    expect(sent3.ok, sent3, 'M3 send failed')
    let m3Landed = false
    for (let i = 0; i < 60 && !m3Landed; i += 1) {
      try { m3Landed = (await readBytes(m3Marker)).toString('utf8') === token } catch { /* not yet */ }
      if (!m3Landed) await sleep(250)
    }
    expect(m3Landed, { m3Landed }, 'M3 command did not start')
    const cancel = await clickCancel(gui)
    expect(cancel.ok, cancel, 'desktop stop control not found')
    await sleep(1500)
    const m3Survivors = await procToken(token)
    expect(m3Survivors.count === 0, m3Survivors, 'M3 Linux child survived desktop cancel')

    // Reload the real Electron window; workspace + W entry must still be present.
    await gui.evaluate(`location.reload()`)
    await sleep(5000)
    const afterReload = await gui.until(`location.protocol === 'dsh-app:' && Boolean(document.querySelector('.dww-action'))`, 30000).then(v => ({ protocol: 'dsh-app:', hasWEntry: Boolean(v) }))
    expect(afterReload.protocol === 'dsh-app:' && afterReload.hasWEntry, afterReload, 'desktop window lost plugin entry after reload')
    emit('M-DESKTOP', { ok: true, reading: {
      electronWindow: true, osWindow: osWindows, protocol: windowInfo.protocol, healthyErrors,
      m2TimeoutClean: true, m3CancelClean: true, reloadPreservedPlugin: true,
    } })
  } finally {
    gui.close()
    await wsl(`rm -rf '${wsLinux}' '${m1Marker}' '${m2Marker}' '${m3Marker}'`)
  }
}

main().catch(error => emit('M-DESKTOP', { ok: false, error: error.message, reading: error.reading ?? null }))
