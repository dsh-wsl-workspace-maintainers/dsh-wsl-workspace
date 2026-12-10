/**
 * Real-browser smoke for the WSL workspace entry, driven over the Chrome DevTools Protocol.
 *
 * This is the one face jsdom cannot settle: a real Chromium, a real `beforeinput` default action,
 * a real click. It is on demand (it needs a running `dsh web` URL with a token and a headless
 * Chromium), so it is NOT part of `run-all`.
 *
 * Preconditions, in one place:
 *   1. a web host that has this plugin mounted (web-debug + a profile that lists it), printing
 *      `dsh web: http://127.0.0.1:<port>/?token=…`;
 *   2. Edge/Chrome started with `--headless=new --remote-debugging-port=<cdp-port>`.
 *
 * Usage:
 *   node probes/browser-smoke.mjs --url=<token-url> [--cdp=http://127.0.0.1:9223]
 */
const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.split('=').slice(1).join('=')
const URL_ARG = arg('url')
const CDP = arg('cdp') ?? 'http://127.0.0.1:9223'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))
if (URL_ARG === undefined) {
  say('usage', { skipped: true, reason: 'pass --url=<dsh web token url> and --cdp=<devtools endpoint>' })
  process.exit(0)
}

const targets = await fetch(`${CDP}/json/list`).then(response => response.json())
const page = targets.find(target => target.type === 'page')
if (page === undefined) {
  say('browser', { skipped: true, reason: `no page target at ${CDP}` })
  process.exit(2)
}

const socket = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})
let nextId = 0
const pending = new Map()
socket.addEventListener('message', event => {
  const message = JSON.parse(event.data)
  if (message.id === undefined) return
  const waiter = pending.get(message.id)
  if (waiter === undefined) return
  pending.delete(message.id)
  message.error === undefined ? waiter.resolve(message.result) : waiter.reject(new Error(JSON.stringify(message.error)))
})
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId
  pending.set(id, { resolve, reject })
  socket.send(JSON.stringify({ id, method, params }))
})
const evaluate = async expression => {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails !== undefined) throw new Error(result.exceptionDetails.text ?? 'evaluate failed')
  return result.result?.value
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

await send('Page.enable')
await send('Runtime.enable')
await send('Page.navigate', { url: URL_ARG })
for (let attempt = 0; attempt < 150; attempt += 1) {
  if (await evaluate('document.readyState === "complete"')) break
  await sleep(100)
}

// The plugin's own sidebar trigger, not the host's header entry (which opens the navigation menu).
let trigger = null
for (let attempt = 0; attempt < 150; attempt += 1) {
  trigger = await evaluate(`(() => {
    const hit = document.querySelector('.dww-action')
    if (!hit) return null
    const rect = hit.getBoundingClientRect()
    return { text: (hit.textContent || '').trim(), label: hit.getAttribute('aria-label'), className: hit.className, width: Math.round(rect.width), height: Math.round(rect.height) }
  })()`)
  if (trigger !== null) break
  await sleep(100)
}
if (trigger === null) {
  say('sidebar', { opened: false, reason: 'no .dww-action in the DOM' })
  socket.close()
  process.exit(1)
}
say('sidebar', { opened: true, ...trigger })

await evaluate(`document.querySelector('.dww-action')?.click()`)
let dialog = null
for (let attempt = 0; attempt < 80; attempt += 1) {
  dialog = await evaluate(`(() => {
    const node = document.querySelector('[role=dialog][aria-label="添加 WSL 工作区"]')
    if (!node) return null
    const rect = node.getBoundingClientRect()
    return {
      visible: rect.width > 0 && rect.height > 0,
      text: (node.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 600),
      path: node.querySelector('#dww-path')?.value ?? null,
    }
  })()`)
  if (dialog?.visible === true) break
  await sleep(100)
}
say('dialog', {
  opened: dialog !== null,
  visible: dialog?.visible === true,
  hasCheck: /检查/.test(dialog?.text ?? ''),
  hasCreate: /创建并打开/.test(dialog?.text ?? ''),
  text: dialog?.text ?? null,
})

if (dialog?.visible === true) {
  const before = await evaluate(`document.querySelector('#dww-path')?.value ?? null`)
  const dispatched = await evaluate(`(() => {
    const input = document.querySelector('#dww-path')
    input.focus()
    input.value = ''
    const event = new InputEvent('beforeinput', { inputType: 'insertText', data: '/tmp', bubbles: true, cancelable: true, composed: true })
    const notCancelled = input.dispatchEvent(event)
    return { notCancelled }
  })()`)
  await sleep(200)
  const afterBeforeinput = await evaluate(`document.querySelector('#dww-path')?.value ?? null`)
  let after = afterBeforeinput
  if (after !== '/tmp') {
    await evaluate(`(() => {
      const input = document.querySelector('#dww-path')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '/tmp')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await sleep(100)
    after = await evaluate(`document.querySelector('#dww-path')?.value ?? null`)
  }
  say('beforeinput', {
    before,
    notCancelled: dispatched?.notCancelled ?? null,
    afterBeforeinput,
    appliedByBrowser: afterBeforeinput === '/tmp',
    after,
  })

  const clicked = await evaluate(`(() => {
    const dialog = document.querySelector('[role=dialog][aria-label="添加 WSL 工作区"]')
    const button = dialog?.querySelector('.dww-check-btn')
      ?? [...(dialog?.querySelectorAll('button') ?? [])].find(node => (node.textContent || '').trim() === '检查')
    if (!button) return false
    button.click()
    return true
  })()`)
  await sleep(1_800)
  const state = await evaluate(`(() => {
    const dialog = document.querySelector('[role=dialog][aria-label="添加 WSL 工作区"]')
    return {
      text: (dialog?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 600),
      errors: [...document.querySelectorAll('.dww-error')].map(node => (node.textContent || '').trim()),
      path: dialog?.querySelector('#dww-path')?.value ?? null,
    }
  })()`)
  say('check', { clicked, after: state })
  say('error-strip', { drawn: state.errors.length > 0, text: state.errors.join(' | ') || null })
}

socket.close()