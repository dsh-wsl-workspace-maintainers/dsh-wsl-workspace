import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createAgentRecord,
  createProfileHome,
  createSessionRecord,
  generateWorldRows,
  shippedPresetBody,
} from './profile-factory.mjs'

test('shippedPresetBody extracts only the plugins block', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-preset-body-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'preset.yml')
  writeFileSync(file, '- insert:\n    - id: preset\n      config:\n        plugins:\n          - id: one\n            name: one\n          - id: two\n            name: two\nother: value\n', 'utf8')
  assert.equal(shippedPresetBody(file), '- id: one\n  name: one\n- id: two\n  name: two')
})

test('generateWorldRows returns the generated world as overlay rows', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-world-rows-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const presetFile = join(root, 'preset.yml')
  writeFileSync(presetFile, '  plugins:\n    - id: one\n      name: one\n', 'utf8')
  const modules = {
    presetFile,
    transformPresetForWsl: () => '- id: kept\n  name: kept\n- id: wsl-world\n  group: true\n  config:\n    - id: shell\n      name: shell.js\n',
  }
  assert.deepEqual(generateWorldRows(modules), ['    - id: wsl-world', '      group: true', '      config:', '        - id: shell', '          name: shell.js'])
})

test('createProfileHome writes an isolated profile and overlay, then cleans up', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-profile-home-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = createProfileHome({ preset: 'fixture', rows: ['    - id: one'], worldRows: ['    - id: two'], homeRoot: root })
  assert.ok(existsSync(join(profile.home, 'profiles', 'fixture', 'package.json')))
  assert.equal(readFileSync(profile.overlay, 'utf8'), '- insert:\n    - id: one\n    - id: two\n')
  profile.cleanup()
  assert.equal(existsSync(profile.home), false)
})

test('session and agent records keep the host session identity', () => {
  const modules = {
    SESSION_FORMAT_VERSION: 7,
    Session: { create: (id, _parent, header) => ({ id, header }) },
  }
  const session = createSessionRecord(modules, { id: 's1', cwd: 'D:/Temp/ws' })
  const agent = createAgentRecord(session, 's1')
  assert.equal(session.header.version, 7)
  assert.equal(session.header.cwd, 'D:/Temp/ws')
  assert.equal(agent.id, 'agent-s1')
  assert.equal(agent.session, session)
})
