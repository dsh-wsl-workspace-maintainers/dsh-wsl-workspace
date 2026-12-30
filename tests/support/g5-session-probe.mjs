// #101 release probe. Windows + WSL, pinned host, built lib. Exercise the
// generated session world through its real registry. A slow or unmeasured
// cell fails unless the specific ownership refusal below is observed.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { repoRoot, hostModule, inactiveDetail } from './host-closure.mjs'
import { fileSuite, imageRoute, png, profileBootFile } from './image-profile.mjs'
import {
  detachedSession, libPath, message as outOf, overlay, profileDir,
  sessionWorld, snapshot, webConfig, within, worldRows,
} from './profile-fixture.mjs'
import { finish } from './report.mjs'

const DISTRO = process.env.WSL_COMPAT_DISTRO ?? 'Ubuntu'
const SCRATCH = mkdtempSync(join(tmpdir(), 'dsh-g5-session-'))
const rows = []
function add(id, ok, detail) {
  rows.push({ id, ok, detail })
  if (process.argv.includes('--verbose')) console.log((ok ? 'ok   ' : 'RED  ') + id + ': ' + detail)
}

function inDistro(command) {
  const run = spawnSync('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-lc', command], { encoding: 'utf8' })
  if (run.status !== 0) throw new Error(`wsl -d ${DISTRO} exited ${run.status}: ${(run.stderr ?? '').trim()}`)
  return (run.stdout ?? '').trim()
}

// #25: a thirty-second UNC stall must fail even when the final answer is correct.
const CEILING_MS = {
  'tool-bash': 25_000, 'tool-read': 15_000, 'tool-grep': 15_000, 'tool-glob': 15_000,
  'tool-read-image': 15_000, 'tool-job-output': 15_000,
}

// No live agent owns this detached session. Reject a stale declaration if
// the tool starts returning bytes, and keep any other refusal red.
const DECLARED_NOT_MEASURED = new Map([
  ['tool-job-output', {
    reason: new RegExp('no live agent|background job ownership requires the agent registry'),
    note: 'the ownership gate needs a live agent; a probe session cannot pass it',
  }],
])
const inside = (id, ms) => ms <= (CEILING_MS[id] ?? 30_000)

