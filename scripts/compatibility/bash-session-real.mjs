// #51. Exercise the persistent shell on both kernels and both planes.
// The real PTY keyboard and persistent-PTY control each boot separately.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { detachedSession } from '../../tests/support/profile-fixture.mjs'
import { load } from './plane.mjs'
import {
  distro, frame, hostContext, linuxHome, mount, mountSession, mountShell,
  observations, render, sessionCwd, shellExecutor, terminalHost, username,
} from './host-services.mjs'

const { check, results, passed } = observations()
const ctx = await hostContext()
await mountShell(ctx, await shellExecutor(), 20_000, 1024 * 1024)

// Record the producer request and exercise its run() below. G5 separately
// checks the real registry, including the detached owner's refusal.
let jobRequest
ctx.provide?.('jobs', {
  start: (request) => {
    jobRequest = request
    return 'job-dsh-session-real'
  },
})
const { fiber: sessionFiber, tool } = await mountSession(ctx)
check('bash tool registered by the plugin', tool !== undefined, `ctx.tools.get('bash') -> ${typeof tool}`)
if (tool === undefined) {
  console.log('bash-session-real: RED — nothing to call; the driver would prove nothing')
  process.exit(1)
}

// Keep agent scopes separate. An effect runs setup immediately and the
// agent-ending cell must find and invoke the returned disposer.
async function makeOwner(id) {
  const collected = []
  return {
    id, disposers: collected,
    // The native workingDirectory service projects the session's event history.
    session: await detachedSession(ctx, `${id}-session`, sessionCwd),
    ctx: {
      on: () => () => {},
      effect: (setup) => {
        const disposer = setup?.()
        if (typeof disposer === 'function') collected.push(disposer)
        return () => {}
      },
    },
  }
}
const owner = await makeOwner('agent-bash-session')

// WSL1 can consume the entire keyboard deadline. Sharing one abort
// signal across the file used to cut off 28 later checks on that kernel.
function budget(agent, options = {}) {
  const asked = Number.isInteger(options.timeoutMs) ? options.timeoutMs : 120_000
  return { signal: AbortSignal.timeout(asked + 60_000), agent }
}

const renderedBodies = []

/** One tool call, timed, with the text the model would read. */
async function call(command, options = {}, agent = owner) {
  const started = Date.now()
  const args = { command, description: 'compatibility driver: session bash', ...options }
  const value = await tool.execute(args, budget(agent, args))
  const rendered = render(tool, args, value)
  renderedBodies.push(rendered)
  return { ms: Date.now() - started, value, text: String(value?.stdout?.text ?? ''), rendered }
}

// The restart note can hide the watchdog clause in the log tail.
function clause(rendered) {
  const match = /\[the check for a command waiting on a keyboard (looked and read[^\]]*|could not run[^\]]*)\]/.exec(rendered)
  return match === null ? '' : match[1].replace(/^looked and read \(([^)]*)\): /, 'fields $1: ')
}

// Read the three facts independently of the product. WSL1 may expose
// a terminal with no usable wchan or foreground group (frame 37494104075).
function witnessIn(rendered) {
  const text = clause(rendered)
  if (text === '' || text.startsWith('could not run')) return false
  return text.split('; ').some(row => /\bfg$/.test(row)
    && /\bw=wait_woken\b/.test(row) && /\b[1-9]\d*tty\b/.test(row))
}

// Bracketed patterns exclude pgrep itself. A missing census must never
// count as zero processes, even when pgrep exits 1 for a genuine zero.
function probeCount(pattern) {
  const out = String(spawnSync('wsl.exe', ['-d', distro, '-u', username, '-e', 'bash', '-c',
    `echo COUNT=$(pgrep -c -f '${pattern}')`], { encoding: 'utf8', timeout: 30_000 }).stdout ?? '')
  const match = /COUNT=(\d+)/.exec(out)
  return match === null ? NaN : Number(match[1])
}

