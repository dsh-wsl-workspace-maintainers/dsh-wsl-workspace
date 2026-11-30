import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BodyShapeError, BodyTooLargeError, MAX_BODY_BYTES, bodyErrorStatus, readBody,
} from '../src/shared/route-body.ts'

async function* stream (chunks: ReadonlyArray<Buffer | string>) {
  for (const chunk of chunks) yield chunk
}

function exactBody () {
  const prefix = '{"method":"describe","pad":"'
  const suffix = '"}'
  const pad = 'x'.repeat(MAX_BODY_BYTES - Buffer.byteLength(prefix) - Buffer.byteLength(suffix))
  return Buffer.from(prefix + pad + suffix)
}

// @risk S-HOST/request-body rep=at:1048576 role=assert
test('exactly 1 MiB is accepted; one byte over is refused by name and maps to 413', async () => {
  const exact = exactBody()
  assert.equal(exact.length, MAX_BODY_BYTES)
  const parsed = await readBody(stream([exact]))
  assert.equal(parsed.method, 'describe')

  const over = Buffer.concat([exact, Buffer.from(' ')])
  await assert.rejects(readBody(stream([over])), (error) => {
    assert.ok(error instanceof BodyTooLargeError)
    assert.equal(error.code, 'BODY_TOO_LARGE')
    assert.match(error.message, new RegExp(String(MAX_BODY_BYTES)))
    return true
  })
  assert.equal(bodyErrorStatus(new BodyTooLargeError()), 413)
})

// @risk S-HOST/request-body rep=at:1048576 role=control
test('the ceiling is bytes: a multi-byte body under 1 MiB characters but over 1 MiB bytes is refused', async () => {
  // A reader that counts characters passes the ASCII case above (length == bytes) and accepts this one,
  // while the transport's allowance is bytes. The composition lab's body-char-count mutant is this test.
  const prefix = '{"method":"describe","pad":"'
  const suffix = '"}'
  const budget = MAX_BODY_BYTES - Buffer.byteLength(prefix) - Buffer.byteLength(suffix)
  const body = Buffer.from(prefix + '好'.repeat(Math.ceil(budget / 3)) + suffix)
  assert.ok(body.length > MAX_BODY_BYTES, 'the fixture is over the byte ceiling')
  assert.ok(body.toString('utf8').length < MAX_BODY_BYTES, 'and under it by character count')
  await assert.rejects(readBody(stream([body])), error => error.code === 'BODY_TOO_LARGE')
})

test('a non-object JSON body is a shape error and stays 400', async () => {
  await assert.rejects(readBody(stream(['[]'])), (error) => {
    assert.ok(error instanceof BodyShapeError)
    assert.equal(error.code, 'BODY_SHAPE')
    return true
  })
  await assert.rejects(readBody(stream(['not json'])), BodyShapeError)
  assert.equal(bodyErrorStatus(new BodyShapeError()), 400)
})