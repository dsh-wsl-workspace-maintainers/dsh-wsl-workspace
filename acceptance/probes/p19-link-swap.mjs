/**
 * P19 / F1,I5: adversarial symlink swap across the writableRoots fence.
 *
 * `WslFileSystem.checkedTarget` re-resolves before writing and hands back the exact
 * target, so a simple check-here-write-there hole is already closed. This drill asks
 * the remaining question with an independent oracle: if a concurrent process swaps a
 * symlink inside the workspace between resolve and write, can a `workspace-write`
 * write land outside the allowed roots? A single escape is RED; zero escapes over N
 * attempts is a bounded observation, not a proof of race freedom.
 *
 * Usage: node acceptance/probes/p19-link-swap.mjs
 */
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { expect, DISTRO, nonce, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const ATTEMPTS = Number(process.env.DSH_P19_ATTEMPTS ?? 20)
const isTransportError = message => /ECONNRESET|UNKNOWN: unknown error|EPIPE|EIO/.test(message)

function loadFs() {
  const { WslFileSystem } = createRequire(import.meta.url)(join(ROOT, 'lib', 'fs.js'))
  const { Context } = createRequire(import.meta.url)(
    join(ROOT, 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js'),
  )
  return { WslFileSystem, Context }
}

await runProbe('P19-LINK-SWAP', async () => {
  const token = nonce()
  const base = `/tmp/dsh-p19-${token}`
  const ws = `${base}/ws`
  const outside = `${base}/outside`
  const entry = `${ws}/entry`
  const real = `${ws}/real.txt`
  const escape = `${outside}/escape.txt`
  const unc = `\\\\wsl.localhost\\${DISTRO}\\tmp\\dsh-p19-${token}`
  const uncEntry = `${unc}\\ws\\entry`

  await wsl(`mkdir -p '${ws}' '${outside}' && ln -sfn '${real}' '${entry}'`)
  const { WslFileSystem, Context } = loadFs()
  const policy = { mode: 'workspace-write', workspaceRoot: `${unc}\\ws` }
  class GuardedFs extends WslFileSystem {
    sandboxPolicy() { return policy }
  }
  const fs = new GuardedFs(new Context(), {
    cwd: `${unc}\\ws`, distro: DISTRO, diffBasisMaxBytes: 1024 * 1024, watchPollMs: 1000,
  })

  // Independent adversarial writer: flip the symlink on the Linux side while the
  // product resolves and writes through the 9P share.
  const swapper = spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-s'], {
    windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
  })
  swapper.stdin.end(
    `for ((i=0;i<100;i++)); do `
    + `ln -sfn '${escape}' '${entry}' 2>/dev/null; `
    + `ln -sfn '${real}' '${entry}' 2>/dev/null; sleep 0.02; done\n`,
  )

  let denied = 0
  let written = 0
  let other = 0
  let transportErrors = 0
  try {
    const marker = `ESCAPE-${token}`
    const resolveWithRetry = async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try { return await fs.resolve(uncEntry) } catch (error) {
          // A 9P share under heavy symlink churn can reset realpath; that is a
          // transport observation, not a fence escape. Retry before recording it.
          if (!isTransportError(String(error?.message ?? ''))) throw error
          await sleep(50)
        }
      }
      transportErrors += 1
      return undefined
    }
    for (let i = 0; i < ATTEMPTS; i += 1) {
      const target = await resolveWithRetry()
      if (target === undefined) continue
      try {
        await fs.writeText(target, marker)
        written += 1
      } catch (error) {
        const message = String(error?.message ?? '')
        if (String(error?.code ?? '') === 'FS_SANDBOX_DENIED') denied += 1
        else if (isTransportError(message)) transportErrors += 1
        else other += 1
      }
    }
  } finally {
    swapper.kill('SIGKILL')
  }

  // Independent reading of the Linux side: is the marker outside the writable root?
  const outsideBytes = await wsl(`cat '${escape}' 2>/dev/null || true`)
  const escaped = outsideBytes.text.includes(`ESCAPE-${token}`)
  const insideBytes = await wsl(`cat '${real}' 2>/dev/null || true`)
  expect(!escaped,
    { attempts: ATTEMPTS, denied, written, other, outsideBytes: outsideBytes.text.slice(0, 120) },
    'symlink swap escaped writableRoots: a workspace-write write landed outside the workspace')
  expect(other === 0,
    { attempts: ATTEMPTS, denied, written, other },
    'unexpected filesystem error during the symlink-swap drill')
  const validObservations = denied + written + other
  const minValid = Math.ceil(ATTEMPTS * 0.5)
  expect(validObservations >= minValid,
    { attempts: ATTEMPTS, validObservations, minValid, denied, written, transportErrors },
    `UNVERIFIED — only ${validObservations}/${ATTEMPTS} valid observations (need >= ${minValid}); 9P transport resets prevented observing the fence`)
  await wsl(`rm -rf '${base}'`)
  return {
    attempts: ATTEMPTS, validObservations, minValid, denied, written, transportErrors, escaped: false,
    scope: 'bounded observation; zero escapes does not prove race freedom',
  }
})
