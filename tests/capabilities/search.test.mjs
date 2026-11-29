import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWslArgv, linuxTarget, resolveTarget } from '../../src/host/wsl-search.ts'
import { registerWindowsWorkspace } from '../../src/shared/wsl-credentials.ts'

// @risk S-SEARCH/unc-target rep=shape:unc role=assert
test('search resolves UNC, registered drive and Linux targets, and refuses non-world cwds', t => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-search-capability-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  const drive = 'd:\\temp\\search-capability'
  registerWindowsWorkspace(drive, 'Ubuntu', 'ruler')
  assert.deepEqual(resolveTarget(drive, undefined), {
    distro: 'Ubuntu', linuxCwd: '/mnt/d/temp/search-capability', username: 'ruler',
  })
  assert.equal(resolveTarget(drive, 'Debian')?.distro, 'Debian')
  assert.deepEqual(resolveTarget('\\\\wsl.localhost\\Ubuntu\\home\\ruler', undefined), {
    distro: 'Ubuntu', linuxCwd: '/home/ruler',
  })
  assert.deepEqual(resolveTarget('/home/ruler', 'Debian'), { distro: 'Debian', linuxCwd: '/home/ruler' })
  for (const cwd of [undefined, '', 'relative/path', '\\\\server\\share\\folder']) {
    assert.equal(resolveTarget(cwd, undefined), undefined)
  }
  assert.equal(linuxTarget('D:\\Temp\\search-capability'), '/mnt/d/Temp/search-capability')
  assert.equal(linuxTarget('\\\\wsl.localhost\\Ubuntu\\home\\ruler'), '/home/ruler')
  assert.equal(linuxTarget('relative/path'), 'relative/path')
  assert.equal(linuxTarget(undefined), '')
})

// @risk S-SEARCH/argv-passthrough rep=shape:argv role=assert
test('search argv keeps every model value after the fixed script as one element', () => {
  const values = ['value with spaces', '$(whoami)', '--flag', '']
  assert.deepEqual(buildWslArgv({ distro: 'Ubuntu', linuxCwd: '/ws' }, 'fixed-script', values), [
    '-d', 'Ubuntu', '--cd', '/ws', '-e', 'bash', '-c', 'fixed-script', 'dsh', ...values,
  ])
})
