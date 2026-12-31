/** P15 / F5,I4: 9P watch retries transient read failures and keeps observing real changes. */
import { join } from 'node:path'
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
  try {
    // An unavailable initial signature is not a baseline. A later first sample
    // would otherwise absorb the write under test without reporting a change.
    const deadline = Date.now() + 15_000
    let ready = false
    do {
      const signature = await fs.observePreview(DISTRO, file, AbortSignal.timeout(5000))
      ready = signature?.startsWith('f:') === true
      if (!ready) await sleep(250)
    } while (!ready && Date.now() < deadline)
    expect(ready, { ready }, 'running distribution did not provide a file signature')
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
    await wsl(`rm -f '${file}'`)
    await sleep(350)
    expect(observedError === null, { observedError, changes }, 'transient read was reported as a terminal error')
    const beforeRecovery = changes
    const recovery = await wsl(`printf 'v3-recovered' > '${file}'`)
    expect(recovery.code === 0, { code: recovery.code }, 'Linux-side recovery write failed')
    for (let i = 0; i < 30 && changes <= beforeRecovery; i += 1) await sleep(100)
    expect(changes > beforeRecovery && changes >= 2 && observedError === null,
      { changes, observedError }, 'watch stopped observing after a transient missing read')
  } finally {
    await close?.()
    await wsl(`rm -f '${file}'`)
  }
  return { changes, observedError: null, recovered: true }
})
