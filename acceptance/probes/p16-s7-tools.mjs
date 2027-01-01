/** L4 S7: advanced tools through GUI -> real host registry -> WSL. Search + interactive PTY. */
import { expect, emit, nonce, procToken, readBytes, wsl } from '../lib/oracle.mjs'
import { connectCdp, createAndSelectWorkspace, dismissDialogs, sendPrompt, sleep, waitForVariants } from '../lib/l4-gui.mjs'

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openedSession, waitTurn } from '../lib/l4-terminal.mjs'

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

async function queue(key, messages) {
  const r = await fetch(`${STUB}/__queue`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, messages }),
  }).then(x => x.json())
  expect(r.queued === messages.length, r, 'stub queue failed')
}

const report = { stage: 'search' }
const stub = path => fetch(STUB + path, { signal: AbortSignal.timeout(5000) }).then(r => r.json())
async function turnFor(gui, finalText, expectedTools, marker, start) {
  const { texts, reading } = await waitTurn({
    state: () => stub('/__state'),
    last: async () => (await stub('/__last_tool')).texts,
    ui: () => gui.evaluate(`document.body?.innerText || ''`),
    finalText, expectedTools, marker, sleep, start,
    progress(snapshot) {
      if (marker && process.env.DSH_DRILL_HOME) {
        writeFileSync(join(process.env.DSH_DRILL_HOME, 's7-progress.json'), snapshot)
      }
    },
  })
  if (marker) Object.assign(report, reading)
  expect(texts.length === expectedTools, report, 'unexpected tool count')
  return { texts, routing: reading.routing }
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
    await waitForVariants(gui)
    const key = 'S7SEARCH_' + token
    await queue(key, [
      callTool('grep', { pattern: token }, `s7_g_${token}`),
      callTool('glob', { pattern: 'src/*.txt' }, `s7_gl_${token}`),
      { role: 'assistant', content: 'S7_SEARCH_DONE' },
    ])
    const ws = await createAndSelectWorkspace(gui, wsUnc, wsName)
    expect(ws.selected, ws, 'S7 search workspace not selected')
    const sent = await sendPrompt(gui, 'Run the scripted S7 search check ' + key)
    expect(sent.ok, {}, 'search prompt failed')
    const { texts, routing } = await turnFor(gui, 'S7_SEARCH_DONE', 2)
    const all = texts.join('\n')
    expect(all.includes('alpha note.txt') && all.includes('中文-β.txt'),
      {}, 'grep/glob did not return the two expected UTF-8/space files')
    expect(!all.includes(gitSecret) && !all.includes(dirSecret) && !all.includes(nmSecret),
      {}, 'grep leaked .git/.hidden/node_modules content')
    return { routing, grepUtf8Space: true, globMatched: true, hiddenAndGitExcluded: true }
  } finally {
    gui.close()
    await wsl(`rm -rf '${wsLinux}'`)
  }
}

