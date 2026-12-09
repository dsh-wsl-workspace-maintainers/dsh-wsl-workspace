/**
 * Boundary probe: the data route's body reader (B8).
 *
 * The handler itself needs a mounted host, but the body reader is a self-contained function in
 * `src/index.ts`. This probe lifts the shipped text out of the file, strips only the type
 * annotations, and feeds it request-shaped async iterables — so the ceiling under test is the one
 * that ships, not a copy.
 *
 * Usage: node probes/route-body.mjs
 */
import { readFileSync } from 'node:fs'

const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
const cap = /const MAX_BODY_BYTES = [^\n]+/.exec(source)
const fn = /async function readBody\(req: IncomingMessage\): Promise<Record<string, unknown>> \{[\s\S]*?\n\}/.exec(source)

if (cap === null || fn === null) {
  say('extract', { ok: false, reason: 'readBody or MAX_BODY_BYTES not found — the source moved' })
  process.exit(0)
}

const stripped = fn[0]
  .replace(': IncomingMessage', '')
  .replace(': Promise<Record<string, unknown>>', '')
  .replace('const chunks: Buffer[] = []', 'const chunks = []')
  .replace(/\s+as\s+unknown\b/g, '')
  .replace(/\s+as\s+Record<string, unknown>/g, '')

const MAX_BODY_BYTES = new Function(`${cap[0]}; ${stripped}; return MAX_BODY_BYTES;`)()
const readBody = new Function(`${cap[0]}; ${stripped}; return readBody;`)()

say('extract', { ok: true, cap: MAX_BODY_BYTES, fnBytes: fn[0].length })

/** An `IncomingMessage`-shaped async iterable over the given chunks. */
async function* stream(chunks) {
  for (const chunk of chunks) yield Buffer.from(chunk)
}

const feed = async (chunks) => {
  try {
    const value = await readBody(stream(chunks)); return { ok: true, keys: Object.keys(value).length }
  } catch (error) {
    return { ok: false, message: String(error.message).slice(0, 60) }
  }
}

const envelope = (pad) => JSON.stringify({ method: 'wslConnectionCheck', params: { distro: 'Ubuntu', pad: 'x'.repeat(pad) } })
const exact = envelope(0)
const padTo = (bytes) => envelope(Math.max(0, bytes - envelope(0).length))
const oneMiB = padTo(MAX_BODY_BYTES)

say('body-boundary', {
  exactBytes: Buffer.byteLength(oneMiB),
  atCap: (await feed([oneMiB])).ok,
  overCap: await feed([padTo(MAX_BODY_BYTES + 1)]),
})

// Bytes, not characters: CJK padding of the same *character* count is three times the bytes.
const cjkChars = Math.ceil(MAX_BODY_BYTES / 3)
const cjk = JSON.stringify({ method: 'wslConnectionCheck', params: { pad: '中'.repeat(cjkChars) } })
say('body-cjk', {
  chars: cjkChars,
  bytes: Buffer.byteLength(cjk),
  refused: await feed([cjk]),
})

say('body-shape', {
  array: await feed(['[1,2,3]']),
  null: await feed(['null']),
  broken: await feed(['{"a":']),
  empty: await feed([]),
})

// Split across chunks: the size is counted across the whole stream, not per chunk.
const half = Math.floor(oneMiB.length / 2)
say('body-chunked', { half: await feed([oneMiB.slice(0, half), oneMiB.slice(half)]) })