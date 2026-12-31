// Real probe rows from 2026-10-05 and CI frame 37494104075.
// WSL1 reports blank wchan/syscall and no usable foreground match for both a
// read and a sleep. WSL2's literal w=0 instead means the reader lacks access.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  confirmsTerminalRead, culpritPids, describeRows, parseProbe, probeScript, retryNote, starveNote, starveOf,
  stopScript, FIRST_PROBE_MS, MIN_WAIT_MS, OWN_TERMINAL_WAIT_MS, UNCONFIRMED_WAIT_MS,
} from '../src/host/wsl-bash-starve.ts'

const sample = (...lines: string[]) => parseProbe(lines.join('\n'), 2_000)
const describe = (...lines: string[]) => describeRows(sample(...lines))
const terminal = 'P 18673 18673 18673 S+ w=wait_woken c=1200,300 tty=1 comm=sh role=desc'
const wsl1 = 'P 9303 9303 1 S w= c=800,200 tty=0 comm=sh role=desc'
const wsl1Sleep = 'P 19091 19091 19090 S w= c=400,100 tty=0 comm=sleep role=desc'
const privileged = 'P 18255 18255 18255 S+ w=0 c=900,200 tty=-1 comm=sudo role=desc'
const sleep = 'P 19091 19091 19091 S+ w=hrtimer_nanosleep c=400,100 tty=0 comm=sleep role=desc'
const network = 'P 19479 19479 19479 S w=poll_schedule_timeout.constprop.0 c=600,150 tty=0 comm=curl role=desc'
const running = 'P 19299 19299 19299 Rl+ w= c=700,18000 tty=0 comm=dd role=desc'
const done = 'DSH_PROBE_DONE'

test('a call that timed out after looks that confirmed nothing says what it read', () => {
  const seen = describe(terminal, sleep)
  for (const text of ['sh:S+ w=wait_woken 1tty fg', 'sleep:S+ w=hrtimer_nanosleep 0tty fg']) {
    assert.ok(seen.includes(text), `missing ${text} in ${seen}`)
  }
  assert.equal(describe(running), 'dd:Rl+ w=running 0tty fg', 'blank wait location in state R')
  assert.equal(describe(privileged), 'sudo:S+ w=0 fd-unreadable fg')
  assert.equal(describe(wsl1, wsl1Sleep), 'sh:S w=not-reported 0tty bg; sleep:S w=not-reported 0tty bg')
  for (const row of [wsl1, wsl1Sleep]) assert.equal(starveOf(undefined, sample(row)), undefined, row)
  assert.equal(describe('P not-a-row'), '', 'no valid rows')
  assert.equal(describeRows(undefined), '', 'no reading')
})

test('a kernel that names no foreground job is reported as that, not as a background job', () => {
  assert.equal(describe('P 7 7 -1 S w= c=1,1 tty=0 comm=x role=desc'), 'x:S w=not-reported 0tty no-tpgid')
  assert.equal(describe('P 7 7 8 S+ w=wait_woken c=1,1 tty=1 comm=x role=desc'), 'x:S+ w=wait_woken 1tty bg')
})

test('the readings parse into the fields the rule uses', () => {
  const { rows } = sample(terminal, privileged, sleep)
  for (const [key, values] of [
    ['pid', [18673, 18255, 19091]], ['wchan', ['wait_woken', '0', 'hrtimer_nanosleep']],
    ['ttyFds', [1, -1, 0]], ['syscall', ['', '', '']], // Older probes predate sc=.
  ] as const) assert.deepEqual(rows.map(row => row[key]), values, key)
  assert.equal(rows[2]?.cpuNs, 500, 'add both schedstat numbers')
})

test('the syscall a process is parked in is read and reported, when the kernel says it', () => {
  // On x86-64 a syscall number of zero is read, even when wchan is hidden.
  const { rows } = sample('P 9303 9303 9303 S+ w=0 c=800,200 tty=0 sc=0 comm=sh role=desc')
  assert.equal(rows[0]?.syscall, '0', JSON.stringify(rows[0]))
  const summary = describe('P 9303 9303 9303 S+ w=0 c=800,200 tty=0 sc=35 comm=sleep role=desc')
  assert.equal(summary.includes('sleep:S+ w=0 sc=35 0tty fg'), true, summary)
})

