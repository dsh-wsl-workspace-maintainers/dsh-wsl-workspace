/** P15 / F5,I4: an active guest keeps reporting changes after a transient miss. */
import { spawn } from 'node:child_process'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { once } from 'node:events'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, nonce, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { fileUrl } from '../lib/subject.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

await runProbe('P15-WATCH', async () => {
  const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'
  const { Context } = await import(fileUrl(join(ROOT, 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js')))
  const { WslFileSystem } = await import(fileUrl(join(ROOT, 'lib', 'fs.js')))
  const ctx = new Context()
  await ctx.plugin(WslFileSystem, { distro: DISTRO, watchPollMs: 100 })
  const fs = ctx.fs
  const token = nonce()
  const file = `/tmp/dsh-drill-p15-${token}`
  const unc = `\\\\wsl.localhost\\${DISTRO}\\tmp`
  const initial = await wsl(`printf 'v1' > '${file}'`)
  expect(initial.code === 0, { code: initial.code }, 'watch fixture creation failed')

  let changes = 0
  let observedError = null
  let close
  // A detached nohup process from another workflow step is not proof the
  // guest is active. Keep a foreground reader alive for exactly this test.
  const holder = spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-c', 'echo ready; read -r -t 90'], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines = createInterface({ input: holder.stdout })
  const ended = new Promise(resolve => holder.once('close', resolve))
  holder.on('error', () => lines.close())
  holder.stdin.on('error', () => {})
  let observerExit = null
  const observe = ({ process: child }) => {
    // The diagnostics channel fires before Node assigns spawnfile.
    child.once('spawn', () => {
      if (/[\\/]observe\.exe$/i.test(child.spawnfile)) child.once('exit', code => { observerExit = code })
    })
  }
  subscribe('child_process', observe)
  try {
    const [greeting] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) })
    expect(greeting === 'ready', {}, 'watch guest did not become active')
    // An unavailable initial signature is not a baseline. A later first sample
    // would otherwise absorb the write under test without reporting a change.
    const deadline = Date.now() + 15_000
    let ready = false
    do {
      const signature = await fs.observePreview(DISTRO, file, AbortSignal.timeout(5000))
      ready = signature?.startsWith('f:') === true
      if (!ready) await sleep(250)
    } while (!ready && Date.now() < deadline)
    expect(ready, { ready, active: holder.exitCode === null, observerExit }, 'running distribution did not provide a file signature')
    close = await fs.watch(
      await fs.resolve(file, { cwd: unc }),
      error => { if (error) observedError = String(error); else changes += 1 },
      new AbortController().signal,
    )
    const update = await wsl(`printf 'v2' > '${file}'`)
    expect(update.code === 0, { code: update.code }, 'first Linux-side write failed')
    for (let i = 0; i < 20 && changes < 1; i += 1) await sleep(100)
    expect(changes >= 1, { changes, observedError }, 'first Linux-side write was not observed')

    // Transient disappearance: signature read misses the target; the watch must
    // survive it and still report the next real change after recovery (#150 class).
    const remove = await wsl(`rm -f '${file}'`)
    expect(remove.code === 0, { code: remove.code }, 'transient removal failed')
    for (let i = 0; i < 30 && changes < 2; i += 1) await sleep(100)
    expect(changes >= 2, { changes }, 'missing file was not observed before recovery')
    expect(observedError === null, { observedError, changes }, 'transient read was reported as a terminal error')
    const beforeRecovery = changes
    const recovery = await wsl(`printf 'v3-recovered' > '${file}'`)
    expect(recovery.code === 0, { code: recovery.code }, 'Linux-side recovery write failed')
    for (let i = 0; i < 30 && changes <= beforeRecovery; i += 1) await sleep(100)
    expect(changes > beforeRecovery && changes >= 2 && observedError === null,
      { changes, observedError }, 'watch stopped observing after a transient missing read')
    expect(holder.exitCode === null, {}, 'watch guest exited early')
  } finally {
    unsubscribe('child_process', observe)
    lines.close()
    holder.stdin.end('\n')
    const timer = setTimeout(() => holder.kill(), 3000)
    await ended.finally(() => clearTimeout(timer))
    await close?.()
    await wsl(`rm -f '${file}'`)
  }
  return { changes, observedError: null, recovered: true }
})