async function terminalCell() {
  report.stage = 'terminal-setup'
  const token = nonce()
  const proc = nonce()
  const wsName = `dsh-l4-s7-term-${token}`
  const wsLinux = `/tmp/${wsName}`
  const wsUnc = `\\\\wsl.localhost\\${DISTRO}\\tmp\\${wsName}`
  const outFile = `/tmp/dsh-s7-term-${token}`
  const ttyFile = `/tmp/dsh-s7-tty-${token}`
  const pidFile = outFile + '.pid'
  const setup = await wsl(`mkdir -p '${wsLinux}'`)
  expect(setup.code === 0, report, 'terminal workspace setup failed')
  const key = 'S7TERM_' + token
  await queue(key, [
    callTool('wsl_terminal', { action: 'open', cwd: wsLinux }, `s7_open_${token}`),
    callTool('wsl_terminal', {
      action: 'send',
      text: `export DSH_DRILL_TOKEN='${proc}'; printf '%s' "$DSH_DRILL_TOKEN" > '${outFile}'; tty > '${ttyFile}'; sleep 60 & printf '%s' "$!" > '${pidFile}'`,
    }, `s7_send_${token}`),
    callTool('wsl_terminal', { action: 'close' }, `s7_close_${token}`),
    { role: 'assistant', content: 'S7_TERMINAL_DONE' },
  ])
  const conn = await connectCdp(CDP, HOST_URL)
  try {
    await dismissDialogs(conn)
    await waitForVariants(conn)
    const ws = await createAndSelectWorkspace(conn, wsUnc, wsName)
    expect(ws.selected, ws, 'S7 terminal workspace not selected')
    await setRootUser(wsUnc)
    report.stage = 'terminal-submit'
    const start = Date.now()
    const sent = await sendPrompt(conn, 'Run the scripted S7 interactive terminal check ' + key)
    expect(sent.ok, report, 'terminal prompt failed')
    report.stage = 'terminal-turn'
    const read = () => readBytes(outFile).then(b => b.toString('utf8'), () => null)
    const { texts, routing } = await turnFor(conn, 'S7_TERMINAL_DONE', 3, async () => {
      // Seeing zero survivors only means something if the child was alive
      // before close. Check its exact environment without returning its PID.
      const result = await wsl([
        "set -e",
        "test -s '" + ttyFile + "'",
        "pid=$(cat '" + pidFile + "')",
        '[[ "$pid" =~ ^[1-9][0-9]*$ ]]',
        "grep -Fzxq 'DSH_DRILL_TOKEN=" + proc + "' /proc/$pid/environ",
        "exec cat '" + outFile + "'",
      ].join('\n'), 2000)
      if (result.code !== 0 || result.text !== proc) return false
      await fetch(STUB + '/__marker', {
        method: 'POST', body: JSON.stringify({ key }), signal: AbortSignal.timeout(2000),
      })
      return true
    }, start)
    const body = await read()
    report.readable = body !== null
    report.stage = 'terminal-open'
    const id = openedSession(texts[0])
    expect(id, report, 'terminal open did not succeed')
    report.stage = 'terminal-send'
    expect(!texts[1].includes('Error:'), report, 'terminal send failed')
    report.stage = 'terminal-marker'
    expect(body === proc, report, 'terminal PTY command did not write the expected nonce')
    report.stage = 'terminal-child'
    expect(report.elapsedMs.marker !== null, report, 'terminal child was never observed alive')
    report.stage = 'terminal-pty'
    const tty = await readBytes(ttyFile).then(b => b.toString('utf8').trim(), () => '')
    expect(/^\/dev\/pts\/\d+$/.test(tty), report, 'wsl_terminal ran without a Linux PTY')
    report.stage = 'terminal-close'
    expect(texts[2].split(/\r?\n/).includes('[terminal ' + id + ' closed]') && !texts[2].includes('Error:'), report, 'close action did not report a closed terminal')

    report.stage = 'terminal-survivors'
    let survivors = -1
    for (let i = 0; i < 30; i += 1) {
      survivors = (await procToken(proc)).count
      if (survivors === 0) break
      await sleep(500)
    }
    expect(survivors === 0, { survivors }, 'terminal close left a background process carrying the session token alive')
    return { routing, elapsedMs: report.elapsedMs, results: report.results, linuxPty: true, nonceLanded: true, childObserved: true, closeReported: true, tokenSurvivorsAfterClose: survivors }
  } finally {
    conn.close()
    await wsl(`pkill -f 'DSH_DRILL_TOKEN=${proc}' 2>/dev/null || true; rm -rf '${wsLinux}' '${outFile}' '${ttyFile}' '${pidFile}'`)
  }
}

async function main() {
  if (!HOST_URL) { emit('S7-TOOLS', { ok: false, skipped: true, reason: 'set DSH_DRILL_HOST_URL' }); return }
  const search = await searchCell()
  const terminal = await terminalCell()
  emit('S7-TOOLS', { ok: true, reading: { search, terminal } })
}

main().catch(error => {
  if (error.reading?.elapsedMs) Object.assign(report, error.reading)
  if (report.fault) report.stage = report.fault
  report.timeout = /timeout|timed out/i.test(error.message)
  emit('S7-TOOLS', { ok: false, error: `S7 failed at ${report.stage}`, reading: report })
})