test('a line that is not a row is dropped rather than guessed at', () => {
  const { rows } = sample(done, '', 'P 1 1 1 S+', 'garbage', terminal)
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.pid, 18673)
})

for (const [name, rows, verdict] of [
  ['a process asleep in a terminal read is called what it is', [terminal], 'terminal'],
  ['`sleep` and a network wait are not: the same state, a different sleep location', [sleep, network, running], undefined],
  ['a privileged sleeper whose /proc cannot be read is reported as opaque, never as confirmed', [privileged], 'opaque'],
] as const) {
  test(name, () => {
    for (const row of rows) assert.equal(starveOf(undefined, sample(row)), verdict, row)
  })
}

test('anything gaining CPU rules the answer out, even next to a terminal read', () => {
  const busy = 'P 19091 19091 19091 S+ w=hrtimer_nanosleep c=400,9000 tty=0 comm=sleep role=desc'
  assert.equal(starveOf(sample(terminal, sleep), sample(terminal, busy)), undefined)
})

test('a process that is not the terminal’s foreground job is left alone', () => {
  const background = 'P 20001 20001 18673 S+ w=wait_woken c=1,1 tty=1 comm=sh role=desc'
  assert.equal(starveOf(undefined, sample(background)), undefined)
})

test('polling a terminal counts as a wait only when this tool is the one that made that terminal', () => {
  const polling = 'P 19999 19999 19999 S w=poll_schedule_timeout.constprop.0 c=700,180 tty=1 comm=vim role=desc'
  assert.equal(starveOf(undefined, sample(polling)), undefined, 'ssh may also poll its socket')
  assert.equal(starveOf(undefined, sample(polling), true), 'own-terminal')
  assert.equal(MIN_WAIT_MS['own-terminal'], OWN_TERMINAL_WAIT_MS)
  assert.equal(MIN_WAIT_MS.opaque, UNCONFIRMED_WAIT_MS)
  assert.ok(OWN_TERMINAL_WAIT_MS > UNCONFIRMED_WAIT_MS && OWN_TERMINAL_WAIT_MS <= 3_000, `${OWN_TERMINAL_WAIT_MS}ms`)
  assert.equal(MIN_WAIT_MS.terminal, FIRST_PROBE_MS)
  assert.ok(UNCONFIRMED_WAIT_MS <= 2_000, `${UNCONFIRMED_WAIT_MS}ms`)
})

test('the wrapper this tool made for its own pty is not read as a wait', () => {
  // A 1.5s threshold used to stop a silent sleep 3 because script polls its own pty.
  const wrapper = 'P 26455 26455 26455 S+ w=poll_schedule_timeout.constprop.0 c=700,180 tty=1 comm=script role=desc'
  const inner = 'P 26456 26456 26456 S+ w=hrtimer_nanosleep c=700,180 tty=3 comm=sleep role=desc'
  for (const [rows, own] of [[[wrapper], true], [[wrapper, inner], true], [[wrapper], false]] as const) {
    assert.equal(starveOf(undefined, sample(...rows), own), undefined, `own=${own} ${rows}`)
  }
})

test("a builtin reading the terminal is caught on the shell's own row", () => {
  const shell = 'P 12 12 12 Ss+ w=wait_woken c=82120900,3098300 tty=1 comm=bash role=shell'
  const idle = 'P 12 12 12 Ss+ w=poll_schedule_timeout.constprop.0 c=1,2 tty=0 comm=bash role=shell'
  assert.equal(starveOf(undefined, sample(shell)), 'terminal')
  assert.equal(starveOf(undefined, sample(idle)), undefined)
  assert.equal(starveOf(undefined, sample(idle), true), undefined, 'between commands the shell polls a pipe')
})

