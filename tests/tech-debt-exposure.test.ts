// Keep the argv and stderr policies independent of the portability report.
// Scanning raw prose would also flag explanations of the hazards themselves.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeWslOutput } from '../src/shared/wsl.ts'
import { discover } from './support/discovery.ts'

const repo = join(import.meta.dirname, '..')
const nul = String.fromCharCode(0)

// Preserve line numbers through block comments. Skip generated code and
// dependency directories before descending into the tree.
function sitesMatching(shape: (line: string) => boolean): string[] {
  const hits: string[] = []
  function walk(dir: string) {
    for (const entry of readdirSync(join(repo, dir), { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'lib' || entry.name.startsWith('.')) continue
      const file = dir + '/' + entry.name
      if (entry.isDirectory()) walk(file)
      else if (/\.(ts|mjs|js)$/.test(entry.name)) {
        const source = readFileSync(join(repo, file), 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, text => text.replace(/[^\n]/g, ' '))
        source.split('\n').forEach((line, i) => {
          if (!/^\s*(\/\/|\*)/.test(line) && !/portability-allow/.test(line) && shape(line)) {
            hits.push(`${file}:${i + 1}`)
          }
        })
      }
    }
  }
  for (const root of ['src', 'scripts', 'ci']) walk(root)
  return hits
}

// DEP0190: cmd can split a spaced path or silently interpret & and >.
// Invoke the CLI entry with process.execPath. Keep the child's own reason.
test('A+E: no call site hands an argument list to a command interpreter', () => {
  const hits = sitesMatching(line => /\bshell:\s*(true|process\.platform)/.test(line)
    && /spawn|execFile|fork\(/.test(line))
  assert.deepEqual(hits, [],
    'argv through a shell is re-tokenised by the interpreter — spawn the entry script with no shell. '
      + `Sites found: ${hits.join(', ') || 'none'}`)
})

test('B: no call site discards the reason a child process gave', () => {
  const hits = sitesMatching(line => /stdio:\s*['"]ignore['"]/.test(line))
  assert.deepEqual(hits, [],
    'with stdio ignored the child\'s own sentence is thrown away, so a red run can name only an exit '
      + `number. Capture stderr and print it. Sites found: ${hits.join(', ') || 'none'}`)
})

// ASCII was observed for redirected reg.exe. UTF-16LE models an alternate
// transport. Exercise defaultDistro in separate preloaded children so neither
// response can satisfy the other through cached state.
test('C: a UTF-16LE registry answer still resolves the default distribution', () => {
  const guid = '{ce0fc2a6-29d7-467c-996a-eab37c96b876}'
  const distro = 'Ubuntu-24.04'
  const key = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'
  const first = `\r\n${key}\r\n    DefaultDistribution    REG_SZ    ${guid}\r\n\r\n`
  const second = `\r\n${key}\\${guid}\r\n    DistributionName    REG_SZ    ${distro}\r\n\r\n`

  const query = (encoding: 'text' | 'utf16le') => discover('registry-async', [
    { match: { file: 'reg.exe', argsContains: ['/v', 'DefaultDistribution'] }, code: 0, stdout: { [encoding]: first } },
    { match: { file: 'reg.exe', argsContains: ['/v', 'DistributionName'] }, code: 0, stdout: { [encoding]: second } },
  ])
  const control = query('text')
  assert.equal(control.distro, distro,
    `the ASCII registry answer this build produces must resolve (got ${JSON.stringify(control.distro)})`)
  const utf16 = query('utf16le')
  assert.equal(utf16.distro, distro,
    `a UTF-16LE registry answer must resolve the default distribution. Got ${JSON.stringify(utf16.distro)}. `
    + 'Decoding a pipe as UTF-8 can silently empty the distro picker.')
})

// This is a helper-level control. NUL-delimited paths normally use raw
// buffers. A decoder must check NUL placement before choosing UTF-16LE.
test('D: a NUL inside a UTF-8 stream does not flip the decode to UTF-16LE', () => {
  const message = `Error${nul}: invalid path`
  const utf8 = Buffer.from(message, 'utf8')

  assert.equal(utf8.includes(0), true, 'the fixture contains a NUL byte')
  assert.equal(utf8.toString('utf8'), message, 'the fixture round-trips as UTF-8')

  const decoded = decodeWslOutput(utf8)
  assert.equal(decoded, message,
    'decodeWslOutput must not read a NUL-bearing UTF-8 stream as UTF-16LE: '
      + `${JSON.stringify(decoded)} (${decoded.length} characters from ${utf8.length} bytes)`)

  const listingText = `/home/me/a${nul}/home/me/b${nul}`
  const listing = Buffer.from(listingText, 'utf8')
  assert.equal(decodeWslOutput(listing), listingText,
    'a find -print0 / grep -Z style listing must survive the heuristic')

  const realUtf16 = Buffer.from(listingText, 'utf16le')
  assert.equal(decodeWslOutput(realUtf16), listingText,
    'a real UTF-16LE stream must decode — the guard must stay structural, not become a constant')
})