try {
  const first = await call('echo SESSION_$(( 13 * 7 ))')
  check('computed answer came back', first.text.includes('SESSION_91'), `${first.ms}ms ${first.text.trim().slice(0, 40)}`)
  check('it settled well inside the old hang', first.ms < 8_000, `${first.ms}ms`)
  check('the tool reports the host result shape', first.value?.kind === 'foreground'
    && typeof first.value?.stdout?.text === 'string' && typeof first.value?.exitCode === 'number',
  JSON.stringify(Object.keys(first.value ?? {})))

  const cd = await call('cd /tmp && pwd')
  check('cd takes effect', cd.text.trim() === '/tmp', JSON.stringify(cd.text))
  const after = await call('pwd')
  check('the working directory survives into the next call', after.text.trim() === '/tmp', JSON.stringify(after.text))

  await call('export DSH_SESSION_VAR=kept_$(( 6 * 7 ))')
  const read = await call('echo READ=$DSH_SESSION_VAR')
  check('an exported variable survives into the next call', read.text.includes('READ=kept_42'), JSON.stringify(read.text))

  const failing = await call('false')
  check('a nonzero exit is reported, not thrown', failing.value?.exitCode === 1 && failing.value?.timedOut === false,
    `exitCode=${failing.value?.exitCode}`)

  const cjk = await call('printf "中文_OK_$(( 2 * 3 ))\\n"')
  check('multi-byte output is intact', cjk.text.includes('中文_OK_6'), JSON.stringify(cjk.text))

  const history = await call('echo bang!_$(( 1 * 2 ))')
  check('a bare ! does not wedge the shell', history.text.includes('bang!_2'), `exitCode=${history.value?.exitCode}`)

  // sudoers varies. Only boundedness is portable.
  const sudo = await call('sudo -n true')
  check('sudo returns bounded, whatever its policy', sudo.ms < 8_000 && sudo.value?.timedOut === false,
    `${sudo.ms}ms exitCode=${sudo.value?.exitCode}`)

  const alive = await call('echo STILL_$(( 21 * 2 ))')
  check('the session is usable afterwards', alive.text.includes('STILL_42'), `${alive.ms}ms`)

  // Inspect rendered stderr too. A filter that drops every error must fail.
  const noisy = await call('echo oops >&2')
  check("the command's own stderr still reaches the model", noisy.rendered.includes('[stderr]')
    && noisy.rendered.includes('oops'), JSON.stringify(noisy.rendered.slice(0, 60)))

  // Timeout must neither replay effects nor make the next call wait on sleep.
  const marker = `/tmp/dsh-session-real-${process.pid}.count`
  // Create the file first to distinguish a dropped command from a missing marker.
  const prep = await call(`: > ${marker}; echo PREP_$(( 3 * 7 ))`)
  check('the count marker exists before the timed-out frame', prep.text.includes('PREP_21'),
    `${prep.ms}ms exitCode=${String(prep.value?.exitCode)}`)
  const slow = await call(`echo run >> ${marker}; sleep 6`, { timeoutMs: 2_000 })
  check('a slow command reports its own deadline, not a hang', slow.value?.timedOut === true
    && slow.rendered.includes('[timed out after 2000ms]'), `${slow.ms}ms ${JSON.stringify(slow.rendered.slice(0, 40))}`)
  const counted = await call(`wc -l < ${marker}`)
  // Accept one execution, or zero if bash never read the frame. A blank is not a count.
  const count = counted.text.trim()
  check('a timed-out command never ran twice', /^[01]$/.test(count),
    `count=${JSON.stringify(counted.text.trim())} read at ${counted.ms}ms`
    + ` timedOut=${String(counted.value?.timedOut)} exit=${String(counted.value?.exitCode)}`
    + ' (2 would be a replayed frame, 0 that bash never read it)')

  const controller = new AbortController()
  setTimeout(() => controller.abort(), 1_500)
  let abortName = 'returned without throwing'
  try {
    await tool.execute({ command: 'sleep 20', description: 'compatibility driver: cancel' },
      { signal: controller.signal, agent: owner })
  } catch (error) {
    abortName = String(error?.name ?? error)
  }
  check('a cancelled call aborts in the host’s shape', abortName === 'AbortError', abortName)
  const afterCancel = await call('echo AFTER_CANCEL_$(( 2 * 3 ))')
  check('the next call is prompt after a cancel', afterCancel.text.includes('AFTER_CANCEL_6') && afterCancel.ms < 3_000,
    `${afterCancel.ms}ms`)
  await call(`rm -f ${marker}`)

  // Read the local premise first. A piped interactive shell can still have a controlling tty.
  const cttyProbe = await call('ps -o tty= -p $$; echo FLAGS=$-', { timeoutMs: 8_000 })
  const cttyName = (cttyProbe.text.trim().split('\n')[0] ?? '').trim()
  // Both tty1 on WSL1 and pts/N on WSL2 count. Only ?? means no terminal.
  const hasCtty = cttyName !== '' && cttyName !== '??'
  check('the controlling-terminal premise is read, not assumed',
    cttyName === '??' || hasCtty,
  JSON.stringify({ tty: cttyName, hasCtty, flags: /\bFLAGS=(\S+)/.exec(cttyProbe.text)?.[1] }))
  // Use an unlisted command so a keyword rule cannot pass this probe.
  const starved = await call(`sh -c 'read x < /dev/tty; echo GOT=$?'`, { timeoutMs: 20_000 })
  // Either an actual stop or actionable rows justify demanding early intervention.
  const canAct = hasCtty && (/first attempt was stopped|waiting for keyboard input/.test(starved.rendered)
    || witnessIn(starved.rendered))
  check('a command waiting for the keyboard is stopped and answered, not left to its deadline',
    !hasCtty
      ? (starved.value?.timedOut === false && starved.ms < 8_000)
      : canAct
        ? (starved.value?.timedOut === false && starved.text.includes('GOT=')
          && /first attempt was stopped/.test(starved.rendered))
        : (starved.value?.timedOut === true && clause(starved.rendered) !== ''),
  JSON.stringify({
    tty: cttyName, branch: !hasCtty ? 'no-ctty' : canAct ? 'reading-acts' : 'reading-declares',
    ms: starved.ms, exit: starved.value?.exitCode, clause: clause(starved.rendered).slice(0, 150),
  }))
  // A repeated command can repeat side effects. The model must be told explicitly.
  const announcedTwice = /run once more on a pseudo-terminal/.test(starved.rendered)
    && /done twice/.test(starved.rendered)
  check('the re-run is announced as a second execution',
    hasCtty && canAct ? announcedTwice : !/run once more on a pseudo-terminal/.test(starved.rendered),
  JSON.stringify({ hasCtty, canAct, announcedTwice, head: starved.rendered.slice(0, 90) }))
  // Bash 5.1 can use an alarm around a blocking terminal read, so its
  // kernel wait resembles an indefinite read until the builtin returns.
  const timedBuiltin = await call('read -t 2 x < /dev/tty; echo TIMED_READ_RC=$?', { timeoutMs: 8_000 })
  const timedBuiltinStatus = Number(/TIMED_READ_RC=(\d+)/.exec(timedBuiltin.text)?.[1])
  check('a builtin terminal read can reach its own timeout without a shell restart',
    timedBuiltin.value?.timedOut === false && !/first attempt was|shell was restarted/.test(timedBuiltin.rendered)
    && (hasCtty ? timedBuiltinStatus > 128 && timedBuiltin.ms >= 1_750 : timedBuiltinStatus === 1),
  JSON.stringify({ hasCtty, ms: timedBuiltin.ms, status: timedBuiltinStatus, body: timedBuiltin.rendered.slice(-160) }))
  // Shorten subsequent waits only where the kernel supplied no actionable evidence.
  const waitAskMs = canAct ? 20_000 : 8_000
  // Silent sleep is a negative control for the keyboard watchdog.
  const sleeping = await call('sleep 4; echo SLEPT_RIGHT', { timeoutMs: 20_000 })
  check('a command that is merely quiet is not stopped',
    sleeping.value?.timedOut === false && sleeping.text.includes('SLEPT_RIGHT')
    && !/first attempt was stopped/.test(sleeping.rendered) && sleeping.ms > 3_500,
  JSON.stringify({ ms: sleeping.ms, exit: sleeping.value?.exitCode, tail: sleeping.rendered.slice(-40) }))
  // sudo can hide /proc entries. The terminal path must still bound a privileged wait.
  const password = await call('sudo true', { timeoutMs: 25_000 })
  check('a privileged wait comes back inside its budget and never on the deadline',
    password.value?.timedOut === false && password.ms < 20_000,
  JSON.stringify({ ms: password.ms, exit: password.value?.exitCode, tail: password.rendered.slice(-46) }))
  const asked = /sudo: (a password is required|no password was provided)/.test(password.rendered)
  const told = /sudo asked for a password/.test(password.rendered)
  check('a password sudo cannot be given is explained, not just reported', asked === told,
    JSON.stringify({ asked, told, tail: password.rendered.slice(-56) }))
  // A veto forbids the retry even when the original command blocks.
  const vetoed = await call(`sh -c 'read x < /dev/tty; echo GOT=$?'`, { tty: false, timeoutMs: waitAskMs })
  check('tty:false vetoes the re-run and keeps the command on the pipe',
    !hasCtty ? !/run once more on a pseudo-terminal/.test(vetoed.rendered)
      : canAct ? (!/run once more on a pseudo-terminal/.test(vetoed.rendered)
        && !vetoed.text.includes('GOT=') && /waiting for keyboard input/.test(vetoed.rendered))
        : (!/run once more on a pseudo-terminal/.test(vetoed.rendered)
          && vetoed.value?.timedOut === true && clause(vetoed.rendered) !== ''),
  JSON.stringify({ hasCtty, canAct, ms: vetoed.ms, exit: vetoed.value?.exitCode,
    clause: clause(vetoed.rendered).slice(0, 150) }))
  // A builtin blocks the shell itself and needs a restart, unlike a blocked child.
  const builtinRead = await call(`read -r line < /dev/tty; echo LINE=[$line]`, { timeoutMs: waitAskMs })
  check('a builtin that reads the terminal is ended and re-run, not left to the deadline',
    !hasCtty ? !/ended by restarting the shell/.test(builtinRead.rendered)
      : canAct ? (builtinRead.value?.timedOut === false && builtinRead.text.includes('LINE=[]')
        && /ended by restarting the shell/.test(builtinRead.rendered))
        : (builtinRead.value?.timedOut === true && clause(builtinRead.rendered) !== ''),
  JSON.stringify({ hasCtty, canAct, ms: builtinRead.ms, timedOut: builtinRead.value?.timedOut,
    text: builtinRead.text.trim().slice(0, 20),
    clause: clause(builtinRead.rendered).slice(0, 150) }))

  const pty = await call('stty size; tty', { timeoutMs: 8_000, tty: true })
  const [sizeLine = '', ttyLine = ''] = pty.text.trim().split('\n')
  check('the escalated pty has a real size and name', sizeLine.trim() === '24 80' && ttyLine.startsWith('/dev/pts/'),
    JSON.stringify(pty.text.trim()))
  // Only a failed escalated call should advise retrying on the ordinary pipe.
  const misbehaved = await call('exit 7', { tty: true, timeoutMs: 8_000 })
  check('an unforeseen failure of an escalated call names the layer and the check',
    misbehaved.value?.exitCode === 7 && /pseudo-terminal/.test(misbehaved.rendered)
    && /tty: false/.test(misbehaved.rendered) && !/pseudo-terminal/.test(pty.rendered),
  JSON.stringify({ exit: misbehaved.value?.exitCode, tail: misbehaved.rendered.slice(-70) }))

  // man on a PTY overstrikes letters with backspaces.
  const overstruck = await call("printf 'N\\bNA\\bAM\\bME\\bE\\n'", { timeoutMs: 8_000, tty: true })
  check('a pty’s overstrike is folded before the model reads it',
    overstruck.text === 'NAME\n',
    JSON.stringify({ raw: overstruck.text, exit: overstruck.value?.exitCode }))
  // A wrapper must not hide the blocked foreground process.
  const nested = await call(`bash -c 'read x < /dev/tty; echo GOT=$?'`, { timeoutMs: waitAskMs })
  check('a waiting command inside a wrapper is caught without reading a single word',
    !hasCtty ? !/first attempt was stopped/.test(nested.rendered)
      : canAct ? (nested.value?.timedOut === false && nested.text.includes('GOT=')
        && /first attempt was stopped/.test(nested.rendered))
        : (nested.value?.timedOut === true && clause(nested.rendered) !== ''),
  `${nested.ms}ms exit=${nested.value?.exitCode} canAct=${canAct} :: ${JSON.stringify(clause(nested.rendered).slice(0, 150))}`)
  // An actionable wait must stop well before the long requested deadline.
  const longAskMs = canAct ? 60_000 : 8_000
  const longAsked = await call(`sh -c 'read x < /dev/tty; echo GOT=$?'`, { timeoutMs: longAskMs })
  check('a longer deadline does not buy a keyboard wait back',
    !hasCtty ? (longAsked.value?.timedOut === false && !/first attempt was stopped/.test(longAsked.rendered))
      : canAct ? (longAsked.ms < 20_000 && longAsked.value?.timedOut === false
        && /first attempt was stopped/.test(longAsked.rendered))
        : (longAsked.ms >= longAskMs && longAsked.value?.timedOut === true
          && clause(longAsked.rendered) !== '' && !/first attempt was stopped/.test(longAsked.rendered)),
  JSON.stringify({ canAct, ms: longAsked.ms, asked: longAsked.value?.timeoutMs,
    exit: longAsked.value?.exitCode, clause: clause(longAsked.rendered).slice(0, 150) }))
  // A pager stays on the pipe. Test its shape independently of locale and installed man pages.
  const stays = await call('man ls > /dev/null 2>&1; echo RC=$?; tty', { timeoutMs: 8_000 })
  check('a pager or report keeps the ordinary pipe unless the call asks',
    stays.text.includes('not a tty') && stays.text.includes('RC=0')
    && stays.value?.timedOut === false && stays.value?.aborted !== true
    && !/first attempt was stopped/.test(stays.rendered),
  JSON.stringify({ ms: stays.ms, tail: stays.text.replace(/\s+/g, ' ').slice(-32) }))
  // The loop warning must not suppress the next execution. Success resets the streak.
  const repeatOne = await call("sh -c 'exit 41'", {})
  const repeatTwo = await call("sh -c 'exit 41'", {})
  await call('true', {})
  const repeatThree = await call("sh -c 'exit 41'", {})
  check('a repeated failure says it is a repeat and a success clears the count',
    !/has failed/.test(repeatOne.rendered) && /has failed 2 times/.test(repeatTwo.rendered)
    && !/has failed/.test(repeatThree.rendered),
    JSON.stringify({ first: /has failed/.test(repeatOne.rendered),
      second: /has failed 2 times/.test(repeatTwo.rendered), afterSuccess: /has failed/.test(repeatThree.rendered) }))
  // A terminal timeout need not rebuild the persistent shell.
  const ptyTimeout = await call('sleep 5', { tty: true, timeoutMs: 1_000 })
  const claimedRecovery = /shell was restarted to recover/.test(ptyTimeout.rendered)
  // Accept both complete and partial restoration disclosures as restart evidence.
  const actuallyRestarted = /was restarted (and its directory|; not restored:)/.test(ptyTimeout.rendered)
  check('a timed-out call says a restart only when the session had one',
    ptyTimeout.value?.timedOut === true && claimedRecovery === actuallyRestarted,
    JSON.stringify({ claimedRecovery, actuallyRestarted, timedOut: ptyTimeout.value?.timedOut }))
  // Even an inconclusive kernel reading must be disclosed.
  const looked = await call('sleep 3', { timeoutMs: 1_500 })
  check('a timed-out call carries the reading it took',
    looked.value?.timedOut === true && clause(looked.rendered) !== '',
  JSON.stringify(clause(looked.rendered).slice(0, 150) || looked.rendered.slice(-150)))

  // A prompt after partial output still needs protection.
  const compound = await call(`printf 'x\\n'; sh -c 'read y < /dev/tty; echo GOT=$?'`, { timeoutMs: waitAskMs })
  check('a wait after some output is still caught',
    !hasCtty ? (compound.text.includes('x') && compound.text.includes('GOT='))
      : canAct ? (compound.text.includes('x') && compound.text.includes('GOT=') && compound.ms < 20_000
        && /first attempt was stopped/.test(compound.rendered))
        : (compound.text.includes('x') && compound.value?.timedOut === true
          && clause(compound.rendered) !== '' && !/first attempt was stopped/.test(compound.rendered)),
  JSON.stringify({ canAct, ms: compound.ms, exit: compound.value?.exitCode,
    text: compound.text.replace(/\s+/g, ' ').trim().slice(0, 24),
    clause: clause(compound.rendered).slice(0, 150) }))
  // Verify which /proc field the tool actually disclosed.
  check('the reading names the /proc field it came from',
    /\/proc\/<pid>\/(wchan|syscall)/.test(vetoed.rendered)
    && (canAct ? /wait_woken/.test(vetoed.rendered) : clause(vetoed.rendered) !== ''),
  JSON.stringify({ canAct, clause: clause(vetoed.rendered).slice(0, 150) || vetoed.rendered.slice(0, 80) }))
  // A live display cannot use the pipe and must fail promptly.
  const refuses = await call('top', {})
  check('a live display without a terminal refuses at once rather than waiting',
    refuses.ms < 15_000 && /failed tty get/.test(refuses.rendered) && refuses.value?.exitCode === 1,
    JSON.stringify({ ms: refuses.ms, exit: refuses.value?.exitCode, tail: refuses.rendered.replace(/\s+/g, ' ').slice(-46) }))

  // Resolve relative paths from the session directory, not the previous command.
  await call(`mkdir -p "${linuxHome}/dsh-session-real-relative"`)
  const relative = await call('pwd', { workdir: 'dsh-session-real-relative' })
  check('a relative workdir resolves against the session directory', relative.text.trim() === `${linuxHome}/dsh-session-real-relative`,
    JSON.stringify(relative.text.trim()))
  const missing = await call('pwd', { workdir: 'dsh-session-real-does-not-exist' })
  check('an unresolvable workdir fails loudly, in bash’s own words', missing.value?.exitCode !== 0
    && /No such file or directory/.test(missing.rendered), JSON.stringify(missing.rendered.slice(0, 80)))
  await call(`rmdir "${linuxHome}/dsh-session-real-relative"`)

  // Input must reach the command and leave the framing channel usable.
  await call(`cd "${linuxHome}"`)
  const fed = await call('cat; echo RC=$?', { stdin: 'STDIN_LINE_1\nSTDIN_LINE_2\n' })
  check('a command reads the caller’s stdin, and the record still settles after it',
    fed.text.includes('STDIN_LINE_1') && fed.text.includes('STDIN_LINE_2') && fed.value?.exitCode === 0,
    `${fed.ms}ms ${JSON.stringify(fed.text.trim().slice(0, 60))}`)
  const afterFed = await call('echo AFTER_STDIN_$(( 4 * 4 ))')
  check('the session’s stdin was not consumed by the command', afterFed.text.includes('AFTER_STDIN_16'),
    JSON.stringify(afterFed.text.trim().slice(0, 40)))

  // script must forward stdin to the escalated PTY too.
  const fedTty = await call('read x; echo GOT=$x', { tty: true, stdin: 'typed-by-stdin\n' })
  check('stdin reaches a command on the escalated pseudo-terminal too',
    /GOT=typed-by-stdin/.test(fedTty.text) && fedTty.value?.exitCode === 0,
    `${fedTty.ms}ms ${JSON.stringify(fedTty.text.trim().slice(0, 200))}`)

  // Oversized input must fail before launch. Silent truncation changes the command.
  let refusal = ''
  try {
    await call('cat', { stdin: 'x'.repeat(32 * 1024 + 1) })
    refusal = '(no error thrown)'
  } catch (error) {
    refusal = String(error?.message ?? error)
  }
  check('an input over the frame ceiling is refused, not truncated',
    /32768-byte ceiling/.test(refusal) && /nothing was truncated/.test(refusal),
    JSON.stringify(refusal.slice(0, 120)))

  // Test each descriptor independently. A truncated head and a plausible
  // path alone once hid clipped tails and protocol echoes on stderr (#79).
  async function overflow(command, channel, label) {
    const { value, rendered } = await call(command, { timeoutMs: 30_000 })
    const { spillPath: path, truncated } = value?.[channel] ?? {}
    const body = path ? readFileSync(path, 'utf8') : ''
    const fileLines = body.trim() ? body.trim().split('\n').length : 0
    const echo = body.includes('__DSH_WSL_BASH')
    const note = rendered.includes('[the path above holds the whole stream')
    const ok = truncated === true && typeof path === 'string' && path.length > 0
      && rendered.includes(`[${label} truncated; full output: ${path}]`)
      && note && fileLines === 200_000 && !echo
    return [ok, JSON.stringify({ spill: path, fileLines, truncated, echo, note })]
  }
  check('large output spills the whole stream and says where',
    ...await overflow('seq 1 200000', 'stdout', 'output'))
  check('a stderr stream over the cap spills the whole stream, and the body names the file',
    ...await overflow('seq 1 200000 >&2', 'stderr', 'stderr'))

  // The reader once dropped every NUL in the stderr chunk, including user data.
  const nulOut = await call(`printf 'a\\000b\\n'`)
  const nulErr = await call(`printf 'a\\000b\\n' >&2`)
  check('a NUL byte is data on both streams', nulOut.text === 'a\u0000b\n' && nulErr.value?.stderr?.text === 'a\u0000b\n',
    `stdout=${JSON.stringify(nulOut.text)} stderr=${JSON.stringify(nulErr.value?.stderr?.text)}`)

  // Journal state must survive a restart, including shell options and definitions.
  await call("alias dshrealalias='echo ALIAS_OK_7'; set -o allexport; shopt -s nocasematch; dshrealfn() { echo FN_OK_9; }")
  const wedged = await call('sleep 4', { timeoutMs: 1_500 })
  check('the restart says what it restored', wedged.rendered.includes('[the shell was restarted'),
    JSON.stringify(wedged.rendered.slice(-90)))
  const restored = await call("alias dshrealalias >/dev/null 2>&1 && dshrealalias; dshrealfn; shopt -q nocasematch && echo SHOPT_OK_5; set -o | grep -q '^allexport[[:space:]]\\+on' && echo SET_OK_3")
  check('alias, function, shopt and set options survive a restart', restored.text.includes('ALIAS_OK_7')
    && restored.text.includes('FN_OK_9') && restored.text.includes('SHOPT_OK_5') && restored.text.includes('SET_OK_3'),
  JSON.stringify(restored.text.trim()))

  // The cap is per function. Startup definitions alone can exceed 65,536 bytes.
  const mixed = await call('big=$(printf "x%.0s" $(seq 1 70000)); eval "dshhugefn() { : $big; }"; '
    + 'dshsmallfn() { echo SMALL_OK_6; }; declare -f dshhugefn | wc -c')
  const hugeBytes = Number((mixed.text.match(/^\s*(\d+)/) ?? [])[1] ?? '0')
  const bigRestart = await call('sleep 4', { timeoutMs: 1_500 })
  const named = /not restored: functions dshhugefn\(\d+\)([^.\n]*)\(over the \d+ byte cap/.test(bigRestart.rendered)
  const keptBack = await call('dshsmallfn')
  check('a function over the cap is named, and the others still come back',
    hugeBytes > 65_536 && named && keptBack.text.includes('SMALL_OK_6'),
    `huge=${hugeBytes}B note=${JSON.stringify(bigRestart.rendered.slice(-160))} kept=${JSON.stringify(keptBack.text.trim().slice(0, 40))}`)
  await call('unset -f dshhugefn dshsmallfn 2>/dev/null; true')

  // The PTY retry must carry the original rebuild’s omissions.
  await call('big=$(printf "x%.0s" $(seq 1 70000)); eval "dshhugefn2() { : $big; }"')
  const starveReport = await call('read -r line < /dev/tty; echo LINE=[$line]', { timeoutMs: waitAskMs })
  // The omission is invariant even on kernels unable to diagnose the read early.
  check('a rebuild triggered by a terminal wait reports what it could not restore',
    /not restored: functions dshhugefn2\(\d+\)/.test(starveReport.rendered)
    && (canAct
      ? /waiting for a keyboard|ran twice|pseudo-terminal/i.test(starveReport.rendered)
      : clause(starveReport.rendered) !== '' && starveReport.value?.timedOut === true),
    JSON.stringify({ canAct, clause: clause(starveReport.rendered).slice(0, 90),
      tail: starveReport.rendered.slice(-120) }))
  await call('unset -f dshhugefn2 2>/dev/null; true')

  // setsid escapes ordinary process cleanup. An unrelated sleep must survive the reaper.
  const control = spawn('wsl.exe', ['-d', distro, '-u', username, '-e', 'bash', '-c',
    'exec sleep 41'], { stdio: 'ignore' }) // portability-allow: a control process nobody reads and nobody checks; the driver holds its lifetime open on purpose
  await call('setsid sleep 35 & disown; echo DETACHED=$!')
  const beforeReap = probeCount('sleep[ ]35')
  const reaped = await call('sleep 4', { timeoutMs: 1_500 })
  const afterReap = probeCount('sleep[ ]35')
  const controlAlive = probeCount('sleep[ ]41')
  check('a detached child of the session is reaped on restart', /detached process/.test(reaped.rendered)
    && beforeReap >= 1 && afterReap === 0 && controlAlive >= 1,
  JSON.stringify({ note: reaped.rendered.slice(-70), beforeReap, afterReap, controlAlive }))
  control.kill()
  spawnSync('wsl.exe', ['-d', distro, '-u', username, '-e', 'bash', '-c',
    "pkill -f 'sleep[ ]35'; true"], { timeout: 20_000 })

  // The measured idle baseline was 3.4 MB RSS. Allow for distribution startup scripts.
  const memory = await call('printf "%s %s" "$(ps -o rss= -p $$ | tr -d " ")" "$(pgrep -c -x bash)"')
  const [rssKb] = memory.text.trim().split(/\s+/)
  check('the session shell stays inside its memory bound', Number(rssKb) > 0 && Number(rssKb) < 20_480,
    `rss=${rssKb} kB (bound 20480, measured floor 3372)`)

  // Two owners start at the same location. Only A has changed its shell state.
  const ownerB = await makeOwner('agent-bash-session-b')
  await call('cd /tmp && export DSHISO=from_A_$(( 6 * 7 ))')
  const foreign = await call('pwd; echo ISO=[$DSHISO]', {}, ownerB)
  check('a second agent does not inherit the first one’s directory or exports',
    !foreign.text.includes('from_A_42') && !foreign.text.startsWith('/tmp'),
  JSON.stringify(foreign.text.trim().slice(0, 60)))
  const ownBack = await call('pwd; echo ISO=$DSHISO')
  check('the first agent still has its own state afterwards', ownBack.text.includes('/tmp')
    && ownBack.text.includes('ISO=from_A_42'), JSON.stringify(ownBack.text.trim().slice(0, 60)))

  // One shell admits one in-flight frame. Neither call may consume the other’s answer.
  const [one, two] = await Promise.all([
    call('echo ONE_$(( 2 + 2 ))'),
    call('echo TWO_$(( 4 + 4 ))'),
  ])
  check('two calls in one flight settle serially, each with its own answer',
    one.text.includes('ONE_4') && !one.text.includes('TWO_') && two.text.includes('TWO_8')
    && !two.text.includes('ONE_'),
  JSON.stringify({ one: one.text.trim().slice(0, 24), two: two.text.trim().slice(0, 24) }))

  // A’s rebuild must not reap detached children bearing B’s session identifier.
  await call('setsid sleep 37 & disown; echo B_DETACHED=$!', {}, ownerB)
  const beforeForeignReap = probeCount('sleep[ ]37')
  const aRebuild = await call('sleep 4', { timeoutMs: 1_500 })
  const afterForeignReap = probeCount('sleep[ ]37')
  check('a rebuild reaps only the session that owns the token',
    beforeForeignReap >= 1 && afterForeignReap >= 1 && /detached process|the shell was restarted/.test(aRebuild.rendered),
  JSON.stringify({ beforeForeignReap, afterForeignReap, note: aRebuild.rendered.slice(-58) }))
  const bAlive = await call('echo B_STILL_$(( 3 * 9 ))', {}, ownerB)
  check('the other agent’s shell answered through its own rebuild', bAlive.text.includes('B_STILL_27'),
    JSON.stringify(bAlive.text.trim().slice(0, 40)))

  // The background command must reach the producer and stay out of the foreground shell.
  const bgArgs = { command: 'echo BG_$(( 6 * 7 ))', description: 'compatibility driver: background arm', run_in_background: true }
  const bg = await tool.execute(bgArgs, budget(owner, bgArgs))
  const bgText = render(tool, bgArgs, bg)
  check('run_in_background hands off to the jobs producer', bg?.kind === 'background'
    && bg?.jobId === 'job-dsh-session-real' && bgText === 'started background job job-dsh-session-real'
    && jobRequest?.kind === 'bash' && typeof jobRequest?.run === 'function'
    && typeof jobRequest?.label === 'string' && jobRequest.label.includes('BG_$'),
  JSON.stringify({ kind: bg?.kind, jobId: bg?.jobId, requested: jobRequest?.kind, label: jobRequest?.label }))
  const afterBg = await call('echo AFTER_BG_$(( 2 * 2 ))')
  check('the backgrounded command did not run inside the session shell', !afterBg.text.includes('BG_42')
    && afterBg.text.includes('AFTER_BG_4'), JSON.stringify(afterBg.text.trim()))

  // Run the recorded producer. Capturing its arguments alone cannot verify stdin.
  const bgStdinArgs = { command: 'cat; echo RC=$?', description: 'compatibility driver: background stdin', run_in_background: true, stdin: 'FED_TO_BACKGROUND\n' }
  await tool.execute(bgStdinArgs, budget(owner, bgStdinArgs))
  const bgJob = jobRequest.run()
  const bgOutcome = await bgJob.done
  // The producer returns a rendered string here, unlike the process reader.
  const bgBody = String(bgJob.readOutput() ?? '')
  check('a backgrounded command is fed the caller’s stdin too',
    bgBody.includes('FED_TO_BACKGROUND') && bgBody.includes('RC=0') && bgOutcome?.status === 'completed',
    JSON.stringify({ status: bgOutcome?.status, detail: bgOutcome?.detail, body: bgBody.trim().slice(0, 60) }))

  // Count Windows children to catch shells leaked by an agent or plugin.
  const wslCount = () => (String(spawnSync('tasklist.exe', ['/FI', 'IMAGENAME eq wsl.exe', '/NH'],
    { encoding: 'utf8' }).stdout ?? '').match(/wsl\.exe/gi) ?? []).length

  // B must have registered a disposer. A must remain usable after B exits.
  const beforeAgentEnd = wslCount()
  const bDisposers = ownerB.disposers
  for (const dispose of bDisposers) dispose()
  await delay(2_000)
  const afterAgentEnd = wslCount()
  const aAfterBEnd = await call('echo A_AFTER_B_$(( 5 * 5 ))')
  check('one agent ending takes only its own shell down',
    bDisposers.length > 0 && afterAgentEnd <= beforeAgentEnd - 1 && aAfterBEnd.text.includes('A_AFTER_B_25'),
  JSON.stringify({ bDisposers: bDisposers.length, beforeAgentEnd, afterAgentEnd, a: aAfterBEnd.text.trim().slice(0, 24) }))

  // exit, errexit and exec end a shell normally. They must not be reported as cancellation.
  const endsByExit = await call('echo out; echo err >&2; exit 3')
  check('a line that exits the shell answers with both of its streams',
    endsByExit.text.includes('out') && String(endsByExit.value?.stderr?.text ?? '').includes('err')
      && /ended the session shell/.test(endsByExit.rendered) && endsByExit.value?.exitCode === 3
      && endsByExit.value?.aborted === false,
  // Read stderr from its own descriptor, independently of the rendered body.
  JSON.stringify({ ms: endsByExit.ms, exit: endsByExit.value?.exitCode,
    aborted: endsByExit.value?.aborted, out: endsByExit.text.trim().slice(0, 20),
    err: String(endsByExit.value?.stderr?.text ?? '').trim().slice(0, 20),
    disclosure: /ended the session shell/.test(endsByExit.rendered) }))
  const endsByErrexit = await call('set -e; false; echo NEVER')
  check('`set -e` ending the shell is answered the same way, not as a cancel',
    /ended the session shell/.test(endsByErrexit.rendered) && !/NEVER/.test(endsByErrexit.text)
      && endsByErrexit.value?.aborted === false,
  JSON.stringify({ ms: endsByErrexit.ms, exit: endsByErrexit.value?.exitCode,
    text: endsByErrexit.text.trim().slice(0, 40) }))
  const endsByExec = await call('exec bash --norc')
  check('`exec` replacing the shell is answered the same way',
    /ended the session shell/.test(endsByExec.rendered) && endsByExec.value?.aborted === false,
  JSON.stringify({ ms: endsByExec.ms, text: endsByExec.text.trim().slice(0, 40) }))
  const afterEnds = await call('echo AFTER_END_$(( 6 * 7 ))')
  check('the call after a shell-ending line answers, from the rebuilt shell',
    afterEnds.text.includes('AFTER_END_42'),
  JSON.stringify({ ms: afterEnds.ms, text: afterEnds.text.trim().slice(0, 40),
    restarted: /restarted/.test(afterEnds.rendered) }))
  // Keep partial output, disclose the deadline and point to the background path.
  const slowPartial = await call('echo BEFORE_SLOW; sleep 6; echo AFTER_SLOW', { timeoutMs: 1_500 })
  check('a deadline reached mid-command keeps the bytes it already produced',
    slowPartial.text.includes('BEFORE_SLOW') && !slowPartial.text.includes('AFTER_SLOW')
      && /timed out after/.test(slowPartial.rendered)
      && /run_in_background|bash_background/.test(slowPartial.rendered)
      && slowPartial.ms >= 1_500,
  JSON.stringify({ ms: slowPartial.ms, text: slowPartial.text.trim().slice(0, 40),
    clause: clause(slowPartial.rendered).slice(0, 90) }))

  const beforeDispose = wslCount()
  sessionFiber.dispose?.()
  await delay(2_000)
  const afterDispose = wslCount()
  check('disposing the plugin takes the session shell down', afterDispose <= beforeDispose - 1,
    `${beforeDispose} → ${afterDispose} wsl.exe processes`)

  // Scan all bodies. Line editing can leak only the tail of a frame, past the nonce.
  const signatures = ['__DSH_WSL_BASH', 'eval "$(printf %s', '| base64 -d)"', '{ export -p;', '__dsh_status',
    '#dsh-section', 'declare -F']
  const dirty = renderedBodies.filter(body => signatures.some(signature => body.includes(signature)))
  check('no protocol byte reaches the model, in any call', renderedBodies.length > 20 && dirty.length === 0,
    `${dirty.length} of ${renderedBodies.length} bodies carry a frame signature: ${JSON.stringify(dirty[0]?.slice(0, 70) ?? '')}`)
  check('an escalated body carries no stray carriage returns', !pty.rendered.includes('\r')
    && !password.rendered.includes('\r'),
  JSON.stringify((pty.rendered + password.rendered).replace(/\r/g, '<CR>').slice(0, 70)))
} catch (error) {
  check('every call returned', false, String(error?.message ?? error).slice(0, 200))
}

// The PTY scrubs DSH_* from its child environment. USERPROFILE survives,
// so a scratch store tests the workspace user without touching a real home.
// Count actual bash -i processes as well as checking the terminal registry.
let doorCtx
try {
  const doorModule = await load('wsl-terminal-tool')
  const host = await terminalHost('agent-keyboard-door', { idleSilenceMs: 1_200 })
  doorCtx = host.ctx
  const { owner: doorOwner, cwd: doorCwd } = host
  await doorCtx.plugin(doorModule.default ?? doorModule, { quietMs: 1_200 })
  const door = doorCtx.tools.get('wsl_terminal')
  const doorRegistered = door !== undefined
  check('the door tool registers on the host terminal stack', doorRegistered === true,
    `ctx.tools.get('wsl_terminal') -> ${typeof door}`)

  /** One door action, timed, with the text the model would read. */
  const doorCall = async (action, args = {}) => {
    const started = Date.now()
    const value = await door.execute({ action, ...args }, { signal: AbortSignal.timeout(90_000), agent: doorOwner })
    const ms = Date.now() - started
    if (action === 'send') doorSends.push({ what: args.text === '' ? '(enter)' : String(args.text).slice(0, 24), ms })
    return { ms, text: String(value?.text ?? '') }
  }
  /** Every send this section made, so the latency claim below is over real samples, not one. */
  const doorSends = []
  /** Interactive `bash -i` processes in the distribution: the shape the relay leaves behind. */
  const doorShells = () => probeCount('bash[ ]-i')
  const defaultUser = String(spawnSync('wsl.exe', ['-d', distro, '-e', 'whoami'],
    { encoding: 'utf8', timeout: 30_000 }).stdout ?? '').trim()

  const fakeHome = mkdtempSync(join(tmpdir(), 'dsh-door-home-'))
  mkdirSync(join(fakeHome, '.dsh'), { recursive: true })
  writeFileSync(join(fakeHome, '.dsh', 'wsl-workspaces.json'),
    `${JSON.stringify({ [doorCwd]: { username } }, null, 2)}\n`, 'utf8')
  const previousProfile = process.env.USERPROFILE
  process.env.USERPROFILE = fakeHome
  const shellsBeforeDoor = doorShells()
  try {
    const opened = await doorCall('open')
    const id = /terminal (pty-\d+) is open/.exec(opened.text)?.[1]
    const shellsAfterOpen = doorShells()
    check('the door opens a real shell inside the distribution',
      id !== undefined && shellsAfterOpen === shellsBeforeDoor + 1,
      `id=${id ?? 'none'} in ${opened.ms}ms, bash -i ${shellsBeforeDoor} → ${shellsAfterOpen} :: ${opened.text.replace(/\s+/g, ' ').slice(0, 80)}`)

    const echo = await doorCall('send', { session: id, text: 'echo DOOR_$(( 6 * 7 ))' })
    check('a command typed into the door answers',
      echo.text.includes('DOOR_42'),
      `${echo.ms}ms, settled ${/back at the prompt/.test(echo.text) ? 'at the recognised prompt' : 'on the quiet window (the host did not recognise the prompt tail on this send)'} :: ${echo.text.replace(/\s+/g, ' ').slice(0, 80)}`)

    // Send real keystrokes after the read has blocked.
    const waiting = await doorCall('send', { session: id, text: `sh -c 'read x < /dev/tty; echo GOT=$x'` })
    const keystroke = await doorCall('send', { session: id, text: 'hello-from-the-door' })
    check('a keystroke reaches a program blocked on the terminal',
      /GOT=hello-from-the-door/.test(`${waiting.text}\n${keystroke.text}`),
      `${waiting.ms}ms + ${keystroke.ms}ms :: ${`${waiting.text} | ${keystroke.text}`.replace(/\s+/g, ' ').slice(0, 110)}`)

    const typed = await doorCall('send', { session: id, text: 'echo TYPED_NOT_RUN', submit: false })
    const enter = await doorCall('send', { session: id, text: '', submit: true })
    check('submit:false types without running, and the next Enter runs it',
      !/TYPED_NOT_RUN[\s\S]*\n[\s\S]*TYPED_NOT_RUN/.test(typed.text) && /TYPED_NOT_RUN/.test(enter.text),
      `${typed.ms}ms then ${enter.ms}ms :: ${`${typed.text} | ${enter.text}`.replace(/\s+/g, ' ').slice(0, 110)}`)

    const who = await doorCall('send', { session: id, text: 'whoami' })
    check('the door runs as the user the workspace names, not the distribution default',
      new RegExp(`(^|[^\\w])${username}([^\\w]|$)`).test(who.text),
      `asked for ${username}, distribution default is ${defaultUser}${username === defaultUser ? ' (this run cannot discriminate the two)' : ' (this run discriminates)'} :: ${who.text.replace(/\s+/g, ' ').slice(0, 60)}`)

    const page = await doorCall('read', { session: id, offset: 0, count: 5 })
    check('read pages the retained screen and reports where the page sits',
      /lines 0\.\.\d+ of \d+ retained/.test(page.text) && /dsh>/.test(page.text),
      `${page.ms}ms :: ${page.text.replace(/\s+/g, ' ').slice(0, 90)}`)

    const interrupted = await doorCall('send', { session: id, text: 'sleep 30' })
    const signal = await doorCall('signal', { session: id, signal: 'SIGINT' })
    const afterSignal = await doorCall('send', { session: id, text: 'echo AFTER_SIGINT_$(( 2 * 2 ))' })
    check('SIGINT is delivered to the foreground process and the shell survives it',
      /SIGINT delivered/.test(signal.text) && afterSignal.text.includes('AFTER_SIGINT_4'),
      `${interrupted.ms}ms + ${signal.ms}ms + ${afterSignal.ms}ms :: ${`${signal.text} | ${afterSignal.text}`.replace(/\s+/g, ' ').slice(0, 100)}`)

    // Allow startup margin over the 1.2 s quiet window and 0.5 s handoff, well below 30 s.
    const slowest = doorSends.reduce((worst, send) => send.ms > worst.ms ? send : worst, { what: 'none', ms: 0 })
    check('no door send waits for the backend deadline',
      doorSends.length >= 6 && slowest.ms < 5_000,
      `${doorSends.length} sends, slowest ${slowest.ms}ms (${slowest.what}); all: ${doorSends.map(send => send.ms).join(', ')}ms`)

    const closed = await doorCall('close', { session: id })
    await delay(1_500)
    const listed = await doorCall('list')
    const shellsAfterClose = doorShells()
    check('close takes the terminal and its shell down',
      /closed/.test(closed.text) && /no terminal is open/.test(listed.text) && shellsAfterClose <= shellsBeforeDoor,
      `${closed.ms}ms, list=${JSON.stringify(listed.text.trim().slice(0, 40))}, bash -i ${shellsBeforeDoor} → ${shellsAfterClose}`)
  } finally {
    if (previousProfile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = previousProfile
    rmSync(fakeHome, { recursive: true, force: true })
    for (const session of doorCtx.terminals?.list?.(doorOwner) ?? []) {
      await doorCtx.terminals.kill(doorOwner, session.sessionId, 'driver teardown').catch(() => {})
    }
  }
} catch (error) {
  check('the keyboard door ran', false, `the door harness failed before comparing: ${String(error?.message ?? error).slice(0, 160)}`)
} finally {
  await doorCtx?.fiber.dispose()
}

// The control must actually run. Whether the older PTY hangs varies by
// platform (0.59 s on WSL1), so report both the outcome and elapsed time.
let ptyCtx
try {
  const host = await terminalHost('agent-pty-control')
  ptyCtx = host.ctx
  const ptyOwner = host.owner
  await mount(ptyCtx, '@deepseek-ai/dsh-tool-bash-persistent', { backendType: 'wsl', timeoutMs: 8_000 })
  const ptyTool = ptyCtx.tools.get('bash')
  const controlRan = ptyTool !== undefined
  const started = Date.now()
  const ptyResult = String(await ptyTool.execute({ command: 'echo PTY_CONTROL_$(( 6 * 7 ))', description: 'control' },
    { signal: AbortSignal.timeout(30_000), agent: ptyOwner }))
  const hung = /timed out/i.test(ptyResult) || !/PTY_CONTROL_42/.test(ptyResult)
  check('control: the PTY tier was exercised for comparison', controlRan === true,
    hung ? `it did NOT answer cleanly in ${Date.now() - started}ms — the issue #51 shape :: ${ptyResult.slice(0, 60)}`
      : `it ANSWERED in ${Date.now() - started}ms (no hang on this platform) :: ${ptyResult.slice(0, 60)}`)
} catch (error) {
  check('control: the PTY tier was exercised for comparison', false,
    `the control harness failed before comparing: ${String(error?.message ?? error).slice(0, 120)}`)
} finally {
  await ptyCtx?.fiber.dispose()
  await ctx.fiber.dispose()
}

// Audit the full names in this file. Truncating to 28 characters could
// credit a missing check when another site shared its prefix. The control
// has success and catch paths. Two other catches only emit on failure.
const sites = [...readFileSync(new URL(import.meta.url), 'utf8')
  .matchAll(/^[ \t]*(?:await[ \t]+)?check\(\s*(?:'([^']+)'|"([^"]+)"|`([^`]+)`)/gm)]
  .map(([, single, double, template]) => single ?? double ?? template)
const required = new Set(sites)
required.delete('every call returned')
required.delete('the keyboard door ran')
for (const { name } of results) required.delete(name)
console.log(`${passed()}/${results.length} checks passed, ${sites.length} check sites in this file `
  + `(${frame()}, cwd=${sessionCwd})`)
if (required.size || !sites.length) {
  console.error(`bash-session-real: RED — ${required.size} check site(s) below never ran; a short run must not report green:`)
  for (const name of required) console.error(`  not run: ${name}`)
  process.exitCode = 1
} else if (passed() !== results.length) {
  console.error('bash-session-real: RED — at least one check failed')
  process.exitCode = 1
}
process.exit(process.exitCode ?? 0)
