/**
 * Chain probes, batch 1: search (chain 3) and the run_code guard (chain 9).
 *
 * Chain 3 is driven through the *real* registered tool: `apply` is called with a tools registry that
 * captures the tool objects, then the grep tool's `execute` runs against a real distribution. That
 * exercises the shipped script, `buildWslArgv`, `execFile`, and the NUL parser together.
 *
 * Chain 9 is pure: three exported functions over fabricated call shapes.
 *
 * Usage: node probes/chain3-9.mjs [distro]
 */
import { Context } from '@deepseek-ai/cordis'
import { spawn } from 'node:child_process'
import { isWsl9pRoot, refusalForRoot, denyRunCodeOn9p } from '../src/host/wsl-run-code-guard.ts'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function wsl(args) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const out = []
    const err = []
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }))
  })
}

// ------------------------------------------------------------------ chain 9
{
  const cases = [
    ['9p-unc', '\\\\wsl.localhost\\Ubuntu\\home\\x'],
    ['9p-legacy', '\\\\wsl$\\Ubuntu\\home\\x'],
    ['smb', '\\\\server\\share\\x'],
    ['drive', 'C:\\work'],
  ]
  say('guard-root', Object.fromEntries(cases.map(([k, v]) => [k, isWsl9pRoot(v)])))

  const policy = { mode: 'workspace-write', workspaceRoot: '\\\\wsl.localhost\\Ubuntu\\home\\x' }
  const exec = { name: 'run_code', agent: { session: { cwd: policy.workspaceRoot } } }
  say('guard-deny-write-9p', { refused: denyRunCodeOn9p(exec, policy) !== undefined, text: String(denyRunCodeOn9p(exec, policy)).slice(0, 60) })
  say('guard-allow-readonly', { refused: denyRunCodeOn9p(exec, { ...policy, mode: 'read-only' }) !== undefined })
  say('guard-allow-drive', { refused: denyRunCodeOn9p({ ...exec, agent: { session: { cwd: 'C:\\work' } } }, { ...policy, workspaceRoot: 'C:\\work' }) !== undefined })
  say('guard-other-tool', { refused: denyRunCodeOn9p({ name: 'bash', agent: exec.agent }, policy) !== undefined })
  say('guard-refusal-head', { text: refusalForRoot(policy.workspaceRoot).slice(0, 80) })
}

// ------------------------------------------------------------------ chain 3
const dir = '/tmp/dsh-boundary-grep'
await wsl(['-e', 'bash', '-c', `rm -rf ${dir}; mkdir -p ${dir}; printf 'needle one\\n' > ${dir}/plain.txt; printf 'needle two\\n' > ${dir}/dir-with-*.txt; printf 'other\\n' > ${dir}/other.txt`])
await wsl(['-e', 'bash', '-c', `printf 'needle in newline name\\n' > $'${dir}/line\\nbreak.txt'`])

const mod = await import('../src/host/wsl-search.ts')
const captured = []
const ctx = new Context()
ctx.provide('tools')
ctx.set('tools', { register(tool) { captured.push(tool); return () => {} } })
const config = mod.Config({ distro: DISTRO })
mod.apply(ctx, config)

const tool = captured.find(candidate => /grep/i.test(candidate.name ?? ''))
say('register', { tools: captured.map(t => t.name), grepFound: tool !== undefined })

const sessionCwd = `\\\\wsl.localhost\\${DISTRO}\\tmp\\dsh-boundary-grep`
const exec = { signal: undefined, agent: { session: { header: { cwd: sessionCwd } } } }

const result = await tool.execute({ pattern: 'needle', include: '*.txt' }, exec)
say('grep-basic', {
  matches: result.matches.length,
  paths: result.matches.map(m => m.path),
  // A filename with a newline must survive as ONE record, not split into two.
  newlineNameIntact: result.matches.some(m => String(m.path).includes('line')),
})

// A pattern that is not a valid regex must be classified, not thrown raw.
try {
  const bad = await tool.execute({ pattern: '*broken(', include: '*.txt' }, exec)
  say('grep-bad-pattern', { matches: bad.matches.length })
} catch (error) {
  say('grep-bad-pattern', { threw: true, name: error.name ?? null, message: String(error.message).slice(0, 70) })
}

// Cancellation: an already-aborted signal must not run the search.
try {
  const aborted = await tool.execute({ pattern: 'needle' }, { ...exec, signal: AbortSignal.abort() })
  say('grep-pre-aborted', { matches: aborted.matches.length })
} catch (error) {
  say('grep-pre-aborted', { threw: true, name: error.name ?? null, message: String(error.message).slice(0, 70) })
}

// A directory that is not there: the script's exit code is what tells "empty" from "missing".
const absent = await tool.execute({ pattern: 'needle', path: '/tmp/dsh-boundary-not-here-9c1f' }, exec).catch(error => ({ error }))
say('grep-absent-dir', { matches: absent.matches?.length ?? null, threw: absent.error !== undefined, message: absent.error ? String(absent.error.message).slice(0, 70) : null })

await wsl(['-e', 'bash', '-c', `rm -rf ${dir}`])