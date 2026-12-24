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
  await wsl(`printf 'v1' > '${file}'`)

  let changes = 0
  let observedError = null
  const close = await fs.watch(
    await fs.resolve(file, { cwd: unc }),
    error => { if (error) observedError = String(error); else changes += 1 },
    new AbortController().signal,
  )
  try {
    await wsl(`printf 'v2' > '${file}'`)
    for (let i = 0; i < 20 && changes < 1; i += 1) await sleep(100)
    expect(changes >= 1, { changes, observedError }, 'first Linux-side write was not observed')

    // Transient disappearance: signature read misses the target; the watch must
    // survive it and still report the next real change after recovery (#150 class).
    await wsl(`rm -f '${file}'`)
    await sleep(350)
    expect(observedError === null, { observedError, changes }, 'transient read was reported as a terminal error')
    await wsl(`printf 'v3-recovered' > '${file}'`)
    for (let i = 0; i < 30 && changes < 2; i += 1) await sleep(100)
    expect(changes >= 2 && observedError === null,
      { changes, observedError }, 'watch stopped observing after a transient missing read')
  } finally {
    await close()
    await wsl(`rm -f '${file}'`)
  }
  return { changes, observedError: null, recovered: true }
})
