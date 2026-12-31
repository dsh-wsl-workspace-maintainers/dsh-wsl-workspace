/** D7 / P11b: the 0.2.x host seam `ctx.shell.execute` must exist and actually run in WSL. */
import { expect, nonce, readBytes, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { mountShell } from '../lib/subject.mjs'

await runProbe('P11B-SEAM', async () => {
  const { shell } = await mountShell(ROOT)
  expect(typeof shell.execute === 'function', { execute: typeof shell.execute }, 'host shell seam execute() is missing', 'execute-present')
  expect(typeof shell.resolve === 'function', { resolve: typeof shell.resolve }, 'host shell seam resolve() is missing')

  const token = nonce()
  const marker = `/tmp/dsh-drill-p11b-${token}`
  const handle = await shell.execute(shell.resolve({ command: `printf '%s' '${token}' > '${marker}'`, workdir: '/tmp' }))
  const result = await handle.result()
  expect(result.exitCode === 0, { exitCode: result.exitCode, stderr: result.stderr?.text }, 'seam execution failed')
  const bytes = (await readBytes(marker)).toString('utf8')
  expect(bytes === token, { bytes, token }, 'side-channel did not observe the nonce the seam wrote')
  await wsl(`rm -f '${marker}'`)
  return { execute: typeof shell.execute, nonceLanded: true }
})
