/** D1 / P2: odd-length UTF-8 NUL must not be silently decoded as UTF-16LE. */
import { expect, reference } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { loadDecoder } from '../lib/subject.mjs'

await runProbe('P2-ENCODING', async () => {
  const { decodeWslOutput, file } = await loadDecoder(ROOT)
  // Independent reference: fresh WSL process, script via stdin, raw bytes no text decode.
  const ref = await reference("printf 'a\\0b'")
  expect(ref.code === 0, { code: ref.code }, 'reference printf failed')
  const raw = ref.stdout
  const hex = raw.toString('hex')
  expect(hex === '610062', { hex }, `reference bytes unexpected: ${hex}`)

  const decoded = decodeWslOutput(raw)
  expect(
    typeof decoded === 'string' && decoded.length === 3 && decoded === 'a\0b',
    { hex, decoded, decoderFile: file },
    `silent byte loss: expected "a\\0b" (3 chars), got ${JSON.stringify(decoded)} (${decoded.length})`, 'odd-utf8',
  )
  return { hex, decoded, decoderFile: file }
})
