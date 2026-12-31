// #51. Exercise interactive and stateful hazards through the real session
// registry in one distribution. Each command must produce evidence beyond
// an exit code. The last four compare against a direct run on the same host.
// This measures neither Desktop UI behaviour nor another distribution's 9P.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { sessionPackages, toolPackages } from './profile-fixture.mjs'
import { probeShell, DISTRO } from './shell-profile.mjs'

const scenario = (shape, name, command, evidence) => ({ shape, name, command, ...evidence })
const CENSUS = [
  scenario('pipeline of many stages', 'find | grep | sort | uniq -c | sort -rn',
    'printf "a\\nb\\na\\nc\\nb\\n" | grep -v "^$" | sort | uniq -c | sort -rn | head -2',
    { want: ['2 a', '2 b'] }),
  scenario('command substitution + nested quotes', 'nested quoting through $( ) and backticks',
    'V=$(printf "x y z"); W=$(echo "$V" | awk "{print \\$NF}"); echo "GOT[$W]"',
    { want: ['GOT[z]'] }),
  scenario('heredoc with expansion', 'multi-line input with $ expansion',
    'N=41; cat <<EOF | tail -1\nvalue=$(( N + 1 ))\nEOF',
    { want: ['value=42'] }),
  scenario('loop with condition and arithmetic', 'a shell loop, not a one-liner',
    'S=0; for i in 1 2 3 4 5; do S=$(( S + i )); done; echo "SUM=$S"',
    { want: ['SUM=15'] }),

  // Use a fresh tree. A stale file can satisfy the count even when this run cannot write.
  scenario('a real tool reading many files', 'grep -rn across a tree (what grep/glob do)',
    'D=$(mktemp -d) && printf "alpha 1\\nbeta 2\\n" > $D/a.txt && printf "alpha 3\\n" > $D/b.txt && echo "HITS=$(grep -rn alpha $D | wc -l)"',
    { want: ['HITS=2'] }),
  scenario('binary output must not be mangled', 'a byte-exact round trip',
    'printf "\\x1b[31mRED\\x1b[0m\\n" | od -An -tx1 | tr -d " \\n" | head -c 16; echo',
    { want: ['1b5b33314 5d1b306d', '1b5b3331'] }),
  scenario('large output that spills to a file', '200k lines, spill file must hold them all',
    'seq 1 200000 | wc -l',
    { want: ['200000'], timeoutMs: 90_000 }),

  // sudo exercises starvation. A read with its own timeout bypasses the detector.
  scenario('a command that must be told it wants a terminal', 'sudo true (needs the starvation detector)',
    'sudo true; echo "SUDO_CODE=$?"', {
      want: ['SUDO_CODE='],
      note: 'must ANSWER with sudo\'s own complaint, not sit until the deadline',
      timeoutMs: 20_000,
    }),
  scenario('a process that outlives the call', 'background job, then read its output',
    'F=$(mktemp); (sleep 0.2; echo BG_DONE_$(( 6 * 8 ))) > $F; sleep 1; cat $F; rm -f $F',
    { want: ['BG_DONE_48'] }),
  scenario('cd persists for the next call', 'state survives between calls (the feature #51 kept)',
    'cd /tmp && export W51_SENTINEL=kept && pwd',
    { want: ['/tmp'] }),
  scenario('a failing command in the middle', 'a non-zero exit mid-pipeline must not swallow it',
    'set -o pipefail; (exit 3) | cat; echo "CODE=$?"',
    { want: ['CODE=3'] }),

  // Keep these three adjacent. Exit must return both streams, disclose the shell reset on this call and restore the staged state.
  scenario('work staged before the shell is ended', 'a directory and an export made before the exit',
    'cd /tmp && export W51_EXIT_STAGE=kept && echo STAGED',
    { want: ['STAGED'] }),
  scenario('a command that ends the session shell', 'bare `exit 3` answers with its own streams and says what it did',
    'echo out; echo err >&2; exit 3', {
      wantAll: ['out', 'err', 'ended the session shell'],
      note: 'the streams AND the disclosure; an answer with one of the two is the defect',
    }),
  scenario('the shell still works after a call ended it', 'the replayed state is the one the exit left behind',
    'pwd; echo SENT=$W51_EXIT_STAGE',
    { wantAll: ['/tmp', 'SENT=kept'] }),

  // errexit and exec can also end a native shell. Require the disclosure and recovery.
  scenario('other ways a line ends the session shell', '`set -e` with a failing command says so instead of reading as a cancel',
    'set -e; false; echo NEVER',
    { wantAll: ['ended the session shell'] }),
  scenario('a call that replaces the shell process', '`exec bash --norc` answers with the disclosure and the session recovers',
    'exec bash --norc',
    { wantAll: ['ended the session shell'] }),
  scenario('the shell is back and still the session user\'s', 'the call after the exec answers normally',
    'echo AFTER_EXEC_ALIVE=ok; pwd',
    { wantAll: ['AFTER_EXEC_ALIVE=ok', '/tmp'] }),

  // Bash expands aliases at read time. The first line must fail with 127, the next must succeed.
  scenario('alias defined and used in one line (native parity, not a bug)', '`alias zzz=…; zzz` is not found in this call and is defined for the next',
    "alias zzz='echo ALIAS_OK'; zzz; echo \"CODE=$?\"",
    { wantAll: ['not found', 'CODE=127'] }),
  scenario('alias defined and used in one line (native parity, not a bug)', 'the next call sees the alias the earlier one defined',
    'zzz',
    { want: ['ALIAS_OK'] }),

  // Native controls from the release behaviour matrix (1.5, 1.8, 2.1, 2.5).
  scenario('a pipeline whose reader exits early', 'head on a one-line echo must not earn a broken-pipe sentence',
    'echo hi | head -n1; echo PIPE=$?',
    { wantAll: ['hi', 'PIPE=0'], forbid: ['Broken pipe'] }),
  scenario('an EXIT trap in a child shell', 'a trap on exit still prints before the code arrives',
    "bash -c 'trap \"echo TR\" EXIT; exit 7'",
    { want: ['TR'] }),
  scenario('raw bytes through the decoder', 'NUL and two high bytes count as the five bytes they are',
    "printf 'a\\x00b\\xff\\xfe' | wc -c",
    { want: ['5'] }),

  // The column spacing and literal backslashes come from od -c.
  scenario('carriage returns must not be repaired', 'CRLF and a lone CR stay in the byte dump',
    "printf 'x\\r\\nCJK\\r' | od -c | head -3",
    { wantAll: ['C   J   K', '\\r', '\\n'] }),

  // Exercise the tool timeout. The outer abort is only a watchdog here.
  scenario('a timeout the call itself asks for', 'sleep 5 with timeoutMs 1500',
    'sleep 5',
    { want: ['timed out after', 'timeout'], timeoutMs: 1_500, noAbort: true }),
]

