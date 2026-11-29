/**
 * The bounded route body reader. Kept out of `src/index.ts` so the boundary can be tested without a
 * host import: exactly 1 MiB is accepted, one byte over is refused by name, and the route maps that
 * refusal to 413 rather than the generic 400.
 */
export const MAX_BODY_BYTES = 1024 * 1024

export class BodyTooLargeError extends Error {
  readonly code = 'BODY_TOO_LARGE'

  constructor () {
    super(`request body is too large (over ${MAX_BODY_BYTES} bytes)`)
    this.name = 'BodyTooLargeError'
  }
}

export class BodyShapeError extends Error {
  readonly code = 'BODY_SHAPE'

  constructor (message = 'request body must be a JSON object') {
    super(message)
    this.name = 'BodyShapeError'
  }
}

export async function readBody (stream: AsyncIterable<Buffer | string>): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new BodyTooLargeError()
    chunks.push(buffer)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new BodyShapeError('request body must be valid JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BodyShapeError()
  }
  return parsed as Record<string, unknown>
}

export function bodyErrorStatus (error: unknown): number {
  return (error as { code?: unknown })?.code === 'BODY_TOO_LARGE' ? 413 : 400
}