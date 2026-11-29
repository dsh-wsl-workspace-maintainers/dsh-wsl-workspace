import test from 'node:test'
import assert from 'node:assert/strict'
import { flush, mountClient } from '../support/client-apply-fixture.mjs'

const healthyPresets = [
  { id: 'standard', isDefault: true },
  { id: 'wsl-standard' },
  { id: 'wsl-code' },
]

// @risk S-HOST/service-namespace rep=shape:namespace role=assert
test('remote.agentPresets binds a blank session with positional arguments', async t => {
  const client = mountClient(t, { presets: healthyPresets })
  await flush()
  assert.deepEqual(client.selects, [
    { channel: 'remote', sessionId: 'session-1', presetId: 'wsl-standard' },
  ])
  assert.deepEqual(client.notes, [])
})

test('connection.api.agentPresets binds with the legacy payload and notes the preset', async t => {
  const client = mountClient(t, { channel: 'legacy', presets: healthyPresets })
  await flush()
  assert.deepEqual(client.selects, [
    { channel: 'legacy', sessionId: 'session-1', agentPreset: 'wsl-standard' },
  ])
  assert.deepEqual(client.notes, [{ sessionId: 'session-1', presetId: 'wsl-standard' }])
})

// @risk S-HOST/service-namespace rep=shape:namespace role=negative
test('a runtime without either preset service degrades without binding', async t => {
  const client = mountClient(t, { channel: 'absent' })
  await flush()
  assert.deepEqual(client.selects, [])
  assert.deepEqual(client.notes, [])
  assert.equal(await client.dialog.checkPreset(), 'no remote api available',
    'the dialog names the missing remote api instead of inventing a preset')
})

test('a healthy roster reports no preset error', async t => {
  const client = mountClient(t, { presets: healthyPresets })
  await flush()
  assert.equal(await client.dialog.checkPreset(), undefined)
})

test('roster refusals surface the service-provided error for both channels', async t => {
  for (const channel of ['remote', 'legacy']) {
    const client = mountClient(t, { channel, listError: 'roster unavailable' })
    await flush()
    assert.equal(await client.dialog.checkPreset(), 'roster unavailable', channel)
  }
})

test('missing preset services surface an explicit availability message', async t => {
  const client = mountClient(t, { channel: 'absent' })
  await flush()
  assert.equal(await client.dialog.checkPreset(), 'no remote api available')
})

// @risk S-CLIENT/roster-failure rep=shape:failure role=assert
test('a broken roster entry names the variant and its reason', async t => {
  const client = mountClient(t, {
    presets: [{ id: 'standard', isDefault: true }, { id: 'wsl-code', broken: 'preset file is unreadable' }],
  })
  await flush()
  const message = await client.dialog.checkPreset()
  assert.match(message, /wsl-code/)
  assert.match(message, /preset file is unreadable/)
})

test('a partial host outcome names the variant and its host-provided reason', async t => {
  const client = mountClient(t, {
    presets: [{ id: 'standard', isDefault: true }],
    outcome: {
      state: 'partial', produced: 1, sources: 2, generation: 3, at: 1, truncated: 0,
      failed: [{ id: 'wsl-code', source: 'code.yaml', reason: 'source is unavailable' }],
    },
  })
  await flush()
  const message = await client.dialog.checkPreset()
  assert.match(message, /wsl-code/)
  assert.match(message, /source is unavailable/)
  assert.match(message, /1\/2/)
})
