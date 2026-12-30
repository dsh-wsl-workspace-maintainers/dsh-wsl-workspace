// Compare real one-shot and persistent calls with docs/bash-parity.md.
// A declared difference must still exist and an aligned row must still agree.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { repoRoot } from '../../tests/support/host-closure.mjs'
import { frame, hostContext, mountSession, observations, oneShot, ownerOf, render, shellExecutor } from './host-services.mjs'

const probes = [
  { name: 'computed echo', args: { command: 'echo PARITY_$(( 13 * 7 ))' } },
  { name: 'nonzero exit', args: { command: 'false' } },
  { name: 'stderr separated', args: { command: 'echo out; echo err >&2' } },
  { name: 'absolute workdir', args: { command: 'pwd', workdir: '/tmp' } },
  { name: 'relative workdir', row: 'behaviour-workdir-missing-layer', args: { command: 'pwd', workdir: 'definitely-not-here-parity' } },
  { name: 'large output spills', row: 'behaviour-spill-shape', normalize: 'numbers', args: { command: 'seq 1 200000', timeoutMs: 60_000 } },
  // #79. Stderr has an independent cap, file and truncation notice.
  { name: 'large stderr spills', row: 'behaviour-stderr-spill-shape', normalize: 'numbers', args: { command: 'seq 1 200000 >&2', timeoutMs: 60_000 } },
  { name: 'prompt is empty', args: { command: 'printf "PS1=[%s]\\n" "$PS1"' } },
  { name: 'no controlling terminal', args: { command: 'tty; stty size 2>&1' } },
  // The host ignores tty. The escalated session merges both descriptors.
  { name: 'an escalated call has one stream', row: 'behaviour-escalated-streams', args: { command: 'echo MERGE_$(( 3 * 3 )); echo err >&2', tty: true } },
  { name: 'interactive flags', row: 'behaviour-interactive-flags', args: { command: 'echo flags=$-' } },
  // The alias is too late on both shells. Only the interactive shell sources the error handler.
  { name: 'alias used on the line that defines it', row: 'behaviour-command-not-found', args: { command: 'alias dshparity=echo; dshparity HI_5' } },
  { name: 'state persists', row: 'behaviour-state-persistence', args: { command: 'echo READ_BACK=${PARITY_VAR:-unset}' } },
  { name: 'background arm shape', sessionOnly: true, args: { command: 'echo BG', run_in_background: true } },
  { name: 'timeout is reported', sessionOnly: true, args: { command: 'sleep 5', timeoutMs: 1_500 } },
]

// Keep both the field shape and the words the model sees.
const lines = path => readFileSync(path, 'utf8').trim().split('\n').length

function signature(value, rendered, normalize) {
  const markers = [...String(rendered).matchAll(/\[(exit code|timed out after|killed by signal|output truncated|stderr truncated|stderr|the path above|the shell[^\]]*|still running[^\]]*)/g)]
    .map(match => match[1].replace(/[^a-z ]/g, '').trim())
  const spillPath = value?.stdout?.spillPath
  const errSpillPath = value?.stderr?.spillPath
  return {
    kind: String(value?.kind ?? 'threw'),
    exitCode: value?.exitCode === null || value?.exitCode === undefined ? 'null' : typeof value.exitCode,
    signal: value?.signal === null || value?.signal === undefined ? 'null' : typeof value.signal,
    timedOut: String(value?.timedOut ?? 'absent'),
    truncated: String(value?.stdout?.truncated ?? 'absent'),
    spill: spillPath === undefined ? 'absent' : 'present',
    // Compare the full spill independently of each tool's in-memory head.
    spillLines: spillPath === undefined ? 'absent' : lines(spillPath),
    errTruncated: String(value?.stderr?.truncated ?? 'absent'),
    errSpill: errSpillPath === undefined ? 'absent' : 'present',
    errSpillLines: errSpillPath === undefined ? 'absent' : lines(errSpillPath),
    markers: [...new Set(markers)].sort().join(','),
    body: (normalize === 'numbers'
      ? String(rendered).replace(/\d+/g, 'N')
      : String(rendered)).replace(/dsh-subprocess-[A-Za-z0-9._+-]+/g, 'spill-path')
      .replace(/\\/g, '/').replace(/\s+/g, ' ').trim().slice(0, 120),
  }
}

// A single equal sample misses stalled WSL1 writes. Require ten quiet
// intervals, then reconcile the pair even when each looked stable alone.
// Never count a deadline that happens to land on equal sizes as convergence.
async function poll(paths, budgetMs = 30_000) {
  const started = Date.now()
  let sizes = paths.map(() => -1)
  let quiet = 0
  let samples = 0
  while (Date.now() - started < budgetMs) {
    const next = paths.map(path => statSync(path).size)
    quiet = next.every((n, i) => n === sizes[i]) ? quiet + 1 : 0
    sizes = next
    samples++
    const settled = quiet >= 10 && sizes.every(n => n === sizes[0] && n > 0)
    if (settled) return { settled, sizes, samples, waitedMs: Date.now() - started }
    await delay(100)
  }
  return { settled: false, sizes, samples, waitedMs: Date.now() - started }
}