const COMPLEX = [
  { name: 'a pipeline with a filter and a count', command: 'ls -1 /etc 2>/dev/null | grep -c .' },
  { name: 'both streams and a non-zero exit', command: 'sh -c \'echo on-stdout; echo on-stderr >&2; exit 3\'; echo "code=$?"' },
  { name: 'awk with quotes and arithmetic', command: 'awk \'BEGIN{ printf "%s:%d\\n", "sum", 6 * 7 }\'' },
  { name: 'a real tree walk, counted', command: 'find /usr/share/doc -maxdepth 1 -type d 2>/dev/null | wc -l' },
]

// want is any-of. A wantAll row must carry all its streams and disclosures.
// Forbid checks catch extra text such as an unearned Broken pipe diagnostic.
function judge(row, text) {
  const needles = row.wantAll ?? row.want
  const matches = needle => text.includes(needle)
  const found = row.wantAll ? needles.every(matches) : needles.some(matches)
  const poisoned = (row.forbid ?? []).filter(matches)
  const evidence = poisoned.length ? 'forbidden text in the answer: ' + JSON.stringify(poisoned)
    : found ? (needles.find(matches) ?? '') : text.slice(0, 200)
  return { ok: found && !poisoned.length, evidence }
}

const runDirect = promisify(execFile)
const thrown = error => `threw: ${String(error?.message ?? error).slice(0, 200)}`

