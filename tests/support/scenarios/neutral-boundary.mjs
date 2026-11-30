import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createTempDir, wslGitRepo } from '../fixture-recipes.mjs'
import { loadHostModules, productionProfileRows } from '../profile-factory.mjs'
import { blockedError } from '../three-arm-runner.mjs'

const PROBE = 'neutral-three-arm-probe'

// BLOCKED means the machine cannot answer. The cause is read, not guessed: ENOENT is wsl.exe missing from PATH; WSL_E_DISTRO_NOT_FOUND is wsl.exe's own token, written to STDOUT as UTF-16LE.
function environmentBlocked (error, distro) {
  const message = String(error?.message ?? error)
  if (error?.code === 'ENOENT') return blockedError('WSL_UNAVAILABLE', `wsl.exe is not on PATH; the WSL arm cannot run (${message})`, error)
  if (/WSL_E_DISTRO_NOT_FOUND|WSL_E_DEFAULT_DISTRO_NOT_FOUND|WSL_E_WSL_OPTIONAL_COMPONENT_REQUIRED/.test(message)) {
    return blockedError('WSL_UNAVAILABLE', `no usable WSL distribution ${JSON.stringify(distro)} (${message})`, error)
  }
  return undefined
}

// A and B get the same rows at the same sandbox mode; B adds the plugin row and its world, so the execution world is the only variable. A needs neither WSL nor the pinned closure.
async function prepare ({ arm }) {
  if (arm === 'A') {
    const cwd = createTempDir('dsh-three-arm-a-')
    return {
      cwd,
      preset: 'three-arm',
      driverOptions: productionProfileRows(undefined, cwd, { withWorld: false, withPlugin: false }),
      cleanup: () => rmSync(cwd, { recursive: true, force: true }),
    }
  }
  const distro = process.env.WSL_COMPAT_DISTRO ?? 'Ubuntu'
  let repo
  try {
    repo = wslGitRepo({ distro, files: { 'probe.txt': `${PROBE}\n` } })
  } catch (error) {
    throw environmentBlocked(error, distro) ?? error
  }
  try {
    const modules = await loadHostModules()
    return {
      ...repo,
      preset: 'three-arm',
      driverOptions: productionProfileRows(modules, repo.cwd),
      probeFile: join(repo.cwd, 'probe.txt'),
    }
  } catch (error) {
    await repo.cleanup()
    throw error
  }
}

function samePath (left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  return left.replaceAll('/', '\\').toLowerCase() === right.replaceAll('/', '\\').toLowerCase()
}

// One tool call: its value, or the refusal the tool layer gave (a realm that does not own the tool).
async function tool (driver, session, name, args) {
  try {
    const raw = await driver.dispatchTool({
      sessionId: session.sessionId,
      calls: [{ id: `${session.sessionId}-${name}`, name, arguments: JSON.stringify(args) }],
    })
    const result = raw?.results?.[0]?.result
    if (result?.isError === true) return { refused: result?.error?.info?.code ?? result?.error?.code ?? 'ERROR' }
    return { value: result?.value }
  } catch (error) {
    return { refused: 'THREW', message: String(error?.message ?? error) }
  }
}

function service (driver, session, method, args = []) {
  return driver.callService({ sessionId: session.sessionId, service: 'workingDirectory', method, args })
}

// A: the root realm resolves+stats a Windows directory and does not serve a WSL-only tool. The refusal is the control for B: a realm that served both would make B's success meaningless.
async function runA (driver, session) {
  const ensured = await service(driver, session, 'ensure')
  const wslTool = await tool(driver, session, 'bash', { command: 'true' })
  return {
    ok: samePath(ensured, session.cwd) && wslTool.refused !== undefined,
    provider: 'host', realm: 'root', argv: ['workingDirectory.ensure', 'bash'], exitCode: 0,
    detail: `ensure=${samePath(ensured, session.cwd) ? 'session directory' : 'other path'}; bash=${wslTool.refused ?? 'ran'}`,
  }
}

// B: the positive control for the other realm; the generated world runs the shell and reads through its fs.
async function runB (driver, session, prepared) {
  const shell = await tool(driver, session, 'bash', { command: `printf '%s\\n' '${PROBE}'; pwd`, description: 'neutral B WSL probe' })
  const text = String(shell.value?.stdout?.text ?? '')
  if (shell.value?.exitCode !== 0 || !text.includes(PROBE) || !text.includes(prepared.linuxCwd)) {
    return {
      ok: false, provider: 'wsl-world', realm: 'wsl-world', argv: ['bash'], exitCode: shell.value?.exitCode ?? null,
      detail: `bash=${shell.refused ?? `exit ${shell.value?.exitCode ?? null}`}, marker=${text.includes(PROBE)}, cwd=${text.includes(prepared.linuxCwd)}`,
    }
  }
  const read = await tool(driver, session, 'read', { file_path: prepared.probeFile })
  return {
    ok: read.refused === undefined && JSON.stringify(read.value).includes(PROBE),
    provider: 'wsl-world', realm: 'wsl-world', argv: ['bash', 'read'], exitCode: 0,
    detail: `bash ran in the world; read=${read.refused ?? 'returned the probe'}`,
  }
}

// C: the host service on a WSL session, and nothing B already measured. `set`/`ensure` commit a real WSL
// subdirectory; deleting it must change the same `ensure` answer (recover the original project, or refuse).
// A header echo would return the removed path twice, and C repeats no bash that could be a shell hiccup.
async function runC (driver, session) {
  const probeDir = join(session.cwd, 'ensure-probe')
  let set
  let present
  let after
  try {
    mkdirSync(probeDir)
    set = await service(driver, session, 'set', [probeDir])
    present = await service(driver, session, 'ensure')
    rmSync(probeDir, { recursive: true, force: true })
    try {
      after = { kind: 'recovered', value: await service(driver, session, 'ensure') }
    } catch (error) {
      after = { kind: 'refused', value: String(error?.message ?? error) }
    }
  } finally {
    rmSync(probeDir, { recursive: true, force: true })
  }
  const committed = samePath(set, probeDir) && samePath(present, probeDir)
  const answeredByFilesystem = after.kind === 'refused' || samePath(after.value, session.cwd)
  return {
    ok: committed && answeredByFilesystem && !samePath(after.value, probeDir),
    provider: 'host', realm: 'root', argv: ['workingDirectory.set', 'workingDirectory.ensure'], exitCode: 0,
    detail: `committed=${committed}; after-removal=${after.kind} -> ${after.value}`,
  }
}

async function run ({ arm, driver, session, prepared }) {
  if (arm === 'A') return runA(driver, session)
  if (arm === 'B') return runB(driver, session, prepared)
  return runC(driver, session)
}

export function neutralBoundaryScenario () {
  return { name: 'neutral-host-plugin-boundary', arms: ['A', 'B', 'C'], prepare, run }
}