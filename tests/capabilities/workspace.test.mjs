import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  getWindowsWorkspace,
  listWorkspaceKeys,
  registerWindowsWorkspace,
  unregisterWorkspace,
} from '../../src/shared/wsl-credentials.ts'

function withHome (t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-workspace-capability-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
}

// @risk S-WORKSPACE/remove-twice rep=event:remove role=assert
test('a drive workspace can be registered, read, removed and removed again', t => {
  withHome(t)
  const path = 'D:\\Temp\\workspace-capability'
  registerWindowsWorkspace(path, 'Ubuntu', 'ruler')
  assert.deepEqual(getWindowsWorkspace(path), { distro: 'Ubuntu', username: 'ruler' })
  assert.equal(listWorkspaceKeys().length, 1)
  const removed = unregisterWorkspace(path)
  assert.equal(typeof removed, 'string')
  assert.equal(getWindowsWorkspace(path), undefined)
  assert.deepEqual(listWorkspaceKeys(), [])
  assert.equal(unregisterWorkspace(path), null)
})

// @risk S-WORKSPACE/canonical-spelling rep=shape:case role=assert
// @risk S-WORKSPACE/remove-twice rep=event:remove role=negative
test('registration canonicalizes drive spelling and rejects foreign paths', t => {
  withHome(t)
  registerWindowsWorkspace('d:/temp/Workspace-Capability', 'Ubuntu', undefined)
  assert.equal(getWindowsWorkspace('D:\\TEMP\\workspace-capability')?.distro, 'Ubuntu')
  assert.equal(unregisterWorkspace('relative/path'), null)
  assert.equal(unregisterWorkspace(''), null)
})