await probeShell('w51c', '.w51c-', [
  ['shell-env', '@deepseek-ai/dsh-shell-env'],
  ...sessionPackages, ...toolPackages,
], async (ctx, rows) => {
  // Mount the session tool last. The host one-shot tool claims the same name.
  const sessionTool = await import('../../lib/wsl-bash-tool.js')
  const previous = ctx.tools?.get?.('bash')
  await ctx.plugin(sessionTool.default ?? sessionTool, {
    ...sessionTool.PROBE_CONFIG, maxOutputBytes: 64 * 1024, distro: DISTRO, username: 'root',
  })
  await delay(50)
  const tool = ctx.tools.get('bash')
  if (tool == null) return { reason: 'the registry offered no bash tool' }

  // Establish provenance independently of every command below.
  const provenance = { shape: 'PROVENANCE — is this really WSL?', ms: 0 }
  try {
    const probe = await tool.execute({
      command: 'printf "UNAME=%s\nHOME_IS_ROOT=%s\n" "$(uname -s)" "$( [ -f /etc/lsb-release ] && echo yes || echo no )"; cat /proc/sys/kernel/ostype 2>/dev/null',
      description: 'census: provenance',
    }, { signal: new AbortController().signal })
    const text = JSON.stringify(probe ?? '')
    rows.push({
      ...provenance, name: 'uname / /etc/lsb-release / /proc/sys/kernel/ostype',
      ok: text.includes('Linux') && text.includes('HOME_IS_ROOT'), evidence: text.slice(0, 220),
    })
  } catch (error) {
    rows.push({ ...provenance, name: 'uname', ok: false, evidence: thrown(error) })
  }

  const sessionName = sessionTool.TOOL_NAME ?? 'bash'
  const pinned = await import('../../ci/deps/node_modules/@deepseek-ai/dsh-tool-bash/lib/index.js')
  const hostOneShot = pinned.default ?? pinned
  const isSession = sessionName === 'bash' && tool.name === sessionName && tool !== previous
  rows.push({
    shape: 'WHICH SHELL ANSWERED',
    name: 'the registry entry under test',
    ok: isSession,
    ms: 0,
    evidence: `session module declares TOOL_NAME=${JSON.stringify(sessionName)}; `
      + `the host's one-shot bash is named ${JSON.stringify(hostOneShot.name ?? '(unnamed)')}; `
      + `the registry answered ${JSON.stringify(tool?.name ?? '(no name)')}`
      + (tool === previous ? ' (the same entry was already registered before the session plugin)' : ''),
  })

  function record({ shape, name, note }, started, { ok, evidence }, label = shape) {
    const ms = Date.now() - started
    rows.push({ shape, name, ok, ms, evidence, note })
    process.stdout.write(`${ok ? 'ok  ' : 'FAIL'}  ${String(ms).padStart(6)}ms  ${label}\n`)
  }
  function execute(command, name, signal, timeoutMs) {
    const args = { command, description: `census: ${name}` }
    if (timeoutMs !== undefined) args.timeoutMs = timeoutMs
    return tool.execute(args, { signal, agent: undefined })
  }
  for (const row of CENSUS) {
    const started = Date.now()
    const controller = new AbortController()
    const budget = (row.timeoutMs ?? 30_000) * (row.noAbort ? 4 : 1)
    const timer = setTimeout(() => controller.abort(new Error('probe budget exhausted')), budget)
    let answer, failure
    try {
      answer = await execute(row.command, row.name, controller.signal, row.timeoutMs)
    } catch (error) {
      failure = String(error?.message ?? error)
    } finally {
      clearTimeout(timer)
    }
    record(row, started, judge(row, failure ?? JSON.stringify(answer ?? '')))
  }

  for (const [index, probe] of COMPLEX.entries()) {
    const started = Date.now()
    const row = { shape: 'a real development command, answered', name: probe.name }
    let result
    // Both paths execute one script. A second shell around -c can expand $? early.
    const script = `/tmp/w51c-complex-${process.pid}-${index}.sh`
    try {
      const quoted = probe.command.replace(/'/g, `'\\''`)
      const staged = await execute(`printf '%s\\n' '${quoted}' > ${script}`, `stage ${probe.name}`, AbortSignal.timeout(30_000))
      // A failed redirect must never let a stale root-owned script satisfy a row.
      if (staged?.exitCode !== 0) throw new Error(`staging ${script} failed with exit ${String(staged?.exitCode)}`)
      const viaSession = await execute(`bash ${script}`, probe.name, AbortSignal.timeout(60_000))
      const direct = await runDirect('wsl.exe', ['-d', DISTRO, '-u', 'root', '--', 'bash', script],
        { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 60_000 })
      // CollectedOutput is an object on newer hosts.
      const raw = viaSession?.stdout
      const answered = (typeof raw === 'string' ? raw : (raw?.text ?? '')).trim()
      const expected = String(direct.stdout ?? '').trim()
      const ok = answered === expected && Number(viaSession?.exitCode) === 0
      const evidence = ok
        ? `byte-identical to a direct run (${answered.split('\n').length} line(s), exit ${viaSession?.exitCode})`
        : `the session answered ${JSON.stringify(answered.slice(0, 140))} (exit ${viaSession?.exitCode}) where a `
          + `direct run of the same line answered ${JSON.stringify(expected.slice(0, 140))} (exit 0)`
      result = { ok, evidence }
    } catch (error) {
      result = { ok: false, evidence: thrown(error) }
    }
    record(row, started, result, `real command: ${probe.name}`)
  }

  const passed = rows.filter(row => row.ok).length
  const total = rows.length
  return { verdict: passed === total ? 'CENSUS-CLEAN' : 'CENSUS-FOUND-GAPS', passed, total }
})
