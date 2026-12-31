/** L4 S7: advanced tools through GUI -> real host registry -> WSL. Search + interactive PTY. */
import { expect, emit, nonce, procToken, readBytes, wsl } from '../lib/oracle.mjs'
import { connectCdp, createAndSelectWorkspace, dismissDialogs, sendPrompt, sleep } from '../lib/l4-gui.mjs'

const HOST_URL = process.env.DSH_DRILL_HOST_URL
const CDP = process.env.DSH_DRILL_CDP ?? 'http://127.0.0.1:9241'
const STUB = process.env.DSH_DRILL_STUB_URL ?? 'http://127.0.0.1:4455'
const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

const callTool = (name, args, id) => ({
  role: 'assistant', content: null,
  tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
})

async function loginCookie() {
  const r = await fetch(HOST_URL, { redirect: 'manual' })
  return r.headers.get('set-cookie')?.split(';')[0] ?? ''
}

async function setRootUser(wsUnc) {
  const cookie = await loginCookie()
  const r = await fetch(`${new URL(HOST_URL).origin}/wsl-workspace/api`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ method: 'setUser', params: { path: wsUnc, username: 'root' } }),
  })
  const body = await r.json()
  expect(body.ok === true, body, 'setUser(root) failed for test workspace')
}

async function queue(messages) {
  const r = await fetch(`${STUB}/__queue`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages }),
  }).then(x => x.json())
  expect(r.queued === messages.length, r, 'stub queue failed')
}

async function waitTurn(gui, finalText, expectedTools) {
  let ui = ''
  let state = null
  for (let i = 0; i < 180; i += 1) {
    state = await fetch(`${STUB}/__state`).then(r => r.json())
    ui = await gui.evaluate(`document.body?.innerText || ''`)
    if (state.queued === 0 && state.toolResults >= expectedTools && ui.includes(finalText)) {
      const last = await fetch(`${STUB}/__last_tool`).then(r => r.json())
      return { texts: last.texts, uiSignal: true }
    }
    await sleep(500)
  }
  expect(false, { state, uiTail: ui.slice(-400) }, `GUI turn ${finalText} did not finish with ${expectedTools} tool results`)
}

async function searchCell() {
  const token = nonce()
  const gitSecret = `GHIDDEN_${token}`
  const dirSecret = `DHIDDEN_${token}`
  const nmSecret = `NHIDDEN_${token}`
  const wsName = `dsh-l4-s7-search-${token}`
  const wsLinux = `/tmp/${wsName}`
  const wsUnc = `\\\\wsl.localhost\\${DISTRO}\\tmp\\${wsName}`
  await wsl([
    `mkdir -p '${wsLinux}/src' '${wsLinux}/.git' '${wsLinux}/.hidden' '${wsLinux}/node_modules/pkg'`,
    `printf '%s\\n' 'first ${token}' > '${wsLinux}/src/alpha note.txt'`,
    `printf '%s\\n' '中文 ${token} beta' > '${wsLinux}/src/中文-β.txt'`,
    `printf '%s\\n' '${gitSecret}' > '${wsLinux}/.git/config'`,
    `printf '%s\\n' '${dirSecret}' > '${wsLinux}/.hidden/secret.txt'`,
    `printf '%s\\n' '${nmSecret}' > '${wsLinux}/node_modules/pkg/ignore.txt'`,
  ].join('\n'))
  const gui = await connectCdp(CDP, HOST_URL)
  try {
    await dismissDialogs(gui)
    await queue([
      callTool('grep', { pattern: token }, `s7_g_${token}`),
      callTool('glob', { pattern: 'src/*.txt' }, `s7_gl_${token}`),
      { role: 'assistant', content: 'S7_SEARCH_DONE' },
    ])
    const ws = await createAndSelectWorkspace(gui, wsUnc, wsName)
    expect(ws.selected, ws, 'S7 search workspace not selected')
    await sendPrompt(gui, 'Run the scripted S7 search check')
    const turn = await waitTurn(gui, 'S7_SEARCH_DONE', 2)
    const all = turn.texts.join('\n')
    expect(all.includes('alpha note.txt') && all.includes('中文-β.txt'),
      { toolTexts: turn.texts.map(t => t.slice(0, 600)) }, 'grep/glob did not return the two expected UTF-8/space files')
    expect(!all.includes(gitSecret) && !all.includes(dirSecret) && !all.includes(nmSecret),
      { leaked: [gitSecret, dirSecret, nmSecret].filter(s => all.includes(s)) }, 'grep leaked .git/.hidden/node_modules content')
    return { grepUtf8Space: true, globMatched: true, hiddenAndGitExcluded: true }
  } finally {
    gui.close()
    await wsl(`rm -rf '${wsLinux}'`)
  }
}

