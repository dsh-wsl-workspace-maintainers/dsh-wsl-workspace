/**
 * P18 / F3,I5: repeated natural PTY exits must not leak Windows console-host handles.
 *
 * The oracle is the OS process table, not `pty.onExit`: dsh-subprocess-local's own
 * Windows teardown verifies termination through the process table because an externally
 * killed shell may never fire a PTY exit notification. node-pty #965 describes the
 * leak this probe watches for: ClosePseudoConsole is not called on a natural exit,
 * leaving one headless conhost / OpenConsole process per terminal.
 */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { expect, DISTRO, nonce, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const ROUNDS = Number(process.env.DSH_PTY_HANDLE_ROUNDS ?? 6)
const LEAK_SHAPE = /--headless|OpenConsole\.exe|wsl-relay\.js/i

function loadPty() {
  const candidates = [
    process.env.DSH_NODE_PTY_PATH,
    join(ROOT, 'ci', 'deps', 'node_modules', 'node-pty'),
    join(ROOT, 'node_modules', 'node-pty'),
  ].filter(Boolean)
  for (const dir of candidates) {
    if (existsSync(join(dir, 'lib', 'index.js'))) return createRequire(import.meta.url)(dir)
  }
  throw new Error(`node-pty not found in ${candidates.join(', ')}`)
}

/** Independent OS process-table reading: Win32_Process via PowerShell, JSON rows. */
function processSnapshot() {
  return new Promise((resolve, reject) => {
    const ps = 'Get-CimInstance Win32_Process -Filter '
      + '"Name=\'conhost.exe\' OR Name=\'node.exe\' OR Name=\'OpenConsole.exe\'" '
      + '| Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress'
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const out = []
    const err = []
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('error', reject)
    child.on('close', code => {
      const text = Buffer.concat(out).toString('utf8').trim()
      if (code !== 0 || text === '') {
        reject(new Error(`processSnapshot failed (rc ${code}): ${Buffer.concat(err).toString('utf8').slice(0, 300)}`))
        return
      }
      let rows
      try { rows = JSON.parse(text) } catch (error) {
        reject(new Error(`processSnapshot unparseable: ${error.message}; head=${text.slice(0, 200)}`))
        return
      }
      resolve((Array.isArray(rows) ? rows : [rows]).map(row => ({
        pid: Number(row.ProcessId),
        name: String(row.Name),
        commandLine: String(row.CommandLine ?? ''),
      })))
    })
  })
}

function leakedAfter(baseline, current) {
  const known = new Set(baseline.map(entry => entry.pid))
  return current.filter(entry => !known.has(entry.pid) && LEAK_SHAPE.test(entry.commandLine))
}

await runProbe('P18-WIN32-HANDLES', async () => {
  expect(process.platform === 'win32', { platform: process.platform }, 'P18 reads the Windows process table')
  const pty = loadPty()
  const relay = join(ROOT, 'lib', 'wsl-relay.js')
  const token = nonce()
  const linuxDir = `/tmp/dsh-handles-${token}`
  const unc = `\\\\wsl.localhost\\${DISTRO}\\tmp\\dsh-handles-${token}`
  await wsl(`mkdir -p '${linuxDir}'`)

  const env = {
    PATH: 'C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem',
    SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', USERPROFILE: process.env.USERPROFILE ?? '',
    TEMP: process.env.TEMP ?? '', TMP: process.env.TMP ?? '', COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
    TERM: 'xterm-256color', DSH_SHELL: '1', DSH_SESSION_ID: `handles-${token}`,
    DSH_WSL_USER: process.env.DSH_PTY_USER ?? 'root',
    PS1: 'dsh> ', PROMPT_COMMAND: `printf "\\033]133;D;%s\\007" "$?"; PS1='dsh> '`,
  }

  const baseline = await processSnapshot()
  const terminals = []
  let naturalExits = 0
  try {
    for (let round = 0; round < ROUNDS; round += 1) {
      const chunks = []
      const terminal = pty.spawn(process.execPath, [relay], {
        name: 'xterm-256color', cols: 80, rows: 24, cwd: unc, env,
      })
      terminals.push(terminal)
      terminal.onData(data => chunks.push(String(data)))
      const exited = new Promise(resolve => terminal.onExit(resolve))
      const text = () => chunks.join('')
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline && !text().includes('dsh> ')) await sleep(100)
      expect(text().includes('dsh> '),
        { round, tail: text().slice(-300) }, `relay did not reach the controlled prompt in round ${round}`)
      // Natural exit only: calling terminal.kill() here would bypass the leak path.
      terminal.write('exit\r')
      const event = await Promise.race([exited, sleep(8_000).then(() => null)])
      expect(event !== null, { round, tail: text().slice(-200) }, `relay did not exit naturally in round ${round}`)
      naturalExits += 1
    }

    await sleep(500)
    let leaked = leakedAfter(baseline, await processSnapshot())
    if (leaked.length > 0) {
      // ClosePseudoConsole can settle asynchronously just after onExit; re-read once.
      await sleep(1_000)
      leaked = leakedAfter(baseline, await processSnapshot())
    }
    expect(leaked.length === 0,
      { rounds: ROUNDS, naturalExits, leaked, baselineCount: baseline.length },
      `Windows console-host handles leaked after ${ROUNDS} natural PTY exits: ${JSON.stringify(leaked)}`)
    return { rounds: ROUNDS, naturalExits, leaked: 0, baselineCount: baseline.length }
  } finally {
    for (const terminal of terminals) {
      try { terminal.kill() } catch { /* already exited */ }
    }
    try {
      // spawnSync: runProbe's finally calls process.exit(), so an async taskkill would be cut off.
      const survivors = leakedAfter(baseline, await processSnapshot())
      for (const entry of survivors) {
        spawnSync('taskkill.exe', ['/PID', String(entry.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      }
    } catch { /* best-effort cleanup */ }
    await wsl(`rm -rf '${linuxDir}'`)
  }
})
