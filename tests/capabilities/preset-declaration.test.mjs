import { test } from 'node:test'
import assert from 'node:assert/strict'

// @risk S-PRESET/delegation-group rep=shape:nested role=assert
test('nested delegation groups are removed whole without dropping ordinary config', async () => {
  const { withoutSubagentDelegation } = await import('../../src/host/variants.ts')
  assert.equal(typeof withoutSubagentDelegation, 'function')
  const rows = [
    {
      id: 'delegation',
      name: 'cordis:group',
      group: true,
      config: [{ id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent' }],
    },
    { id: 'ordinary', name: '@me/ordinary', config: { text: '@deepseek-ai/dsh-tool-subagent' } },
  ]
  assert.deepEqual(withoutSubagentDelegation(rows), [rows[1]])
})
