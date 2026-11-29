import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformPresetForWsl } from '../../src/host/variants.ts'

const BASE = '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n  config:\n    text: You are {{model}}.\n'
const transform = source => transformPresetForWsl(source, '/lib/shell.js', '/lib/fs.js')
const count = (text, needle) => text.split(needle).length - 1

// @risk S-PRESET/variant-empty rep=empty:source role=assert
test('an empty or unknown source still produces exactly one world', () => {
  for (const source of ['', '- id: unknown\n  name: "@me/unknown"\n']) {
    const output = transform(source)
    assert.equal(count(output, '- id: wsl-world'), 1)
    if (source !== '') assert.match(output, /@me\/unknown/)
  }
})

test('duplicate top-level ids collapse to the first row', () => {
  const output = transform(`${BASE}- id: same\n  name: "@me/first"\n- id: same\n  name: "@me/second"\n`)
  assert.equal(count(output, '- id: same'), 1)
  assert.match(output, /@me\/first/)
  assert.doesNotMatch(output, /@me\/second/)
})

// @risk S-HOST/duplicate-tool rep=shape:collision role=assert
test('minimal execution-world rows do not register duplicate bash or fs tools', () => {
  const source = `${BASE}- id: persistent-shell\n  name: cordis:group\n  group: true\n  config:\n    - id: persistent-bash\n      name: "@deepseek-ai/dsh-tool-bash-persistent"\n- id: filesystem\n  name: cordis:group\n  group: true\n  config:\n    - id: fs-local\n      name: "@deepseek-ai/dsh-fs-local"\n`
  const output = transform(source)
  assert.equal(count(output, "name: '@deepseek-ai/dsh-tool-bash'"), 1)
  assert.equal(count(output, "name: '@deepseek-ai/dsh-tool-fs'"), 1)
})
