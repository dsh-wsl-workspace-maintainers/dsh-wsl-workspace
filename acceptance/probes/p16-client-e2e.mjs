/** D8 / P16-L4: real browser GUI -> real host -> real WSL, with side-channel verification. */
import { expect, emit, reference } from '../lib/oracle.mjs'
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
  // The error strip lives inside the dialog; a healthy install renders zero rows.
  const healthyErrors = await evaluate(`document.querySelectorAll('.dww-error').length`)

  await evaluate(`(() => {
    const input = document.querySelector('#dww-path');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '/tmp');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const btn = document.querySelector('.dww-check-btn');
    btn.click();
    return true;
  })()`)

  let rows = []
  for (let i = 0; i < 40; i += 1) {
    await sleep(200)
    rows = await evaluate(`[...document.querySelectorAll('.dww-dir-row')].map(e => e.textContent.trim()).filter(Boolean)`)
    if (rows.length > 0) break
  }
  const oracle = await reference('ls -1 /tmp')
  const oracleNames = oracle.text.trim().split('\n').map(s => s.trim()).filter(Boolean)
  const matched = rows.filter(row => oracleNames.some(name => name && row.includes(name)))
  const reading = { healthyErrors, rows: rows.slice(0, 8), matched: matched.length }
  expect(matched.length > 0, reading, 'GUI directory listing did not match the real /tmp observed from a separate WSL process')
  expect(healthyErrors === 0, reading, `healthy client rendered ${healthyErrors} error strip(s)`)
  emit('P16-CLIENT-E2E', { ok: true, reading })
  socket.close()
  process.exit(0)
}

main().catch(error => {
  emit('P16-CLIENT-E2E', { ok: false, error: error.message, reading: error.reading ?? null })
  process.exit(1)
})
