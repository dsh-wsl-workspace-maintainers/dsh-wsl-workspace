// The real PTY lives in bash-session-real. Here we can inspect the exact
// wire command and replay bytes captured from prompts and man pages.
import test from 'node:test'
import assert from 'node:assert/strict'
import { normaliseTtyOutput, wrapForTty } from '../src/host/wsl-bash-tty.ts'

const payload = (wire: string) => /printf %s '([^']+)' \| base64 -d/.exec(wire)?.[1]

test('the wrapper travels as one line and carries the stty inside the pty', () => {
  const wrapped = wrapForTty("echo it's $(date) >&2")
  assert.ok(!wrapped.includes('\n'), 'a frame is one line, or the shell runs it as two commands')
  assert.ok(wrapped.startsWith('script -qec '), wrapped)
  const inner = payload(wrapped)
  assert.ok(inner !== undefined, `no payload in ${wrapped}`)
  assert.equal(Buffer.from(inner, 'base64').toString('utf8'),
    "stty rows 24 cols 80 2>/dev/null; echo it's $(date) >&2",
    'stty set outside the pty was measured to leave `stty size` answering 0 0')
})

test('the wrapper carries the quoting a real command contains, unchanged', () => {
  const command = `printf '%s\\n' "a'b" '$HOME'; grep -e 'x[^\\]]' /etc/hosts`
  const inner = payload(wrapForTty(command)) ?? ''
  assert.equal(Buffer.from(inner, 'base64').toString('utf8'), `stty rows 24 cols 80 2>/dev/null; ${command}`)
})

test('a pty’s bytes are folded back into plain text', () => {
  // Bold doubles the glyph. Underlining writes an underscore first.
  for (const [raw, expected, reason] of [
    ['a\r\nb\r\nc\n', 'a\nb\nc\n'],
    ['[sudo] password: \r\r\nsudo: no password\r\n', '[sudo] password: \nsudo: no password\n', 'script writes the CR of a prompt line twice'],
    ['\x1b[?1049h\x1b[1;1Hcleared\x1b[K\n', 'cleared\n', 'CSI in, CSI out'],
    ['\x1b]0;title\x07prompt\n', 'prompt\n', 'OSC including the window title'],
    ['oops: no such file\n', 'oops: no such file\n', 'positive control: ordinary stderr is untouched'],
    ['N\bNA\bAM\bME\bE\n', 'NAME\n', 'overstrike bold, as measured'],
    ['l\bls\bs\n', 'ls\n', 'the doubled glyph man really writes'],
    ['[_\bO_\bP]', '[OP]', 'overstrike underline, as measured'],
    ['a\b', '', 'a dangling backspace takes its left neighbour, as a terminal would'],
  ] as const) assert.equal(normaliseTtyOutput(raw), expected, reason)
})
