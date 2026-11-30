import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  canonicalWindowsPath,
  isAbsoluteLinuxPath,
  joinUnc,
  mntToWindowsPath,
  normalizeLinuxPath,
  parseWslUnc,
  windowsToMntPath,
} from '../../src/shared/paths.ts'

// @risk S-PATH/roundtrip rep=shape:unc role=assert
test('path shapes round-trip without changing identity', () => {
  for (const host of ['wsl.localhost', 'wsl$']) {
    const unc = `\\\\${host}\\Ubuntu\\home\\ruler\\项目`
    assert.deepEqual(parseWslUnc(unc), { distro: 'Ubuntu', linuxPath: '/home/ruler/项目' })
    assert.equal(joinUnc('Ubuntu', '/home/ruler/项目'), '\\\\wsl.localhost\\Ubuntu\\home\\ruler\\项目')
  }
  for (const drive of ['D:\\Temp\\workspace', 'd:/temp/workspace']) {
    const mnt = windowsToMntPath(drive)
    assert.equal(mnt, '/mnt/d/Temp/workspace'.replace('Temp', drive.includes('Temp') ? 'Temp' : 'temp'))
    assert.equal(mntToWindowsPath(mnt), 'D:\\Temp\\workspace'.replace('Temp', drive.includes('Temp') ? 'Temp' : 'temp'))
  }
  assert.equal(normalizeLinuxPath('//home///ruler///'), '/home/ruler')
  // A backslash is a Linux filename character and a Win32 separator. Re-addressing it would name a
  // different file, so the mapping refuses it instead (measured on a real share: read/write hit the
  // wrong file).
  assert.throws(() => joinUnc('Ubuntu', '/home/ruler/back\\slash.txt'), /backslash/)
  // Win32's name grammar rejects these and drops a trailing space; the share would answer "not found"
  // for a file that exists, so the mapping refuses by name instead.
  for (const unspellable of ['/home/ruler/a*b.txt', '/home/ruler/q"x.txt', '/home/ruler/s ']) {
    assert.throws(() => joinUnc('Ubuntu', unspellable), /share|bash/)
  }
})

// @risk S-PATH/refuse-malformed rep=malformed:null role=assert
test('empty, relative, NUL and malformed distro inputs fail explicitly', () => {
  for (const path of ['', 'relative/path', '/tmp/\0bad']) assert.equal(isAbsoluteLinuxPath(path), false)
  assert.throws(() => joinUnc('Ubuntu', 'relative/path'), /non-absolute/)
  assert.throws(() => joinUnc('..', '/tmp'), /invalid distribution/)
  assert.throws(() => joinUnc('Ubuntu/Other', '/tmp'), /invalid distribution/)
  assert.equal(parseWslUnc('relative/path'), null)
  assert.equal(parseWslUnc('\\\\server\\share\\folder'), null)
})

// @risk S-PATH/long rep=above:260 role=assert
test('long path boundaries are preserved rather than truncated', () => {
  for (const length of [259, 260, 261]) {
    const suffix = 'x'.repeat(length - 'D:\\'.length)
    const windows = `D:\\${suffix}`
    const mnt = windowsToMntPath(windows)
    assert.ok(mnt)
    assert.equal(mnt.length, windows.length + '/mnt/d'.length - 'D:'.length)
    assert.equal(mntToWindowsPath(mnt), windows)
  }
})

// @risk S-PATH/case-fold rep=shape:case role=assert
test('canonical Windows keys unify case and separator spelling', () => {
  assert.equal(canonicalWindowsPath('D:\\Temp\\Workspace'), canonicalWindowsPath('d:/temp/workspace'))
  assert.equal(canonicalWindowsPath('relative/path'), null)
})
