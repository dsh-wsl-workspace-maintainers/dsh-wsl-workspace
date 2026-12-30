// Missing keys render literally. Check both locale dictionaries as well as the shape of the help text.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { en, zh } from '../src/client/locales.ts'

test('zh and en expose exactly the same keys', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
})

test('no dictionary value is blank', () => {
  for (const [language, dictionary] of Object.entries({ zh, en })) {
    for (const [key, value] of Object.entries(dictionary)) assert.ok(value.trim() !== '', `${language} ${key} is blank`)
  }
})

test('the help panel body strings are bullet lists, not one runaway line', () => {
  for (const [key, value] of [...Object.entries(zh), ...Object.entries(en)]) {
    if (!key.startsWith('help.') || !key.endsWith('.body')) continue
    const bullets = value.split('\n').filter(line => line.trim() !== '')
    assert.ok(bullets.length >= 2, `${key} should hold at least two bullets`)
    for (const bullet of bullets) assert.ok(bullet.length <= 320, `${key} has an over-long bullet`)
  }
})
