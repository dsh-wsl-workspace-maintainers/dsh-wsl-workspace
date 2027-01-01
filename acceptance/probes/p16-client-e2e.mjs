/** D8 / P16-L4: real browser GUI -> real host -> real WSL, with side-channel verification. */
import { expect, emit, nonce, reference } from '../lib/oracle.mjs'
import { connectCdp, dismissDialogs, sleep, waitForVariants } from '../lib/l4-gui.mjs'

const HOST_URL = process.env.DSH_DRILL_HOST_URL
const CDP = process.env.DSH_DRILL_CDP ?? 'http://127.0.0.1:9229'
let gui, markerDir, stage = 'connect'

async function main() {
  if (!HOST_URL) {
    emit('P16-CLIENT-E2E', { ok: false, skipped: true, reason: 'set DSH_DRILL_HOST_URL to a running dsh web ?token= URL' })
    return
  }
  gui = await connectCdp(CDP, HOST_URL)
  const { evaluate } = gui
  await dismissDialogs(gui)
  stage = 'presets'
  await waitForVariants(gui)
  stage = 'dialog'

  await evaluate(`document.querySelector('.dww-action').click()`)
  let hasPath = false
  for (let i = 0; i < 30 && !hasPath; i += 1) {
    await sleep(100)
    hasPath = await evaluate(`Boolean(document.querySelector('#dww-path'))`)
  }
  expect(hasPath, { hasPath }, 'Add-WSL-workspace dialog did not open')
  markerDir = `d8-fresh-${nonce()}`
  stage = 'fixture'
  const fixture = await reference(`mkdir -m 700 '/tmp/${markerDir}'`)
  expect(fixture.code === 0, {}, 'D8 fixture creation failed')
  stage = 'browse'

  // Both the input and the check button carry `disabled={opening || busy}` during the dialog's
  // initial open pass (preset health, distro list, default `/` browse). A synthetic `.click()` on a
  // disabled button is silently ignored by the browser, and setting input value while disabled can
  // be overwritten by the next controlled render — which previously left both arms on the initial
  // `/` listing. Wait for controls to settle before driving them.
  let enabled = false, pendingRetries = 0
  // The host runs preset, distro and initial browse requests serially on cold start.
  for (let i = 0; i < 225 && !enabled; i += 1) {
    await sleep(200)
    const state = await evaluate(`(() => {
      const input = document.querySelector('#dww-path')
      const btn = document.querySelector('#dww-path + .dww-check-btn')
      if (!input || !btn || input.disabled || btn.disabled) return 'busy'
      // checkPreset can report an in-progress generation on the first
      // cold open. Only that message permits a real UI retry. In particular
      // never dismiss the empty error strip planted by D8.
      const strip = document.querySelector('.dww-error')
      const message = strip?.firstChild?.nodeType === Node.TEXT_NODE ? strip.firstChild.textContent.trim() : ''
      if (/^(?:wsl 变体还在生成中|The wsl variants are still being generated)/.test(message)) {
        const retry = strip.querySelector('.dww-retry')
        if (retry && !retry.disabled) { retry.click(); return 'pending' }
        return 'busy'
      }
      return 'ready'
    })()`)
    if (state === 'pending') { pendingRetries += 1; await sleep(500) }
    enabled = state === 'ready'
  }
  expect(enabled, { enabled, pendingRetries }, 'dialog browse controls or preset generation never became ready')

  await evaluate(`(() => {
    const input = document.querySelector('#dww-path');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '/tmp');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`)
  // React commits controlled input state on its own render pass: only click once the committed DOM
  // value is `/tmp` and the button is still enabled (and never interrupt an in-flight browse).
  for (let i = 0; i < 20; i += 1) {
    await sleep(100)
    const committed = await evaluate(`(() => {
      const input = document.querySelector('#dww-path');
      const btn = document.querySelector('#dww-path + .dww-check-btn');
      if (input?.value === '/tmp' && btn && !btn.disabled) { btn.click(); return true; }
      return false;
    })()`)
    if (committed) break
  }

  // A fast runner can already have rows from the dialog's initial root listing. Only
  // this round's random directory name proves the /tmp response actually arrived. If a re-render
  // still swallowed the first click, re-issue it only while the button is enabled (never mid-browse).
  let rows = []
  for (let i = 0; i < 60; i += 1) {
    await sleep(200)
    if (i === 15 || i === 30) {
      await evaluate(`(() => {
        const btn = document.querySelector('#dww-path + .dww-check-btn');
        if (btn && !btn.disabled) btn.click();
        return true;
      })()`)
    }
    rows = await evaluate(`[...document.querySelectorAll('.dww-dir-row')].map(e => e.textContent.trim()).filter(Boolean)`)
    if (rows.some(row => row.includes(markerDir))) break
  }
  // Sample the error strip AFTER the browse pass settled, not during initial-open state.
  const { healthyErrors, messages } = await evaluate(`(() => {
    const strips = [...document.querySelectorAll('.dww-error')]
    return { healthyErrors: strips.length, messages: strips.filter(strip =>
      [...strip.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())).length }
  })()`)
  const oracle = await reference('ls -1 /tmp')
  expect(oracle.code === 0, {}, 'D8 oracle failed')
  const oracleNames = oracle.text.trim().split('\n').map(s => s.trim()).filter(Boolean)
  const sawMarker = rows.some(row => row.includes(markerDir))
  const matched = rows.filter(row => oracleNames.some(name => name && row.includes(name)))
  stage = 'observation'
  const reading = { healthyErrors, messages, pendingRetries, sawMarker, rowCount: rows.length, matched: matched.length }
  expect(sawMarker, reading, 'GUI directory listing never showed this round random /tmp entry (stale initial listing)')
  expect(matched.length > 0, reading, 'GUI directory listing did not match the real /tmp observed from a separate WSL process')
  expect(messages === 0, reading, 'client reported a real error during the healthy browse', 'client-error')
  expect(healthyErrors === 0, reading, `healthy client rendered ${healthyErrors} error strip(s)`, 'healthy-strip')
  emit('P16-CLIENT-E2E', { ok: true, reading })
}

main().catch(error => {
  emit('P16-CLIENT-E2E', { ok: false, error: `D8 failed at ${stage}`, assertion: error.assertion, reading: error.reading ?? null })
  process.exitCode = 1
}).finally(async () => {
  gui?.close()
  if (markerDir) await reference(`rmdir '/tmp/${markerDir}'`)
})
