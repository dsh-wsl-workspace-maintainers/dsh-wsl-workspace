import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformPresetForWsl } from '../../src/host/variants.ts'

const transform = source => transformPresetForWsl(source, '/lib/shell.js', '/lib/fs.js')
const references = text => new Set([...text.matchAll(/\{\{([A-Za-z0-9_]+)\}\}/g)].map(match => match[1]))

// @risk S-PRESET/persona-placeholder rep=shape:template role=assert
test('the world introduces no prompt variable absent from the source', () => {
  const sources = [
    '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n  config:\n    text: You are {{model}}.\n',
    '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n  config:\n    suffix: You are {{model}}.\n    prefix: You are a coding agent.\n',
  ]
  for (const source of sources) {
    for (const name of references(transform(source))) assert.ok(references(source).has(name), `unexpected prompt variable ${name}`)
  }
})

// @risk S-PRESET/persona-placeholder rep=shape:template role=negative
test('the placeholder check can fail: an injected reference is detected', () => {
  const source = '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n  config:\n    text: You are a coding agent.\n'
  const injected = `${transform(source)}\n{{cwd}}\n`
  const unexpected = [...references(injected)].filter(name => !references(source).has(name))
  assert.deepEqual(unexpected, ['cwd'], 'the negative fixture must be detected')
})

test('a persona that opts out of runtime context is left unchanged', () => {
  const source = '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n  config:\n    text: You are {{model}}.\n    complete: true\n'
  assert.doesNotMatch(transform(source), /Windows Subsystem for Linux/)
})
