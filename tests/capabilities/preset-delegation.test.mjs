import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformPresetForWsl } from '../../src/host/variants.ts'

const BASE = '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n  config:\n    text: You are {{model}}.\n'
const transform = (source, options) => transformPresetForWsl(source, '/lib/shell.js', '/lib/fs.js', undefined, undefined, undefined, undefined, options)

test('top-level delegation rows are removed only when requested', () => {
  const source = `${BASE}- id: delegation\n  name: "@deepseek-ai/dsh-tool-subagent"\n- id: keep\n  name: "@me/keep"\n`
  const dropped = transform(source, { dropSubagentDelegation: true })
  assert.doesNotMatch(dropped, /- id: delegation/)
  assert.doesNotMatch(dropped, /tool-subagent/)
  assert.match(dropped, /@me\/keep/)
  assert.match(transform(source), /tool-subagent/)
})

test('ordinary config that mentions a delegation package is preserved', () => {
  const source = `${BASE}- id: ordinary\n  name: "@me/ordinary"\n  config:\n    text: "@deepseek-ai/dsh-tool-subagent"\n`
  assert.match(transform(source, { dropSubagentDelegation: true }), /@me\/ordinary/)
})
