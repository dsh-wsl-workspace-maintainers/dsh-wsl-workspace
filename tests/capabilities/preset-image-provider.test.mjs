import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformPresetForWsl } from '../../src/host/variants.ts'

const SOURCE = '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n  config:\n    text: You are {{model}}.\n'
const count = (text, needle) => text.split(needle).length - 1

// @risk S-HOST/image-mount rep=shape:mount role=assert
test('a build with an image provider mounts exactly one image reader', () => {
  const output = transformPresetForWsl(SOURCE, '/lib/shell.js', '/lib/fs.js', undefined, undefined, undefined, '/lib/image.js')
  assert.equal(count(output, '- id: read-image-wsl'), 1)
})

test('a build without an image provider mounts no image reader', () => {
  const output = transformPresetForWsl(SOURCE, '/lib/shell.js', '/lib/fs.js')
  assert.equal(count(output, '- id: read-image-wsl'), 0)
})
