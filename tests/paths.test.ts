// Keep literal Windows and Linux spellings independent of the converters.
// Each group still runs as its own test, including both UNC providers.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assertShareSpellable, canonicalWindowsPath, isAbsoluteLinuxPath, isValidWslUsername,
  isWindowsPathShaped, isWslUnc, joinUnc, mntToWindowsPath, normalizeLinuxPath,
  parseWslUnc, uncToLinux, windowsToMntPath,
} from '../src/shared/paths.ts'

function examples<T>(title: string, convert: (input: string) => T, rows: [string, T][]) {
  test(title, () => {
    for (const [input, expected] of rows) {
      assert.equal(convert(input), expected, `${convert.name}(${JSON.stringify(input)})`)
    }
  })
}

for (const [name, input, distro, linuxPath] of [
  ['parseWslUnc accepts the WSL2 localhost form',
    '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj', 'Ubuntu', '/home/me/proj'],
  ['parseWslUnc accepts the legacy wsl$ interop form',
    '\\\\wsl$\\Debian\\etc\\hosts', 'Debian', '/etc/hosts'],
  ['parseWslUnc accepts forward-slash spellings',
    '//wsl.localhost/Ubuntu/var/log', 'Ubuntu', '/var/log'],
  ['parseWslUnc maps the distribution root to "/"',
    '\\\\wsl.localhost\\Ubuntu\\', 'Ubuntu', '/'],
] as const) {
  test(name, () => assert.deepEqual(parseWslUnc(input), { distro, linuxPath }))
}

test('parseWslUnc rejects non-WSL paths', () => {
  for (const bad of ['C:\\work', '\\\\server\\share\\x', '/home/me', 'wsl.localhost\\Ubuntu\\x', '']) {
    assert.equal(parseWslUnc(bad), null, `expected null for ${JSON.stringify(bad)}`)
  }
})

examples('isWslUnc mirrors parseWslUnc', isWslUnc, [
  ['\\\\wsl.localhost\\Ubuntu\\x', true],
  ['C:\\x', false],
])
examples('uncToLinux strips the UNC prefix', uncToLinux, [
  ['\\\\wsl.localhost\\Ubuntu\\home\\me\\proj', '/home/me/proj'],
])
test('uncToLinux throws on non-WSL input', () => {
  assert.throws(() => uncToLinux('C:\\work'), /not a WSL UNC path/)
})

test('joinUnc round-trips with parseWslUnc', () => {
  const unc = joinUnc('Ubuntu', '/home/me/proj')
  assert.equal(unc, '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj')
  assert.deepEqual(parseWslUnc(unc), { distro: 'Ubuntu', linuxPath: '/home/me/proj' })
})

test('joinUnc maps the root to a bare distro share', () => {
  assert.equal(joinUnc('Ubuntu', '/'), '\\\\wsl.localhost\\Ubuntu')
  assert.deepEqual(parseWslUnc(joinUnc('Ubuntu', '/')), { distro: 'Ubuntu', linuxPath: '/' })
})

test('joinUnc rejects non-absolute Linux paths', () => {
  assert.throws(() => joinUnc('Ubuntu', 'relative/path'), /non-absolute Linux path/)
})

test('joinUnc rejects separator or dot-dir distro names (UNC escape guard)', () => {
  for (const bad of ['', '.', '..', 'Ubuntu\\x', 'a/b']) {
    assert.throws(() => joinUnc(bad, '/home'), /invalid distribution name/, `expected reject for ${JSON.stringify(bad)}`)
  }
})

examples('normalizeLinuxPath collapses slashes and trims trailing slash', normalizeLinuxPath, [
  ['/home//me///proj/', '/home/me/proj'],
  ['/', '/'],
])
examples('isAbsoluteLinuxPath requires a leading slash', isAbsoluteLinuxPath, [
  ['/home', true],
  ['home', false],
  ['/bad\u0000', false],
])

test('a path with repeated separators or a non-ASCII name maps to one canonical /mnt form', () => {
  // Users paste paths, and a tool that doubles a separator should not produce a second spelling of the
  // same directory: `/mnt/c//项目` and `/mnt/c/项目` became two cache keys, so the skill scan root and the
  // workspace store disagreed about which path this is (measured 2026-10-20 while looking for the next
  // unguarded surface).
  //
  // The backslash is spelled `String.fromCharCode(92)` on purpose: this file has been edited through
  // tooling that mangles a literal escape, and a test whose input is not what it reads is worse than none.
  const BS = String.fromCharCode(92)
  const win = (...parts: string[]): string => parts.join(BS)
  assert.equal(windowsToMntPath(`C://项目//src`), '/mnt/c/项目/src')
  assert.equal(windowsToMntPath(`C:/${BS}/项目`), '/mnt/c/项目')
  assert.equal(windowsToMntPath(win('C:', '', '用户', '', '项目')), '/mnt/c/用户/项目')
  assert.equal(windowsToMntPath(win('C:', 'Program Files', 'x')), '/mnt/c/Program Files/x')
  // The drive root has no segment to append, and must not gain a trailing slash.
  assert.equal(windowsToMntPath(`F:${BS}`), '/mnt/f')
  // …and the inverse round-trips a non-ASCII path.
  assert.equal(mntToWindowsPath('/mnt/c/用户/项目'), win('C:', '用户', '项目'))
})

