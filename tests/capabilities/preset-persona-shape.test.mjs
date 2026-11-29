import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformPresetForWsl } from '../../src/host/variants.ts'

const transform = source => transformPresetForWsl(source, '/lib/shell.js', '/lib/fs.js')

// @risk S-PRESET/persona-shape rep=shape:persona role=assert
test('every appendable persona shape gains the WSL environment note', () => {
  const sources = [
    '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n  config:\n    text: You are {{model}}.\n',
    '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n  config:\n    suffix: You are {{model}}.\n    prefix: You are a coding agent.\n',
  ]
  for (const source of sources) assert.match(transform(source), /Windows Subsystem for Linux/)
})
