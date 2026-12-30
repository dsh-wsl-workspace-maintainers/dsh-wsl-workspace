// Synthetic capture and child-process cases run offline, including on Ubuntu.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeWslDiagnostic, decodeWslOutput, textOf, wslExecutableCandidates } from '../src/shared/wsl.ts'
import { discover } from './support/discovery.ts'

test('a UTF-16LE capture is decoded by its NUL bytes, not read as UTF-8', () => {
  const text = 'Ubuntu\nDebian\n', buffer = Buffer.from(text, 'utf16le')
  assert.ok(buffer.includes(0), 'the fixture really is UTF-16LE')
  assert.equal(decodeWslOutput(buffer), text)
})

test('a UTF-8 capture without NUL bytes is returned verbatim', () => {
  const text = 'Ubuntu\nUbuntu-24.04\n', buffer = Buffer.from(text, 'utf8')
  assert.equal(buffer.includes(0), false)
  assert.equal(decodeWslOutput(buffer), text)
})

test('odd-length UTF-8 with embedded NULs survives the sampling boundary', () => {
  for (const pairs of [1, 2047, 2048, 4096]) {
    const text = 'a\0'.repeat(pairs) + 'b'
    assert.equal(decodeWslOutput(Buffer.from(text)), text, `${pairs} NUL pairs`)
  }
})

test('diagnostics preserve localized text without reinterpreting valid UTF-8', () => {
  const text = '找不到指定的发行版。\r\n'
  for (const encoding of ['utf16le', 'utf8'] as const) {
    assert.equal(decodeWslDiagnostic(Buffer.from(text, encoding)), text, encoding)
  }
  const ambiguous = Buffer.from('中'.repeat(10) + '\r\n', 'utf16le')
  assert.equal(decodeWslDiagnostic(ambiguous), ambiguous.toString('utf8'))
})

test('an empty capture decodes to an empty string and never throws', () => {
  assert.equal(decodeWslOutput(Buffer.alloc(0)), '')
})

test('an odd-length buffer does not throw', () => {
  // Node can truncate an odd final byte. Throwing here would look like a missing installation.
  assert.doesNotThrow(() => decodeWslOutput(Buffer.from([0x55, 0, 0x00])))
})

test('a string that is not a buffer is reported, not silently treated as empty output', () => {
  assert.equal(decodeWslOutput('already decoded'), 'already decoded')
  for (const invalid of [null, {}]) assert.throws(() => decodeWslOutput(invalid as Buffer), /expected captured output/)
})

test('textOf reads a captured stream as UTF-8 text', () => {
  for (const input of [Buffer.from('ok', 'utf8'), 'ok']) assert.equal(textOf(input), 'ok')
})

test('the PATH-name spelling gains an absolute fallback, an explicit path does not', () => {
  // #36 Desktop can omit System32 from PATH. Restore both Windows variables.
  const { SystemRoot, windir } = process.env
  try {
    process.env.SystemRoot = 'C:\\Windows'
    assert.deepEqual(wslExecutableCandidates('wsl.exe'), ['wsl.exe', 'C:\\Windows\\System32\\wsl.exe'])
    assert.deepEqual(wslExecutableCandidates('D:\\tools\\wsl.exe'), ['D:\\tools\\wsl.exe'])
    delete process.env.SystemRoot
    process.env.windir = 'D:\\Win'
    assert.deepEqual(wslExecutableCandidates('wsl.exe'), ['wsl.exe', 'D:\\Win\\System32\\wsl.exe'])
  } finally {
    for (const [name, value] of Object.entries({ SystemRoot, windir })) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

function listing(stdout: { text: string } | { utf16le: string }, expected: string[], checkWrapper = false) {
  const match = { file: 'wsl.exe', argsContains: ['-l', '-q'] }
  const report = discover('listing', [{ match, code: 0, stdout }])
  if (checkWrapper) assert.equal(report.promisifyMetadata, 'undefined', 'Desktop wrapper unexpectedly has promisify metadata')
  assert.equal(report.error, null, `listDistros failed: ${String(report.error)}`)
  assert.deepEqual(report.distros, expected)
}

test('listDistros() parses a UTF-16LE listing without spawning wsl.exe', () => {
  // Only the caller filters docker-desktop. Blank lines go away and order survives.
  listing({ utf16le: 'Ubuntu\r\ndocker-desktop\r\n\r\nUbuntu-24.04\r\n' }, ['Ubuntu', 'docker-desktop', 'Ubuntu-24.04'])
})

test('issue #35: discovery survives a host wrapper that drops util.promisify metadata', () => {
  listing({ utf16le: 'Ubuntu\r\n' }, ['Ubuntu'], true)
})

test('a UTF-8 listing decodes through the same call site', () => {
  listing({ text: 'Ubuntu-22.04\n' }, ['Ubuntu-22.04'])
})

test('a failing wsl.exe is reported with the executables it tried, not as an empty list', () => {
  const stderr = { text: 'The Windows Subsystem for Linux has not been enabled.' }
  const report = discover('listing', [{ match: { file: 'wsl.exe' }, code: 1, stderr }])
  assert.equal(report.distros, null, '#35/#36 a failed picker cannot report an empty list')
  assert.match(String(report.error), /cannot list WSL distributions/)
})

test('reading UTF-16LE as UTF-8 keeps every byte and costs the reader something else', () => {
  // #44 UTF-8 keeps the interleaved NULs. Their cost is budget and missed matches.
  const message = 'grep: Unmatched [, [^, [:, [., or [='
  const bytes = Buffer.from(message, 'utf16le'), decoded = bytes.toString('utf8')
  assert.ok(Buffer.from(decoded, 'utf8').equals(bytes), 'the original bytes survive')
  assert.equal(decoded.length, bytes.length)
  assert.equal(decoded.length, message.length * 2)
  const budget = 300
  const long = Buffer.from('x'.repeat(639), 'utf16le').toString('utf8').slice(0, budget)
  const significant = long.replaceAll('\0', '')
  assert.ok(long.length === budget && significant.length === budget / 2, 'NULs consume half the detail budget')
  assert.equal(significant.length, budget / 2, 'only 150 readable characters')
  assert.equal(decoded.includes('Unmatched'), false)
  assert.equal(/Unmatched|unrecognized/.test(decoded), false, 'NULs hide INVALID_PATTERN diagnostics')
  assert.equal(Buffer.from(decoded, 'utf8').toString('utf16le'), message, 'decoding at the call site suffices')
})