async function terminalCell(gui) {
  const token = nonce()
  const proc = nonce()
  const wsName = `dsh-l4-s7-term-${token}`
  const wsLinux = `/tmp/${wsName}`
  const wsUnc = `\\\\wsl.localhost\\${DISTRO}\\tmp\\${wsName}`
  const outFile = `/tmp/dsh-s7-term-${token}`
  const ttyFile = `/tmp/dsh-s7-tty-${token}`
  await wsl(`mkdir -p '${wsLinux}'`)
  await queue([
    callTool('wsl_terminal', { action: 'open', cwd: wsLinux }, `s7_open_${token}`),
    callTool('wsl_terminal', {
      action: 'send',
      text: `export DSH_DRILL_TOKEN='${proc}'; printf '%s' "$DSH_DRILL_TOKEN" > '${outFile}'; tty > '${ttyFile}'; sleep 60 &`,
    }, `s7_send_${token}`),
    callTool('wsl_terminal', { action: 'close' }, `s7_close_${token}`),
    { role: 'assistant', content: 'S7_TERMINAL_DONE' },
  ])
  const conn = await connectCdp(CDP, HOST_URL)
  try {
    await dismissDialogs(conn)
    const ws = await createAndSelectWorkspace(conn, wsUnc, wsName)
    expect(ws.selected, ws, 'S7 terminal workspace not selected')
    await setRootUser(wsUnc)
    await sendPrompt(conn, 'Run the scripted S7 interactive terminal check')
    const turn = await waitTurn(conn, 'S7_TERMINAL_DONE', 3)
    // Include the failed phase even when the side-channel file was never created.
    // Keep terminal contents, environment and user paths out of the report.
    const results = turn.texts.map(text =>
      text.includes('PTY shell exited during startup') ? 'startup-exit'
        : text.includes('startup timeout') ? 'startup-timeout'
          : text.includes('no terminal is open') ? 'not-open'
            : text.includes('closed') ? 'closed' : text.includes('Error:') ? 'error' : 'response')
    const body = await readBytes(outFile).then(b => b.toString('utf8'), () => null)
    expect(body === proc, { results, readable: body !== null }, 'terminal PTY command did not write the expected nonce')
    const tty = await readBytes(ttyFile).then(b => b.toString('utf8').trim(), () => '')
    expect(/^\/dev\/pts\/\d+$/.test(tty), { results }, 'wsl_terminal ran without a Linux PTY')
    expect(turn.texts.join('\n').includes('closed'), { results }, 'close action did not report a closed terminal')

    let survivors = -1
    for (let i = 0; i < 30; i += 1) {
      survivors = (await procToken(proc)).count
      if (survivors === 0) break
      await sleep(500)
    }
    expect(survivors === 0, { survivors }, 'terminal close left a background process carrying the session token alive')
    return { linuxPty: tty, nonceLanded: true, closeReported: true, tokenSurvivorsAfterClose: survivors }
  } finally {
    conn.close()
    await wsl(`pkill -f 'DSH_DRILL_TOKEN=${proc}' 2>/dev/null || true; rm -rf '${wsLinux}' '${outFile}' '${ttyFile}'`)
  }
}

async function main() {
  if (!HOST_URL) { emit('S7-TOOLS', { ok: false, skipped: true, reason: 'set DSH_DRILL_HOST_URL' }); return }
  const search = await searchCell()
  const terminal = await terminalCell()
  emit('S7-TOOLS', { ok: true, reading: { search, terminal } })
}

main().catch(error => emit('S7-TOOLS', { ok: false, error: error.message, reading: error.reading ?? null }))
