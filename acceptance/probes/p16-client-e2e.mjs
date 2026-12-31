/** D8 / P16-L4: real browser GUI -> real host -> real WSL, with side-channel verification. */
import { expect, emit, nonce, reference } from '../lib/oracle.mjs'
import { ROOT } from '../lib/probe.mjs'

const HOST_URL = process.env.DSH_DRILL_HOST_URL
const CDP = process.env.DSH_DRILL_CDP ?? 'http://127.0.0.1:9229'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function main() {
  if (!HOST_URL) {
    emit('P16-CLIENT-E2E', { ok: false, skipped: true, reason: 'set DSH_DRILL_HOST_URL to a running dsh web ?token= URL' })
    return
  }
  const targets = await fetch(`${CDP}/json/list`).then(r => r.json())
  const origin = new URL(HOST_URL).origin
  const page = targets.find(t => t.type === 'page' && t.url.startsWith(origin))
    ?? targets.find(t => t.type === 'page' && !t.url.startsWith('edge://'))
  if (!page) throw new Error(`no CDP page at ${CDP}`)
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let seq = 0
  const pending = new Map()
  socket.addEventListener('message', event => {
    const msg = JSON.parse(event.data)
    const waiter = pending.get(msg.id)
    if (!waiter) return
    pending.delete(msg.id)
    msg.error ? waiter.reject(new Error(JSON.stringify(msg.error))) : waiter.resolve(msg.result)
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? 'evaluate failed')
    return r.result?.value
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Page.navigate', { url: HOST_URL })
  let ready = false
  for (let i = 0; i < 40 && !ready; i += 1) {
    await sleep(250)
    ready = await evaluate(`Boolean(document.querySelector('.dww-action'))`)
  }
  expect(ready, { ready }, 'W entry button never rendered')

  await evaluate(`document.querySelector('.dww-action').click()`)
  let hasPath = false
  for (let i = 0; i < 30 && !hasPath; i += 1) {
    await sleep(100)
    hasPath = await evaluate(`Boolean(document.querySelector('#dww-path'))`)
  }
  expect(hasPath, { hasPath }, 'Add-WSL-workspace dialog did not open')
  const markerDir = `d8-fresh-${nonce()}`
  await reference(`mkdir -p '/tmp/${markerDir}'`)

  // Both the input and the check button carry `disabled={opening || busy}` during the dialog's
  // initial open pass (preset health, distro list, default `/` browse). A synthetic `.click()` on a
  // disabled button is silently ignored by the browser, and setting input value while disabled can
  // be overwritten by the next controlled render — which previously left both arms on the initial
  // `/` listing. Wait for controls to settle before driving them.
  let enabled = false
  for (let i = 0; i < 60 && !enabled; i += 1) {
    await sleep(200)
    enabled = await evaluate(`(() => {
      const input = document.querySelector('#dww-path')
      const btn = document.querySelector('.dww-check-btn')
      return Boolean(input && btn && !input.disabled && !btn.disabled)
    })()`)
  }
  expect(enabled, { enabled }, 'dialog browse controls never left their disabled initial-open state')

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
      const btn = document.querySelector('.dww-check-btn');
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
        const btn = document.querySelector('.dww-check-btn');
        if (btn && !btn.disabled) btn.click();
        return true;
      })()`)
    }
    rows = await evaluate(`[...document.querySelectorAll('.dww-dir-row')].map(e => e.textContent.trim()).filter(Boolean)`)
    if (rows.some(row => row.includes(markerDir))) break
  }
  // Sample the error strip AFTER the browse pass settled, not during initial-open state.
  const healthyErrors = await evaluate(`document.querySelectorAll('.dww-error').length`)
  const oracle = await reference('ls -1 /tmp')
  const oracleNames = oracle.text.trim().split('\n').map(s => s.trim()).filter(Boolean)
  await reference(`rm -rf '/tmp/${markerDir}'`)
  const sawMarker = rows.some(row => row.includes(markerDir))
  const matched = rows.filter(row => oracleNames.some(name => name && row.includes(name)))
  const reading = { healthyErrors, sawMarker, rows: rows.slice(0, 8), matched: matched.length }
  expect(sawMarker, reading, 'GUI directory listing never showed this round random /tmp entry (stale initial listing)')
  expect(matched.length > 0, reading, 'GUI directory listing did not match the real /tmp observed from a separate WSL process')
  expect(healthyErrors === 0, reading, `healthy client rendered ${healthyErrors} error strip(s)`, 'healthy-strip')
  emit('P16-CLIENT-E2E', { ok: true, reading })
  socket.close()
  process.exit(0)
}

main().catch(error => {
  emit('P16-CLIENT-E2E', { ok: false, error: error.message, assertion: error.assertion, reading: error.reading ?? null })
  process.exit(1)
})
