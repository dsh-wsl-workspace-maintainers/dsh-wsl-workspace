import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWslArgv, linuxTarget, resolveTarget } from '../../src/host/wsl-search.ts'
import { registerWindowsWorkspace } from '../../src/shared/wsl-credentials.ts'

function withHome (t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-search-capability-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
}

test('a registered drive workspace resolves to its stored distribution and user', t => {
  withHome(t)
  const path = 'd:\\temp\\search-capability'
  registerWindowsWorkspace(path, 'Ubuntu', 'ruler')
  assert.deepEqual(resolveTarget(path, undefined), {
    distro: 'Ubuntu',
    linuxCwd: '/mnt/d/temp/search-capability',
    username: 'ruler',
  })
  assert.equal(resolveTarget(path, 'Debian')?.distro, 'Debian')
})

test('empty, relative and foreign workspaces have no WSL search target', t => {
  withHome(t)
  for (const cwd of [undefined, '', 'relative/path', '\\\\server\\share\\folder']) {
    assert.equal(resolveTarget(cwd, undefined), undefined)
  }
})

test('search targets and argv keep model values out of the shell source', t => {
  withHome(t)
  registerWindowsWorkspace('d:\\temp\\search-capability', 'Ubuntu', undefined)
  const target = resolveTarget('d:\\temp\\search-capability', undefined)
  assert.ok(target)
  const argv = buildWslArgv(target, 'fixed-script', ['value with spaces', "$(whoami)", '--flag'])
  assert.equal(argv[0], '-d')
  assert.equal(argv[1], 'Ubuntu')
  const scriptAt = argv.indexOf('fixed-script')
  assert.equal(argv[scriptAt + 2], 'value with spaces')
  assert.equal(argv.at(-1), '--flag')
  assert.equal(linuxTarget('D:\\Temp\\search-capability'), '/mnt/d/Temp/search-capability')
})
