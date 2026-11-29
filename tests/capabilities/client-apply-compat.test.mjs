import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountClient } from '../support/client-apply-fixture.mjs'

const flush = () => new Promise(resolve => setImmediate(resolve))

test('a runtime without either preset service degrades without binding or throwing', async t => {
  const client = mountClient(t, { channel: 'absent' })
  await flush()
  assert.deepEqual(client.selects, [])
  assert.deepEqual(client.notes, [])
  assert.equal(await client.dialog.checkPreset(), 'no remote api available')
})
