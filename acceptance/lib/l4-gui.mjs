/** Minimal CDP driver for the shipped web client (no Playwright dependency). */
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function connectCdp(cdp, url) {
  const targets = await fetch(`${cdp}/json/list`, { signal: AbortSignal.timeout(10_000) }).then(r => r.json())
  const origin = new URL(url).origin
  const page = targets.find(t => t.type === 'page' && t.url.startsWith(origin))
    ?? targets.find(t => t.type === 'page' && !t.url.startsWith('edge://'))
  if (!page) throw new Error(`no CDP page at ${cdp}`)
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error('CDP connect timeout')) }, 10_000)
    socket.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP connection failed')) }, { once: true })
  })
  let seq = 0
  const pending = new Map()
  socket.addEventListener('close', () => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error('CDP disconnected'))
    }
    pending.clear()
  })
  socket.addEventListener('message', event => {
    const msg = JSON.parse(event.data)
    const waiter = pending.get(msg.id)
    if (!waiter) return
    pending.delete(msg.id)
    clearTimeout(waiter.timer)
    msg.error ? waiter.reject(new Error(JSON.stringify(msg.error))) : waiter.resolve(msg.result)
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    if (socket.readyState !== WebSocket.OPEN) return reject(new Error('CDP disconnected'))
    const timer = setTimeout(() => {
      pending.delete(id)
      socket.close()
      reject(new Error(`CDP timeout: ${method}`))
    }, 30_000)
    pending.set(id, { resolve, reject, timer })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? 'evaluate failed')
    return r.result?.value
  }
  try {
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Page.navigate', { url })
  } catch (error) {
    socket.close()
    throw error
  }
  return {
    evaluate,
    async insertText(text) {
      await evaluate(`(() => {
        const ed = document.querySelector('[contenteditable][data-lexical-editor]')
          || [...document.querySelectorAll('[contenteditable][role=textbox]')][0];
        if (!ed) return false;
        ed.focus();
        const range = document.createRange(); range.selectNodeContents(ed); range.collapse(false);
        const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
        return true;
      })()`)
      await send('Input.insertText', { text })
    },
    async clickSelector(selector) {
      const rect = await evaluate(`(() => {
        const e = document.querySelector(${JSON.stringify(selector)});
        if (!e) return null;
        const r = e.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
      })()`)
      if (!rect || rect.w <= 0 || rect.h <= 0) return false
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
      return true
    },
    async doubleClickSelector(selector) {
      const rect = await evaluate(`(() => {
        const e = document.querySelector(${JSON.stringify(selector)});
        if (!e) return null;
        const r = e.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
      })()`)
      if (!rect || rect.w <= 0 || rect.h <= 0) return false
      // Real CDP mouse events at fixed coordinates: a second click still lands even
      // if the first submit removes or disables the send control.
      for (const clickCount of [1, 2]) {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount })
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount })
      }
      return true
    },
    close() { socket.close() },
    async until(expr, timeoutMs = 20000) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const val = await evaluate(expr)
        if (val) return val
        await sleep(200)
      }
      return false
    },
  }
}

export async function dismissDialogs(gui) {
  await sleep(1500) // first-run dialogs mount after the initial React render
  for (let i = 0; i < 14; i += 1) {
    // OnboardingModal (Preview Notice / API-key welcome) does not always expose role=dialog,
    // and its Continue click persists welcomeNoticeVersion asynchronously. Handle it explicitly
    // with real CDP mouse clicks, plus role=dialog/alertdialog fallbacks.
    const target = await gui.evaluate(`(() => {
      document.querySelectorAll('[data-d8-dismiss]').forEach(el => el.removeAttribute('data-d8-dismiss'));
      const visible = b => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !b.disabled };
      const labelOf = b => ((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '')).trim();
      const text = document.body?.innerText || '';
      let pick = null;
      if (/Preview Notice|预览版说明/.test(text)) {
        pick = [...document.querySelectorAll('button')].find(b => visible(b) && /^(continue|继续)$/i.test((b.innerText || '').trim()));
      } else if (/Add an API key to get started|添加一个 API Key 开始使用/.test(text)) {
        pick = [...document.querySelectorAll('button')].find(b => visible(b) && /later|稍后/i.test(labelOf(b)));
      }
      if (!pick) {
        const ds = [...document.querySelectorAll('[role=dialog],[role=alertdialog]')]
          .filter(d => !/^工作区\\s*W$/.test((d.innerText || '').trim()));
        for (const d of ds) {
          const bs = [...d.querySelectorAll('button,[role=button]')].filter(visible);
          pick = bs.find(b => /continue|close|got it|继续|关闭|明白|同意|开始|知道了|跳过|later|稍后/i.test(labelOf(b))) || bs[bs.length - 1];
          if (pick) break;
        }
      }
      if (!pick) return null;
      pick.setAttribute('data-d8-dismiss', '1');
      return (pick.innerText || pick.getAttribute('aria-label') || 'button').slice(0, 60);
    })()`)
    if (!target) return
    await gui.clickSelector('[data-d8-dismiss="1"]')
    // Give the acknowledgement settings write time to complete and re-render.
    await sleep(1000)
  }
}