async function settleSpill(path) {
  if (!path) return { settled: true, size: 0, samples: 0, waitedMs: 0, path: '' }
  const reading = await poll([path])
  return { ...reading, size: reading.sizes[0], path }
}

async function reconcileSpillReads(theirs, ours, budgetMs) {
  let waitedMs = 0
  let sizes = [0, 0]
  for (const [arm, field] of [['spill', 'spillLines'], ['errSpill', 'errSpillLines']]) {
    const paths = [theirs[arm]?.path, ours[arm]?.path]
    if (paths.every(path => !path)) continue
    if (!paths.every(Boolean)) return { converged: false, waitedMs, sizes: paths.map(p => p ? statSync(p).size : 0) }
    const reading = await poll(paths, budgetMs)
    waitedMs += reading.waitedMs
    sizes = reading.sizes
    if (!reading.settled || !readFileSync(paths[0]).equals(readFileSync(paths[1]))) {
      return { converged: false, waitedMs, sizes }
    }
    theirs.signature[field] = lines(paths[0])
    ours.signature[field] = lines(paths[1])
  }
  return { converged: true, waitedMs, sizes }
}

// A declared difference cannot excuse an exception or two broken tools.
function measured(probe, a, b) {
  if ([a, b].some(side => side.signature.kind !== 'foreground')) return false
  if (probe.normalize !== 'numbers') return true
  const field = probe.name === 'large stderr spills' ? 'errSpillLines' : 'spillLines'
  return a.signature[field] === 200_000 && b.signature[field] === 200_000
}

if (process.argv.includes('--self-test')) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-parity-selftest-'))
  const failures = []
  try {
    const file = join(dir, 'spill.txt')
    writeFileSync(file, 'a\n'.repeat(100))
    const writer = (async () => {
      await delay(400)
      appendFileSync(file, 'b\n'.repeat(100))
    })()
    const seen = await settleSpill(file)
    await writer
    const truth = statSync(file).size
    if (seen.settled === true && Number(seen.size) === truth) {
      console.log(`self-test: a 400 ms stall did not look settled (read ${truth} bytes after ${seen.waitedMs} ms)`)
    } else {
      failures.push(`the settle read ${seen.size} of ${truth} bytes — a 400 ms stall slipped through`)
    }

    const shortFile = join(dir, 'short.txt')
    const longFile = join(dir, 'long.txt')
    writeFileSync(shortFile, 'x\n'.repeat(3))
    writeFileSync(longFile, 'x\n'.repeat(9))
    const sides = [
      { spill: { settled: true, size: 6, path: shortFile }, signature: { spillLines: 9 } },
      { spill: { settled: true, size: 18, path: longFile }, signature: { spillLines: 9 } },
    ]
    // A non-converging pair must keep its original signatures.
    const stalled = await reconcileSpillReads(sides[0], sides[1], 400)
    if (stalled.converged === false && sides[0].signature.spillLines === 9) {
      console.log(`self-test: a pair that never agrees is reported unconverged (waited ${stalled.waitedMs} ms)`)
    } else {
      failures.push(`a non-converging pair was reported converged: ${JSON.stringify(stalled)}`)
    }

    // Recount the host file after a pause longer than the quiet window.
    const growingFile = join(dir, 'growing.txt')
    writeFileSync(growingFile, 'x\n'.repeat(3))
    const lateWriter = (async () => {
      await delay(1_200)
      appendFileSync(growingFile, 'x\n'.repeat(6))
    })()
    const pair = [
      { spill: { settled: true, size: 6, path: growingFile }, signature: { spillLines: 3 } },
      { spill: { settled: true, size: 18, path: longFile }, signature: { spillLines: 9 } },
    ]
    const converging = await reconcileSpillReads(pair[0], pair[1], 10_000)
    await lateWriter
    if (converging.converged === true && pair[0].signature.spillLines === 9 && pair[1].signature.spillLines === 9) {
      console.log(`self-test: a file that grew after a 1.2 s stall was waited for (${converging.waitedMs} ms)`)
    } else {
      failures.push(`the still-growing file was not waited for: ${JSON.stringify({ converging, lines: pair.map(side => side.signature.spillLines) })}`)
    }
    writeFileSync(growingFile, 'y\n'.repeat(9))
    if ((await reconcileSpillReads(...pair)).converged) failures.push('equal lengths concealed different bytes')
    const failed = { signature: { kind: 'threw' } }
    if (measured(probes[0], failed, failed)) failures.push('two exceptions looked like agreement')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  for (const failure of failures) console.error(`bash-parity-real self-test: ${failure}`)
  console.log(`bash-parity-real self-test: ${failures.length === 0 ? 'OK' : 'RED'}`)
  process.exit(failures.length === 0 ? 0 : 1)
}