test('a stop names the rows that justify it, not the shell that is always in the walk', () => {
  const both = sample('P 12 12 12 Ss+ w=do_wait c=1,2 tty=0 comm=bash role=shell',
    'P 44 44 44 S+ w=wait_woken c=5,6 tty=1 comm=sh role=desc')
  const blockedShell = sample('P 12 12 12 Ss+ w=wait_woken c=5,6 tty=1 comm=bash role=shell')
  assert.deepEqual(culpritPids(both, 'terminal'), [44], 'only the child')
  assert.deepEqual(culpritPids(blockedShell, 'terminal'), [12], 'the shell itself is waiting')
  assert.deepEqual(culpritPids(both, 'terminal').includes(12), false, 'never blame the shell for a child')
})

test('the root plane can confirm a read the process hides from its own user, or rule it out', () => {
  // Missing witnesses cannot clear an unconfirmed wait.
  for (const [row, verdict] of [[terminal, true], [sleep, false], [network, false], [undefined, undefined], [done, undefined]] as const) {
    assert.equal(confirmsTerminalRead(row === undefined ? undefined : sample(row)), verdict, row ?? 'no root plane')
  }
})

test('no rows means the probe saw nothing, which is not evidence of anything', () => {
  assert.equal(starveOf(undefined, sample(done)), undefined)
  assert.equal(starveOf(sample(done), sample(done)), undefined)
})

test('the probe walks descendants of the shell it was given and prints a completion sentinel', () => {
  const script = probeScript(1234)
  // A builtin can block the shell itself. /dev/tty need not resolve to a pts path.
  for (const expected of [
    /^root=1234/, /pgrep -P \$f/, /\/proc\/\$pid\/wchan/, /\/proc\/\$pid\/schedstat/,
    /DSH_PROBE_DONE/, /role=shell/, /grep -c -e pts\/ -e \/dev\/tty/,
  ]) assert.match(script, expected)
  // The old fragment join produced do; and an empty probe with exit 2.
  for (const word of ['do;', 'then;', 'else;']) assert.ok(!script.includes(word), `${word} is a bash syntax error`)
})

test('the stop sequence continues a stopped job before signalling it, and names only the pids it found', () => {
  const script = stopScript([18255, 18256])
  for (const expected of [/kill -CONT \$p 2>\/dev\/null; kill -TERM \$p/, /kill -KILL \$p/, /18255 18256/]) {
    assert.match(script, expected)
  }
  assert.ok(script.indexOf('-CONT') < script.indexOf('-TERM'), 'a stopped process ignores TERM until continued')
})

test('the stop refuses to name anything that is not a real pid', () => {
  assert.equal(stopScript([0, 1, -9, Number.NaN]), 'echo DSH_NOTHING_TO_STOP')
})

test('the note names the doors that exist and says which kind of wait was seen', () => {
  const confirmed = starveNote('terminal', 1_600)
  for (const text of [/tty: true/, /sidebar/, /wait_woken/, /keyboard input nobody is able to type into/]) assert.match(confirmed, text)
  for (const [kind, patterns] of [
    ['opaque', [/no CPU/, /unreadable/]], ['own-terminal', [/pseudo-terminal this call gave it/]],
  ] as const) {
    const note = starveNote(kind, UNCONFIRMED_WAIT_MS)
    for (const pattern of patterns) assert.match(note, pattern, kind)
    assert.doesNotMatch(note, /wait_woken/, `${kind} cannot claim a confirmed read`)
  }
})

test('the retried sentence says the command ran twice, without claiming what the first attempt did', () => {
  const note = retryNote('terminal', 1_250)
  for (const text of [/run once more on a pseudo-terminal/, /done twice/, /1250ms/]) assert.match(note, text)
  assert.match(retryNote('opaque', UNCONFIRMED_WAIT_MS), /unreadable/)
  assert.doesNotMatch(note, /had no effect|did nothing|without running/, 'the first attempt could have written before prompting')
})
