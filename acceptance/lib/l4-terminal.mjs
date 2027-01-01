// Observe the scripted tool boundary. Never store the terminal text or the call ID.
// "Readable" is the first successful open response seen by the model, not a kernel timestamp.
export function observeTerminal(clock, message, tools, now = Date.now()) {
  const call = message?.tool_calls?.[0]
  if (call?.function?.name !== 'wsl_terminal') return
  if (call.id?.startsWith('s7_open_')) clock.open ??= now
  if (clock.open == null) return
  if (call.id?.startsWith('s7_send_')) {
    if (tools.some(text => /\[terminal [^\]\n]+ is open\b/.test(text))) clock.readable ??= now
    clock.send ??= now
  }
}

// A send without a session can implicitly spawn a second PTY. Only the
// original open receipt may authorize the scripted send and close.
export function openedSession(text) {
  if (typeof text !== 'string' || text.includes('Error:')) return
  const receipts = [...text.matchAll(/^\[terminal ([^\]\s]+) is open\b/gm)]
  if (receipts.length === 1) return receipts[0][1]
}

// The host appends user-role context (including the first-step clock)
// after the human message. Skip only complete host reminder blocks.
// A newer ordinary prompt, even an unsupported payload, ends the scope.
function promptIndex(messages, key) {
  let reminders = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const { role, content } = messages[i]
    if (role !== 'user') continue
    const parts = Array.isArray(content) ? content.map(p =>
      !p?.type || p.type === 'text' ? p?.text : undefined) : [content]
    if (!parts.length || parts.some(p => typeof p !== 'string')) break
    if (parts.every(p => /^<system-reminder>(?:(?!<\/system-reminder>)[\s\S])*<\/system-reminder>$/.test(p.trim()))) {
      reminders = true
      continue
    }
    if (parts.some(p => p.trim().split(/\s+/).at(-1) === key)) return { index: i, reminders }
    break
  }
}

// The GUI also sends title requests and late turns from previous workspaces.
// Only a request carrying this prompt and the exact ordered reply prefix can
// consume a step. Never reissue a non-idempotent send on a repeated request.
export function scriptedTurn(key, steps) {
  const ids = steps.slice(0, -1).map(step => step.tool_calls[0].id)
  let marker, session
  const ready = new Promise(resolve => { marker = resolve })
  const routing = { titles: 0, unmatched: 0, matched: 0, withReminder: 0 }
  const state = { queued: steps.length, texts: [], terminal: {}, routing }
  const ignored = { role: 'assistant', content: 'L4 session' }
  return {
    state,
    mark(value) { if (value === key) marker() },
    async reply({ messages = [], tools }, title) {
      if (title) { routing.titles++; return ignored }
      const prompt = promptIndex(messages, key)
      if (!prompt) { routing.unmatched++; return ignored }
      routing.matched++
      if (prompt.reminders) routing.withReminder++
      const replies = messages.slice(prompt.index + 1).filter(m => m.role === 'tool')
      const i = steps.length - state.queued
      if (state.terminal.fault || !state.queued) return ignored
      if (replies.length !== i || replies.some((r, j) => r.tool_call_id !== ids[j])) {
        state.terminal.fault = 'call-order'
        return ignored
      }
      state.texts = replies.map(r => String(r.content ?? ''))
      const message = steps[i]
      const call = message.tool_calls?.[0]
      if (call && (!Array.isArray(tools) || !tools.some(t => t.function?.name === call.function.name))) {
        state.terminal.fault = 'tool-unavailable'
        return ignored
      }
      if (call?.function.name === 'wsl_terminal' && i > 0) {
        const id = openedSession(state.texts[0])
        if (!id || (session && session !== id)) {
          state.terminal.fault = session ? 'call-order' : 'terminal-open'
          return ignored
        }
        session = id
        const args = JSON.parse(call.function.arguments)
        call.function.arguments = JSON.stringify({ ...args, session })
      }
      state.queued--
      observeTerminal(state.terminal, message, state.texts)
      // Inferred idle is not proof of execution. Give the independent guest
      // observer a bounded chance to see the command before asking for close.
      if (call?.id.startsWith('s7_close_') && !state.texts.at(-1).includes('Error:')) {
        let timer
        await Promise.race([ready, new Promise(resolve => { timer = setTimeout(resolve, 6000) })])
        clearTimeout(timer)
      }
      return message
    },
  }
}