const { results, check, passed } = observations()
const { ctx: hostCtx, owner } = await oneShot(await shellExecutor(), 'parity-one-shot', 4 * 1024 * 1024)
const host = { tool: hostCtx.tools.get('bash'), owner }
const ctx = await hostContext()
const session = { ...await mountSession(ctx, { maxOutputBytes: 64 * 1024 }), owner: await ownerOf(ctx, 'parity-session') }
for (const [name, world] of [['host one-shot', host], ['session', session]]) {
  if (!world.tool) throw new Error(`bash-parity-real: RED — the ${name} world mounted no bash tool; there is nothing to compare`)
}
// Seed the persistent world's variable; the probe that reads it is the point of seeding it.
await session.tool.execute({ command: 'export PARITY_VAR=kept_$(( 6 * 7 ))', description: 'seed' },
  { signal: AbortSignal.timeout(60_000), agent: session.owner })

const rows = readFileSync(join(repoRoot, 'docs', 'bash-parity.md'), 'utf8').split('\n')
  .flatMap((line) => {
    const match = /^\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|.*\|\s*([^|]+?)\s*\|\s*$/.exec(line)
    return match === null ? [] : [{ id: match[1], kind: match[2], verdict: match[3] }]
  })

for (const probe of probes) {
  const theirs = probe.sessionOnly === true ? { skipped: true } : await ask(host, probe)
  const ours = await ask(session, probe)
  if (theirs.skipped === true) {
    // This arm deliberately lacks jobs. Require its named refusal and
    // an actual timeout in the other session-only case.
    const { signature } = ours
    const ok = probe.args.run_in_background
      ? signature.kind === 'threw' && /no jobs registry|background jobs unavailable/.test(signature.error)
      : signature.kind === 'foreground' && signature.timedOut === 'true'
    check(`${probe.name}: session only`, ok, JSON.stringify(signature))
    continue
  }
  const reconciled = await reconcileSpillReads(theirs, ours)
  const differs = JSON.stringify(theirs.signature) !== JSON.stringify(ours.signature)
  const row = probe.row === undefined ? undefined : rows.find(entry => entry.id === probe.row)
  const aligned = row !== undefined && /^aligned/.test(row.verdict)
  const detail = `${JSON.stringify(theirs.signature)} vs ${JSON.stringify(ours.signature)}`
    + ` — spill: host ${describeSpill(theirs.spill)}, session ${describeSpill(ours.spill)}`
    + ` | stderr spill: host ${describeSpill(theirs.errSpill)}, session ${describeSpill(ours.errSpill)}`
  if (!reconciled.converged) {
    check(`${probe.name}: both spill files held the same bytes when they were compared`, false,
      `${detail} — waited ${reconciled.waitedMs} ms for the pair: host ${reconciled.sizes[0]} bytes, session ${reconciled.sizes[1]} bytes`)
    continue
  }
  if (!measured(probe, theirs, ours)) {
    check(`${probe.name}: both tools returned the requested foreground data`, false, detail)
  } else if (differs && row === undefined) {
    check(`${probe.name}: every difference is declared`, false, `undocumented: ${detail} — add a row to docs/bash-parity.md and name it in this probe`)
  } else if (differs && aligned) {
    check(`${probe.name}: the ledger says these worlds agree`, false, detail)
  } else if (!differs && row !== undefined && !aligned) {
    check(`${probe.name}: the ledger still says they differ`, false,
      `row ${row.id} declares a difference and the two worlds now answer identically — update docs/bash-parity.md`)
  } else {
    check(`${probe.name}: ${differs ? 'differs, as ' : 'agrees, as '}${row?.id ?? 'declared'}`, true, differs ? detail : undefined)
  }
}

async function ask(world, probe) {
  const args = { ...probe.args, description: `bash-parity-real: ${probe.name}` }
  try {
    const value = await world.tool.execute(args, { signal: AbortSignal.timeout(90_000), agent: world.owner })
    // A subprocess may still be draining its file after returning the result.
    const spill = await settleSpill(value?.stdout?.spillPath)
    const errSpill = await settleSpill(value?.stderr?.spillPath)
    const rendered = render(world.tool, args, value)
    return { signature: signature(value, rendered, probe.normalize), spill, errSpill }
  } catch (error) {
    return { signature: { kind: 'threw', error: String(error?.message ?? error).slice(0, 60) }, spill: undefined, errSpill: undefined }
  }
}

function describeSpill(spill) {
  if (spill === undefined) return 'not read'
  if (spill.samples === 0) return 'no file to read'
  return spill.settled
    ? `${spill.size} bytes, still for a second after ${spill.waitedMs} ms (${spill.samples} samples)`
    : `STILL GROWING at ${spill.size} bytes when the 30 s budget ran out (${spill.samples} samples)`
}

await ctx.fiber.dispose()
await hostCtx.fiber.dispose()
console.log(`${passed()}/${results.length} checks passed (${frame()})`)
if (passed() !== results.length || results.length !== probes.length || !results.length) {
  console.error('bash-parity-real: RED — a difference was found that the ledger does not license, or an aligned row drifted')
  process.exitCode = 1
}
process.exit(process.exitCode ?? 0)