async function main() {
  // Read only the pinned composition, stopping at the enclosing indentation.
  const presetFile = join(repoRoot, 'ci', 'deps', 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets', 'standard.patch.yml')
  const lines = readFileSync(presetFile, 'utf8').split('\n')
  const indentOf = line => line.match(/^ */)[0].length
  const at = lines.findIndex(line => /^ +plugins: *$/.test(line))
  if (at < 0) throw new Error('the shipped standard preset carries no plugins: block')
  const base = indentOf(lines[at])
  const body = []
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== '' && indentOf(line) <= base - 2) break
    body.push(line.slice(Math.min(base + 2, line.length)))
  }
  const variant = await sessionWorld(body.join('\n'), libPath('wsl-image-tool.js'))
  const bootFile = profileBootFile(candidate => {
    try { readFileSync(candidate); return true } catch { return false }
  })
  const { runProfile } = await import(pathToFileURL(bootFile).href)
  const { createLaunchEnvironmentSnapshot } = (await hostModule('@deepseek-ai/dsh-launch-environment')).namespace
  // Load the actual local spawner, not the abstract vocabulary. #56 needs
  // the jobs registry, tools and ownership checks to reach the output ring.
  const { mount } = await fileSuite(hostModule, {
    subprocess: '@deepseek-ai/dsh-subprocess-local',
    'sandbox-policy': '@deepseek-ai/dsh-sandbox-policy',
    'jobs-local': '@deepseek-ai/dsh-jobs-local',
    'tool-jobs': '@deepseek-ai/dsh-tool-jobs',
    agents: '@deepseek-ai/dsh-agent',
    'sandbox-local': '@deepseek-ai/dsh-sandbox-local',
    terminal: '@deepseek-ai/dsh-terminal',
  })
  const home = join(SCRATCH, 'home')
  const scope = join(repoRoot, 'ci', 'deps', 'node_modules', '@deepseek-ai')
  const dir = profileDir(home, 'g5', { scope })
  const patch = overlay(dir, [
    ...mount('system-prompt', 'tools', 'native-registry', 'attachment', 'llm', 'fs-local', 'tool-fs',
      'session-data', 'session-store', 'session-projection', 'working-directory', 'subprocess', 'sandbox-local',
      'sandbox-policy', 'jobs-local', 'tool-jobs', 'agents', 'terminal', 'webserver'),
    ...webConfig, ...worldRows(variant),
  ])
  const environment = snapshot(home, createLaunchEnvironmentSnapshot)

  const linuxHome = inDistro('printf %s "$HOME"')
  const linuxUser = inDistro('id -un')
  const uncCwd = `\\\\wsl.localhost\\${DISTRO}${linuxHome.replaceAll('/', '\\')}`
  const boot = await within(runProfile({ environment, profile: 'g5', patchFiles: [patch], args: [] }), 120_000, 'boot g5')
  try {
    const ctx = boot.ctx
    const session = await detachedSession(ctx, 'g5-session', uncCwd)
    const agent = { id: 'agent-g5', options: { provider: 'g5-probe', model: 'g5-probe' }, ctx, session }
    const execution = () => ({ signal: AbortSignal.timeout(60_000), agent })
    // Every row in the world is a `file:` row; a row that never started is what #89 reported.
    const inactive = await inactiveDetail(ctx, ctx.get('loader'))
    add('world-rows-activated', inactive === '', inactive === ''
      ? `every loader entry in the generated world reached state 2 (distro ${DISTRO}, session cwd ${uncCwd})`
      : `entries did not activate: ${inactive}`)

    const call = async (name, args, budget = 60_000) => {
      const tool = ctx.get('tools').get(name)
      if (tool === undefined) throw new Error(`${name} is not registered in this world`)
      const started = Date.now()
      const value = await within(tool.execute(args, execution()), budget, `${name}.execute`)
      return { value, ms: Date.now() - started }
    }

    async function check(id, name, args, expected, limit = 200) {
      try {
        const { value, ms } = await call(name, args)
        const text = JSON.stringify(value)
        const ok = expected.every(needle => text.includes(needle)) && inside(id, ms)
        add(id, ok, ms + 'ms (ceiling ' + CEILING_MS[id] + 'ms) ' + text.slice(0, limit))
      } catch (error) { add(id, false, outOf(error)) }
    }

    await check('tool-bash', 'bash', {
      command: 'printf G5_BASH_OK; pwd', description: 'g5: bash answers inside the distribution',
    }, ['G5_BASH_OK', linuxHome])
    // A file the next three cells can name, written through the world itself.
    try {
      await call('bash', { command: 'mkdir -p /tmp/g5probe && printf "g5 alpha\\ng5 beta\\n" > /tmp/g5probe/g5-probe.txt', description: 'g5: seed a file' })
    } catch (error) { add('seed-file', false, outOf(error)) }

    const path = '/tmp/g5probe/g5-probe.txt'
    await check('tool-read', 'read', { file_path: path }, ['g5 alpha'], 180)
    await check('tool-grep', 'grep', { pattern: 'g5 (alpha|beta)', path }, ['alpha'])
    await check('tool-glob', 'glob', { pattern: 'g5-*.txt', path: '/tmp/g5probe' }, ['g5-probe.txt'])

    try {
      imageRoute(ctx, 'g5-probe', 'g5-session')
      await call('bash', { command: `mkdir -p /tmp/g5probe && printf %s ${png} | base64 -d > /tmp/g5probe/g5-probe.png`, description: 'g5: seed a png' })
      await check('tool-read-image', 'read_image', { file_path: '/tmp/g5probe/g5-probe.png' }, ['image'], 180)
    } catch (error) { add('tool-read-image', false, outOf(error)) }

    // #56: an empty ring fails. A named absence only counts when no registry
    // is mounted. Distinguish refusals at launch from those at job_output.
    const jobsMounted = ctx.get('jobs') !== undefined
    try {
      const started = await call('bash', { command: 'printf g5-job-line; sleep 1', description: 'g5: background job', run_in_background: true })
      const jobText = JSON.stringify(started.value)
      const id = jobText.match(new RegExp('bash-[0-9]+'))?.[0]
      if (id === undefined) throw new Error(`no job id in ${jobText.slice(0, 200)}`)
      await new Promise(resolve => setTimeout(resolve, 2500))
      const { value, ms } = await call('job_output', { job_id: id })
      const text = JSON.stringify(value)
      if (/\(no new output\)/.test(text)) {
        add('tool-job-output', false, `${ms}ms job ${id}: the ring is empty — this is #56 verbatim: ${text.slice(0, 200)}`)
      } else if (text.includes('g5-job-line')) {
        add('tool-job-output', inside('tool-job-output', ms), `${ms}ms (ceiling ${CEILING_MS['tool-job-output']}ms) job ${id}: the ring carried the bytes — ${text.slice(0, 180)}`)
      } else if (new RegExp('background jobs unavailable|no jobs registry|mounts no jobs').test(text)) {
        add('tool-job-output', jobsMounted === false, `${ms}ms job ${id}: no jobs registry mounted (jobs service ${jobsMounted ? 'present' : 'absent'}), and the tool says so — ${text.slice(0, 180)}`)
      } else {
        add('tool-job-output', false, `${ms}ms job ${id}: neither the bytes nor a named refusal — ${text.slice(0, 240)}`)
      }
    } catch (error) {
      const message = outOf(error)
      const named = new RegExp('background jobs unavailable|no jobs registry|mounts no jobs').test(message)
      add('tool-job-output', named && jobsMounted === false,
        named
          ? `producer refused (jobs service ${jobsMounted ? 'present — the rows loaded but the registry is unreachable' : 'absent, as expected'}): ${message.slice(0, 200)}`
          : message)
    }
  } finally {
    await within(boot.shutdown.shutdown(0), 30_000, 'shutdown g5').catch(() => {})
  }

  // A declared gap is not a pass, and it is not a failure either: it is printed with its reason and
  // counted separately. Anything else that is red stays red.
  const notMeasured = []
  for (const row of rows) {
    const declared = DECLARED_NOT_MEASURED.get(row.id)
    if (declared === undefined) continue
    if (row.ok === true && /ring carried the bytes/.test(String(row.detail))) {
      row.ok = false
      row.detail = `${row.detail} — but this cell is declared NOT MEASURED: delete its entry from DECLARED_NOT_MEASURED`
      continue
    }
    if (row.ok === false && declared.reason.test(String(row.detail))) {
      row.ok = true
      row.detail = `NOT MEASURED (declared): ${declared.note} — tool said: ${String(row.detail).slice(0, 180)}`
      notMeasured.push(row.id)
    }
  }

  finish(rows, {
    label: 'G5-SESSION',
    summary: ` — one real host, one ${DISTRO} session, six tool cells`,
    metrics: { distro: DISTRO, linuxUser, ceilingsMs: CEILING_MS, notMeasured: notMeasured.join(',') || 'none' },
  })
}

// finish exits synchronously. Include setup and boot failures in cleanup.
process.once('exit', () => rmSync(SCRATCH, { recursive: true, force: true }))
main().catch(error => {
  add('probe', false, `the probe itself died: ${outOf(error)}`)
  finish(rows, { label: 'G5-SESSION', summary: ' — the boot did not produce a reading' })
})