export function classifyTerminal(text) {
  if (text.includes('PTY shell exited during startup')) return 'startup-exit'
  if (text.includes('startup timeout')) return 'startup-timeout'
  if (text.includes('no terminal is open')) return 'not-open'
  if (/unknown tool ["']?wsl_terminal/i.test(text)) return 'tool-unavailable'
  if (/no terminal service/.test(text)) return 'service-unavailable'
  if (/no PTY backend registered/.test(text)) return 'backend-unavailable'
  if (/owning agent session|missing live terminal owner|not the registered PTY owner|owner is no longer live/.test(text)) return 'owner-unavailable'
  if (/owner distribution|another distribution|workspace names no distribution/.test(text)) return 'workspace'
  if (/no owned terminal|terminals are open and none was named/.test(text)) return 'session-mismatch'
  if (/wsl_terminal: terminal .* has exited/.test(text)) return 'session-exited'
  if (/tool call aborted/.test(text)) return 'aborted'
  if (/Error:.*(?:timed out|timeout)/i.test(text)) return 'tool-timeout'
  if (text.includes('Error:')) return 'error'
  if (text.includes('[nothing was written for')) return 'inferred-idle'
  if (text.includes('[the door stopped waiting')) return 'send-timeout'
  if (text.includes('closed')) return 'closed'
  return 'response'
}

// Poll independently of UI completion so a missing UI receipt does not erase a
// successfully executed command. The final nonce, tty and cleanup assertions
// still run separately against the guest.
export async function waitTurn({ state, ui, last, marker, finalText, expectedTools, sleep,
  now = Date.now, start = now(), progress = () => {} }) {
  const elapsed = { open: null, readable: null, send: null, marker: null, ui: null }
  const reading = { elapsedMs: elapsed, results: [] }
  const deadline = now() + 90_000
  let pending, previous
  try {
    for (let i = 0; i < 180 && now() < deadline; i++) {
      const status = await state()
      if (status.routing) {
        // Report counters only, including on a timeout before the first tool.
        reading.routing = {}
        for (const k of ['titles', 'unmatched', 'matched', 'withReminder', 'queued']) {
          const count = k === 'queued' ? status.queued : status.routing[k]
          if (Number.isSafeInteger(count) && count >= 0) reading.routing[k] = count
        }
      }
      for (const key of ['open', 'readable', 'send']) {
        const at = status.terminal?.[key]
        if (Number.isSafeInteger(at) && at >= start && at <= now()) elapsed[key] ??= at - start
      }
      if (marker && elapsed.send !== null && elapsed.marker === null && !pending) {
        pending = marker().then(match => { if (match) elapsed.marker = now() - start }, () => {})
          .finally(() => { pending = undefined })
      }
      if (status.toolResults > reading.results.length) {
        reading.results = (await last()).slice(0, expectedTools).map(classifyTerminal)
      }
      if (['tool-unavailable', 'call-order', 'terminal-open'].includes(status.terminal?.fault)) {
        reading.fault = status.terminal.fault
        throw Error('scripted tool request rejected')
      }
      const signal = (await ui()).includes(finalText)
      if (signal) elapsed.ui ??= now() - start
      const snapshot = JSON.stringify(elapsed)
      if (snapshot !== previous) {
        progress(snapshot)
        previous = snapshot
      }
      if (status.queued === 0 && status.toolResults >= expectedTools && signal) {
        const texts = await last()
        reading.results = texts.map(classifyTerminal)
        await pending
        return { texts, reading }
      }
      await sleep(500)
    }
    throw Error('turn timeout')
  } catch (error) {
    await pending
    throw Object.assign(Error(/timeout|timed out/i.test(error.message) ? 'turn timeout' : 'turn observation failed'), { reading })
  }
}
