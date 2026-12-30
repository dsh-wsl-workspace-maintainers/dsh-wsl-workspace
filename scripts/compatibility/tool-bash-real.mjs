// #51. Drive the host's own bash through the mounted executor, then repeat
// with execute removed. A launch failure for any other reason fails the control.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hostFile, repoRoot } from '../../tests/support/host-closure.mjs'
import { plane } from './plane.mjs'
import { frame, linuxHome, observations, oneShot, sessionCwd, shellExecutor, username } from './host-services.mjs'

const { check, results, passed } = observations()
const missing = [
  '@deepseek-ai/cordis', '@deepseek-ai/dsh-subprocess-local', '@deepseek-ai/dsh-shell-env',
  '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-tool-bash',
].filter(name => hostFile(name) === null)
check('host-packages', !missing.length, missing.length ? 'cannot resolve ' + missing.join(', ') : 'all six host modules resolved')
if (missing.length) {
  console.error('tool-bash-real: RED — the driver would test nothing without the host it claims to drive')
  process.exit(1)
}

const Executor = await shellExecutor()
if (typeof Executor !== 'function') throw new Error(`FAIL executor — ${frame()}`)
const args = {
  command: 'echo BASH_TOOL_OK_$(( 13 * 7 )); pwd; whoami; false; echo exit_code=$?',
  description: 'compatibility driver: the host bash tool against the mounted plugin',
  timeoutMs: 20_000,
}

async function invoke(executor, control = false) {
  const { ctx, owner } = await oneShot(executor, 'session-tool-bash-real', 1024 * 1024)
  try {
    const tool = ctx.tools.get('bash')
    if (!control) {
      const name = ctx.shell?.constructor?.name
      check('ctx.shell is the plugin executor', name === 'WslShellExecutor', `ctx.shell is ${name}`)
      check('bash tool registered', tool !== undefined)
    }
    if (!tool) throw new Error('no bash tool in the registry')
    const started = Date.now()
    const result = await tool.execute(args, { agent: owner, signal: AbortSignal.timeout(30_000) })
    console.log(`  tool returned in ${Date.now() - started}ms, kind=${result?.kind}`)
    return result
  } finally {
    await ctx.fiber.dispose()
  }
}

let failure
const result = await invoke(Executor).catch(error => { failure = String(error?.message ?? error) })
const text = String(result?.stdout?.text ?? '')
const stderr = String(result?.stderr?.text ?? '')
check('tool returned a foreground result', failure === undefined && result?.kind === 'foreground', failure?.slice(0, 160))
check('computed answer came back, not the echoed command', text.includes('BASH_TOOL_OK_91'), JSON.stringify(text.slice(0, 120)))
check('the UNC session cwd became the Linux cwd', text.includes(linuxHome), `expected ${linuxHome} in ${JSON.stringify(text)}`)
check('the command ran as the session user', text.split(/\r?\n/).includes(username), JSON.stringify(text))
check('a failing command reports its exit code through the tool', text.includes('exit_code=1'), JSON.stringify(text))
check('stderr came back empty', result?.stderr?.text === '', JSON.stringify(stderr.slice(0, 200)))

async function expectMutantFailure(executor, how) {
  let message
  const mutant = await invoke(executor, true).catch(error => { message = String(error?.message ?? '') })
  check(`mutation control (${how}): removing \`execute\` breaks the host call`,
    /ctx\.shell\.execute is not a function/.test(message),
    message?.slice(0, 120) ?? `the mutant returned ${JSON.stringify(String(mutant?.stdout?.text ?? '').slice(0, 60))}`)
}

if (plane() === 'lib') {
  // Mutate a temporary copy of the shipped bytes. Keep bare imports local
  // and resolve the bundle's relative imports against their original path.
  const file = join(repoRoot, 'lib', 'shell.js')
  const source = readFileSync(file, 'utf8')
  const anchor = '\tasync execute(spec) {'
  const hits = source.split(anchor).length - 1
  if (hits !== 1) {
    check('mutation control applies to the built file', false, `anchor found ${hits} times in ${file}`)
  } else {
    const cache = join(repoRoot, 'node_modules', '.cache')
    mkdirSync(cache, { recursive: true })
    const scratch = mkdtempSync(join(cache, 'dsh-tool-bash-real-'))
    try {
      const relocated = source.replace(/(\bfrom\s+['"])(\.\.?\/[^'"]+)(['"])/g,
        (_, open, spec, close) => open + pathToFileURL(resolve(dirname(file), spec)).href + close)
      const mutant = join(scratch, 'shell-mutant.js')
      writeFileSync(mutant, relocated.replace(anchor, '\tasync executeRemovedByMutation(spec) {'))
      await expectMutantFailure((await import(pathToFileURL(mutant).href)).default, 'built lib/shell.js')
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
} else {
  // Node cannot strip types under node_modules. Shadow just the source method.
  class MutantExecutor extends Executor {}
  MutantExecutor.prototype.execute = undefined
  await expectMutantFailure(MutantExecutor, 'src class, prototype')
}

console.log(`${passed()}/${results.length} checks passed (${frame()}, cwd=${sessionCwd}, ${sep === '\\' ? 'win32' : 'non-win32'})`)
if (results.length !== 10 || passed() !== results.length) {
  console.error(`tool-bash-real: RED — ran ${results.length} checks, expected all 10 to pass`)
  process.exitCode = 1
}
