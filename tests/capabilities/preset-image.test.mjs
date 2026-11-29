import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformPresetForWsl } from '../../src/host/variants.ts'

const SOURCE = '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n  config:\n    text: You are {{model}}.\n'
const count = (text, needle) => text.split(needle).length - 1

test('the image reader disables the host duplicate and is mounted once', () => {
  const output = transformPresetForWsl(SOURCE, '/lib/shell.js', '/lib/fs.js', undefined, undefined, undefined, '/lib/image.js')
  assert.equal(count(output, '- id: read-image-wsl'), 1)
  assert.equal(count(output, 'readImage: false'), 1)
})
