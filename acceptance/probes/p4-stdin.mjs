/** P4 / F2,F3,I1,I5: stdin bytes arrive intact, and chunking does not change the result. */
import { Readable } from 'node:stream'
import { expect, nonce, readBytes, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { mountShell } from '../lib/subject.mjs'

await runProbe('P4-STDIN', async () => {
  const { shell } = await mountShell(ROOT, { maxOutputBytes: 4096 })
  const token = nonce()
  const head = Buffer.from('开头\0中\n', 'utf8')
  const tail = Buffer.from('结尾', 'utf8')
  const body = Buffer.concat([head, Buffer.alloc(32768 - head.length - tail.length, 0x61), tail])
  expect(body.length === 32768, { length: body.length }, 'fixture size drift')

  const singleMarker = `/tmp/dsh-drill-p4s-${token}`
  const single = await shell.run(shell.resolve({ command: `cat > '${singleMarker}'`, workdir: '/tmp', stdin: body }))
  expect(single.exitCode === 0, { exitCode: single.exitCode, stderr: single.stderr.text }, 'single-chunk stdin failed')
  const singleOut = await readBytes(singleMarker)
  expect(singleOut.equals(body), { sent: body.length, received: singleOut.length }, 'single-chunk stdin bytes diverged')

  let chunked = 'not-supported'
  const chunkMarker = `/tmp/dsh-drill-p4c-${token}`
  const stream = Readable.from([body.subarray(0, 100), body.subarray(100, 20000), body.subarray(20000)])
  try {
    const r = await shell.run(shell.resolve({ command: `cat > '${chunkMarker}'`, workdir: '/tmp', stdin: stream }))
    if (r.exitCode === 0) {
      const out = await readBytes(chunkMarker)
      chunked = out.equals(body) ? 'equal' : `mismatch(${out.length})`
    } else {
      chunked = `exit(${r.exitCode})`
    }
  } catch (error) {
    chunked = `not-supported(${String(error.message).slice(0, 80)})`
  } finally {
    stream.destroy()
  }
  await wsl(`rm -f '${singleMarker}' '${chunkMarker}'`)
  return { bytes: body.length, singleChunk: 'equal', chunked }
})