// Rendering the sidebar and enabling the composer can both precede the
// host's first generation of the WSL presets. Wait for the actual outcome
// before creating the first workspace or opening the healthy D8 dialog.
export async function waitForVariants(gui) {
  const result = await gui.until(`(async () => {
    if (!document.querySelector('.dww-action')) return false
    const response = await fetch('/wsl-workspace/api', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'variantStatus', params: {} })
    })
    if (!response.ok) return { state: 'http-' + response.status }
    const { ok, value } = await response.json()
    if (!ok || !value) return { state: 'unavailable' }
    if (value.state === 'pending') return false
    return { state: value.state, produced: value.produced }
  })()`, 45000)
  if (result?.state !== 'ok' || !(result.produced > 0)) {
    throw new Error('WSL preset generation not ready: ' + (result?.state || 'timeout'))
  }
}

export async function createAndSelectWorkspace(gui, path, wsName) {
  const created = await gui.evaluate(`(async () => {
    const r = await fetch('/api/workspace/create', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: 'workspace/create', payload: { args: { request: { path: ${JSON.stringify(path)} } } } })
    });
    return { status: r.status, text: (await r.text()).slice(0, 400) };
  })()`)
  if (created.status >= 400) return { created, selected: false }
  // Start a new session inside exactly this workspace (structural aria-label, language-neutral enough).
  const clicked = await gui.until(`(() => {
    const buttons = [...document.querySelectorAll('button[aria-label]')];
    const b = buttons.find(x => x.getAttribute('aria-label').includes(${JSON.stringify(wsName)}) && /新建会话|new session/i.test(x.getAttribute('aria-label')));
    if (!b) return false;
    b.click();
    return true;
  })()`, 15000)
  if (!clicked) return { created, selected: false, reason: 'new-session button not found' }
  await dismissDialogs(gui)
  const enabled = await gui.until(`(() => {
    const ed = document.querySelector('[contenteditable][data-lexical-editor]')
      || [...document.querySelectorAll('[contenteditable][role=textbox]')][0];
    return Boolean(ed && ed.getAttribute('contenteditable') === 'true');
  })()`, 15000)
  await sleep(500)
  return { created, selected: enabled }
}

export async function sendPrompt(gui, text) {
  let last = null
  for (let i = 0; i < 4; i += 1) {
    await dismissDialogs(gui)
    await gui.insertText(text)
    await sleep(250)
    last = await gui.evaluate(`(() => {
      const ed = document.querySelector('[contenteditable][data-lexical-editor]')
        || [...document.querySelectorAll('[contenteditable][role=textbox]')][0];
      const send = [...document.querySelectorAll('button[aria-label]')]
        .find(b => /send|发送/i.test(b.getAttribute('aria-label')) && !b.disabled);
      if (!send) return { ok: false, reason: 'send control not found', composerText: ed?.innerText };
      send.click();
      return { ok: true, sendLabel: send.getAttribute('aria-label') };
    })()`)
    if (last.ok) return last
    await sleep(500)
  }
  return last
}

export async function clickCancel(gui) {
  const label = await gui.evaluate(`(() => {
    const candidates = [...document.querySelectorAll('button[aria-label],button')]
      .filter(x => !x.disabled)
      .map(x => ({ x, text: (x.getAttribute('aria-label')||'') + ' ' + (x.innerText||'') }))
      .filter(({ text }) => !/取消固定|unpin|取消置顶/i.test(text));
    const b = (candidates.find(({ text }) => /stop|停止|interrupt/i.test(text))
      ?? candidates.find(({ text }) => /cancel|取消/i.test(text)))?.x;
    if (!b) return null;
    b.setAttribute('data-d8-cancel', '1');
    return b.getAttribute('aria-label') || b.innerText;
  })()`)
  if (!label) return { ok: false }
  await gui.clickSelector('[data-d8-cancel="1"]')
  return { ok: true, label }
}
