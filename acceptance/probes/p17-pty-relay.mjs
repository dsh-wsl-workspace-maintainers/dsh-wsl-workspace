/** L2 / F3,I1,I2,I5: real ConPTY -> shipped relay -> WSL interactive bash. */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, DISTRO, nonce, readBytes, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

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

const strip = text => text
  .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
  .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
  .replace(/\r/g, '')

await runProbe('P17-PTY-RELAY', async () => {
  const pty = loadPty()
  const token = nonce()
  const stateToken = nonce()
  const secretToken = nonce()
  const linuxDir = `/tmp/dsh-pty-${token}`
  const unc = `\\\\wsl.localhost\\${DISTRO}\\tmp\\dsh-pty-${token}`
  const relay = join(ROOT, 'lib', 'wsl-relay.js')
  await wsl(`mkdir -p '${linuxDir}'`)

  const chunks = []
  let exited = null
  const env = {
    PATH: 'C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem',
    SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', USERPROFILE: process.env.USERPROFILE ?? '',
    TEMP: process.env.TEMP ?? '', TMP: process.env.TMP ?? '', COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
    TERM: 'xterm-256color', DSH_SHELL: '1', DSH_SESSION_ID: `pty-${token}`,
    DSH_WSL_USER: process.env.DSH_PTY_USER ?? 'root',
    PS1: 'dsh> ', PROMPT_COMMAND: `printf "\\033]133;D;%s\\007" "$?"; PS1='dsh> '`,
  }
  const terminal = pty.spawn(process.execPath, [relay], {
    name: 'xterm-256color', cols: 180, rows: 30, cwd: unc, env,
  })
  terminal.onData(data => chunks.push(String(data)))
  const done = new Promise(resolve => terminal.onExit(event => { exited = event; resolve(event) }))

  const text = () => strip(chunks.join(''))
  const until = async (predicate, ms, label) => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      if (predicate()) return
      await sleep(100)
    }
    expect(false, { cleanTail: strip(text()).slice(-800), exited }, `ConPTY timeout: ${label}`)
  }
  const send = async (command, tag, tokenArg, ms = 15_000) => {
    const offset = text().length
    const marker = `__PTY_${tag}_${tokenArg}__`
    terminal.write(`${command}; printf '__PTY_%s_%s__\\n' ${tag} ${tokenArg}\r`)
    await until(() => text().slice(offset).includes(marker), ms, `${tag} completion marker`)
    return text().slice(offset)
  }

  try {
    await until(() => chunks.join('').includes(']133;D;') && text().includes('dsh> '), 20_000, 'readiness OSC + controlled prompt')
    await send(`export PTY_STATE='${stateToken}'; tty > '${linuxDir}/tty'; if [ -t 0 ]; then echo yes > '${linuxDir}/isatty'; else echo no > '${linuxDir}/isatty'; fi; pwd -P > '${linuxDir}/pwd'`, 'ONE', token)
    const ttyText = (await readBytes(`${linuxDir}/tty`)).toString('utf8').trim()
    const pwdText = (await readBytes(`${linuxDir}/pwd`)).toString('utf8').trim()
    const isatty = (await readBytes(`${linuxDir}/isatty`)).toString('utf8').trim()
    // WSL2 names PTYs /dev/pts/N; WSL1 under ConPTY can report /dev/ttyN. Both are terminal
    // devices; pipes report "not a tty" and fail [ -t 0 ] regardless of naming convention.
    expect(isatty === 'yes' && /^\/dev\/(?:pts\/\d+|tty\d+)$/.test(ttyText),
      { ttyText, isatty, tail: text().slice(-500) }, 'PTY child stdin is not a real terminal device')
    expect(pwdText === linuxDir, { pwdText, linuxDir }, 'relay lost the session workspace cwd')

    // Prompt built with octal escapes so "Secret:" is absent from the echoed command line.
    const promptOffset = text().length
    const right2 = nonce()
    const expected2 = `__PTY_TWO_${right2}__`
    terminal.write(`printf -v Q '\\123ecret:'; read -p "$Q" -s PW; printf '%s|%s' "$PW" "$PTY_STATE" > '${linuxDir}/secret'; printf '__PTY_%s_%s__\\n' TWO ${right2}\r`)
    await until(() => text().slice(promptOffset).includes('Secret:'), 10_000, 'read -s prompt')
    const secretWindowStart = text().length
    terminal.write(`${secretToken}\r`)
    await until(() => text().slice(secretWindowStart).includes(expected2), 10_000, 'password read completion')
    const windowRaw = text().slice(promptOffset)
    const secretBytes = (await readBytes(`${linuxDir}/secret`)).toString('utf8')
    expect(secretBytes === `${secretToken}|${stateToken}`, { match: secretBytes === `${secretToken}|${stateToken}` }, 'secret bytes or exported shell state did not reach WSL')
    expect(!windowRaw.includes(secretToken), { echoed: windowRaw.includes(secretToken) }, 'read -s password was echoed on the PTY wire')

    terminal.write('exit\r')
    await Promise.race([done, sleep(8_000).then(() => null)])
    expect(exited !== null, { exited, tail: text().slice(-200) }, 'shell/relay did not exit cleanly after exit')
    return { oscReady: true, tty: ttyText, cwdPreserved: pwdText === linuxDir, statePersisted: true, passwordNoEcho: true, cleanExit: true }
  } finally {
    try { terminal.kill() } catch {}
    await wsl(`rm -rf '${linuxDir}'`)
  }
})