examples('windowsToMntPath maps drive letters under /mnt', windowsToMntPath, [
  ['C:\\work\\src', '/mnt/c/work/src'],
  ['D:/other', '/mnt/d/other'],
  ['C:\\', '/mnt/c'],
  ['x:\\', '/mnt/x'],
  ['no-drive', null],
])

test('mntToWindowsPath round-trips with windowsToMntPath', () => {
  for (const win of ['C:\\work\\src', 'D:\\', 'E:\\a b\\c']) {
    const mnt = windowsToMntPath(win)
    assert.notEqual(mnt, null)
    assert.equal(mntToWindowsPath(mnt!), win.replace(/\//g, '\\'))
  }
  assert.equal(mntToWindowsPath('/home/me'), null)
})

test('canonicalWindowsPath unifies drive-path spellings for store keys', () => {
  assert.equal(canonicalWindowsPath('C:\\Users\\Me\\Proj'), 'c:\\users\\me\\proj')
  for (const prefix of ['D:/', 'D://', 'D:\\\\', 'D:/\\/', 'D:///']) {
    assert.equal(canonicalWindowsPath(prefix + 'Work//Src\\'), 'd:\\work\\src')
    assert.equal(canonicalWindowsPath(prefix), 'd:\\')
  }
  assert.equal(canonicalWindowsPath('D:Work'), null)
  assert.equal(canonicalWindowsPath('C:\\'), 'c:\\')
  assert.equal(canonicalWindowsPath('no-drive'), null)
  assert.equal(canonicalWindowsPath('/home/me'), null)
  assert.equal(canonicalWindowsPath('\\\\wsl.localhost\\Ubuntu'), null)
})

examples('isWindowsPathShaped classifies path values for WSLENV', isWindowsPathShaped, [
  ['C:\\Users\\me', true],
  ['\\\\wsl.localhost\\Ubuntu', true],
  ['/home/me', false],
  ['plain-value', false],
])

for (const [name, accepted, samples] of [
  ['isValidWslUsername accepts Linux-shaped usernames', true, ['root', 'me', '_svc', 'user.name', 'user-1', 'U_2.x']],
  ['isValidWslUsername rejects option-like or malformed usernames', false, ['', '-x', '1abc', 'a b', 'a/b', 'a\nb', 'x'.repeat(65), '..', '.', 'a\\b']],
] as const) {
  test(name, () => {
    for (const sample of samples) {
      assert.equal(isValidWslUsername(sample), accepted,
        `expected ${accepted ? 'accept' : 'reject'} for ${JSON.stringify(sample)}`)
    }
  })
}

test('joinUnc refuses backslashes and assertShareSpellable refuses the full Win32-illegal grammar', () => {
  assert.throws(() => joinUnc('Ubuntu', '/home/me/back\\slash.txt'), /backslash.*different file/)
  assert.throws(() => joinUnc('Ubuntu', '/mnt/d/back\\slash'), /backslash/)
  // joinUnc is also used by reference-address strings (dsh-resource://), where `? # %` are ordinary
  // characters that must round-trip verbatim — the full Win32 grammar belongs to file-access paths.
  assert.equal(uncToLinux(joinUnc('Ubuntu', '/root/目录/a b#%?.md')), '/root/目录/a b#%?.md')
  for (const char of ['"', '*', '?', '<', '>', '|']) {
    assert.throws(() => assertShareSpellable(`/home/me/a${char}b`), /bash/)
  }
  for (const trailing of ['/home/me/file.txt ', '/home/me/dir /file.txt', '/home/me/dir ']) {
    assert.throws(() => assertShareSpellable(trailing), /space.*bash/)
  }
  // Spellable neighbours — interior spaces, punctuation Win32 allows, non-ASCII — pass untouched.
  for (const good of ['/home/me/my dir/file.txt', '/home/me/a+b,c;d\'e.txt', '/home/me/中文/🚀.md']) {
    assertShareSpellable(good)
  }
})

test('[invariant] every Linux path joinUnc accepts round-trips to the exact same segment sequence', () => {
  const samples = [
    '/home/me/project',
    '/a/b/c.md',
    '/home/me/中文/🚀 emoji.txt',
    '/home/me/one+two & three',
    '/root/目录/a b#%?.md',
    `/home/me/${'x'.repeat(255)}`,
  ]
  for (const linuxPath of samples) {
    const unc = joinUnc('Ubuntu', linuxPath)
    assert.equal(uncToLinux(unc), linuxPath, `joinUnc -> uncToLinux changed path for ${linuxPath}`)
    assert.equal(parseWslUnc(unc)?.distro, 'Ubuntu')
  }
})
