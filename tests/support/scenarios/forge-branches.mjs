import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mountedRow, mountedPath, repoRoot } from '../host-closure.mjs'
import { generateWorldRows, loadHostModules } from '../profile-factory.mjs'
import { blockedError } from '../three-arm-runner.mjs'

const PROBE_TEXT = 'dsh-three-arm-forge-probe'
const PROBE_FILE = 'three-arm-probe.txt'
const EXPECTED_BRANCH = 'three-arm-probe'
const BASH_COMMAND = `printf '%s\\n' '${PROBE_TEXT}'; pwd`
const GIT_COMMAND = "git for-each-ref --sort=-committerdate --count=100 '--format=%(refname:lstrip=2)' refs/heads/"

const libPath = file => join(repoRoot, 'lib', file).replaceAll('\\', '/')
const isUnc = value => typeof value === 'string' && /^\\\\wsl\.(?:localhost|\$)\\/i.test(value)
const isWslPath = value => isUnc(value) || (typeof value === 'string' && value.startsWith('/'))
const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`

function decodeWslOutput (value) {
  if (value === undefined || value === null) return ''
  if (!Buffer.isBuffer(value)) return String(value)
  if (value.length >= 2 && value[0] === 0xff && value[1] === 0xfe) return value.subarray(2).toString('utf16le')
  return value.includes(0) ? value.toString('utf16le') : value.toString('utf8')
}

function processFailure (label, result) {
  const stderr = decodeWslOutput(result.stderr)
  const error = new Error(`${label} failed (${result.signal ?? result.status ?? 'spawn-error'}): ${stderr || result.error?.message || 'no diagnostic'}`)
  error.stderr = stderr
  error.stderrBase64 = Buffer.isBuffer(result.stderr) ? result.stderr.toString('base64') : Buffer.from(stderr, 'utf8').toString('base64')
  error.stderrEncoding = Buffer.isBuffer(result.stderr) && result.stderr.includes(0) ? 'utf16le' : 'utf8'
  return error
}

function runWsl (distro, args, { label, timeoutMs = 60_000 } = {}) {
  const result = spawnSync('wsl.exe', ['-d', distro, '--exec', ...args], {
    encoding: null,
    windowsHide: true,
    timeout: timeoutMs,
  })
  if (result.error) {
    const error = blockedError('WSL_UNAVAILABLE', `WSL is unavailable: ${result.error.message}`, result.error)
    error.stderr = decodeWslOutput(result.stderr)
    error.stderrBase64 = Buffer.isBuffer(result.stderr) ? result.stderr.toString('base64') : ''
    throw error
  }
  if (result.status !== 0) throw processFailure(label ?? 'wsl command', result)
  return result
}

function probeWsl (distro) {
  const result = spawnSync('wsl.exe', ['-d', distro, '--exec', 'bash', '-lc', 'command -v git >/dev/null'], {
    encoding: null,
    windowsHide: true,
    timeout: 30_000,
  })
  if (result.error) {
    throw blockedError('WSL_UNAVAILABLE', `WSL is unavailable: ${result.error.message}`, result.error)
  }
  if (result.status !== 0) {
    const error = processFailure(`WSL probe for ${distro}`, result)
    error.code = 'WSL_UNAVAILABLE'
    throw error
  }
}

function windowsRepo () {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-three-arm-win-'))
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'dsh-three-arm',
    GIT_AUTHOR_EMAIL: 'dsh-three-arm@local',
    GIT_COMMITTER_NAME: 'dsh-three-arm',
    GIT_COMMITTER_EMAIL: 'dsh-three-arm@local',
  }
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed (${result.status}): ${result.stderr}`)
    return result
  }
  try {
    git('init', '-q', '-b', 'main')
    writeFileSync(join(cwd, PROBE_FILE), `${PROBE_TEXT}\n`, 'utf8')
    git('add', PROBE_FILE)
    git('commit', '-q', '-m', 'seed')
    git('branch', EXPECTED_BRANCH)
    return cwd
  } catch (error) {
    rmSync(cwd, { recursive: true, force: true })
    throw error
  }
}

function wslRepo (distro) {
  probeWsl(distro)
  const linuxCwd = `/tmp/dsh-three-arm-${process.pid}-${randomUUID()}`
  const script = [
    'set -euo pipefail',
    `root=${shellQuote(linuxCwd)}`,
    'mkdir -p -- "$root"',
    'git -C "$root" init -q -b main',
    'git -C "$root" config user.name dsh-three-arm',
    'git -C "$root" config user.email dsh-three-arm@local',
    `printf '%s\\n' '${PROBE_TEXT}' > "$root/${PROBE_FILE}"`,
    'git -C "$root" add .',
    'git -C "$root" commit -q -m seed',
    `git -C "$root" branch '${EXPECTED_BRANCH}'`,
    'printf \'%s\\n\' "$root"',
  ].join('\n')
  try {
    runWsl(distro, ['bash', '-lc', script], { label: 'WSL scratch repo' })
  } catch (error) {
    throw error
  }
  const cwd = `\\\\wsl.localhost\\${distro}${linuxCwd.replaceAll('/', '\\')}`
  return {
    cwd,
    linuxCwd,
    cleanup: async () => {
      runWsl(distro, ['bash', '-lc', `root=${shellQuote(linuxCwd)}; case "$root" in /tmp/dsh-three-arm-*) rm -rf -- "$root";; *) exit 64;; esac`], {
        label: 'WSL scratch repo cleanup',
      })
    },
  }
}

function forgeSupportRows () {
  return [
    ...mountedRow('session', '@deepseek-ai/dsh-session'),
    ...mountedRow('typert', '@deepseek-ai/dsh-typert-registry'),
    ...mountedRow('agent', '@deepseek-ai/dsh-agent'),
    ...mountedRow('shell-env', '@deepseek-ai/dsh-shell-env'),
    ...mountedRow('bash-sandbox', '@deepseek-ai/dsh-bash-sandbox'),
    ...mountedRow('working-directory', '@deepseek-ai/dsh-working-directory'),
  ]
}

function forgeRows () {
  return [
    ...mountedRow('worktree', '@deepseek-ai/dsh-experimental-worktree'),
    ...mountedRow('tool-worktree', '@deepseek-ai/dsh-experimental-tool-worktree'),
    ...mountedRow('forge', '@deepseek-ai/dsh-experimental-forge'),
    ...mountedRow('forge-github', '@deepseek-ai/dsh-experimental-forge-github'),
    ...mountedRow('forge-session', '@deepseek-ai/dsh-experimental-forge-session'),
    '    - id: optional-forge-panel',
    '      name: cordis:group',
    '      group: true',
    '      isolate:',
    '        worktrees: true',
    '      config:',
    '        - id: forge-worktree',
    `          name: '${mountedPath('@deepseek-ai/dsh-experimental-worktree')}'`,
    '        - id: forge-panel',
    `          name: '${mountedPath('@deepseek-ai/dsh-experimental-client-ui-forge')}'`,
  ]
}

function profileRows (workspaceRoot, withWorld) {
  return [
    ...mountedRow('system-prompt', '@deepseek-ai/dsh-system-prompt'),
    ...mountedRow('tools', '@deepseek-ai/dsh-tools'),
    ...mountedRow('tool-executor-native', '@deepseek-ai/dsh-tool-executor-native'),
    ...mountedRow('subprocess-local', '@deepseek-ai/dsh-subprocess-local'),
    ...mountedRow('fs-local', '@deepseek-ai/dsh-fs-local'),
    ...mountedRow('session-projection', '@deepseek-ai/dsh-session-projection'),
    '    - id: sandbox-policy',
    `      name: '${mountedPath('@deepseek-ai/dsh-sandbox-policy')}'`,
    '      config:',
    `        mode: ${withWorld ? 'danger-full-access' : 'workspace-write'}`,
    `        workspaceRoot: "${workspaceRoot.replaceAll('\\', '\\\\')}"`,
    ...mountedRow('sandbox', '@deepseek-ai/dsh-sandbox-local'),
    '    - id: webserver',
    `      name: '${mountedPath('@deepseek-ai/dsh-host-webserver')}'`,
    '      config:',
    '        host: 127.0.0.1',
    '        port: 0',
    ...(withWorld ? ['    - id: dsh-wsl-workspace', `      name: '${libPath('index.js')}'`] : []),
    ...forgeSupportRows(),
    ...forgeRows(),
  ]
}

async function worldRows () {
  return generateWorldRows(await loadHostModules(), { mode: 'session' })
}

async function prepareRealArm ({ arm }) {
  if (arm === 'A') {
    if (process.platform !== 'win32') throw blockedError('WINDOWS_REQUIRED', 'arm A requires the Windows DSH Host baseline')
    const cwd = windowsRepo()
    return {
      cwd,
      preset: 'three-arm',
      driverOptions: { arm, profileRows: profileRows(cwd, false), worldRows: [] },
      cleanup: async () => rmSync(cwd, { recursive: true, force: true }),
    }
  }

  const distro = process.env.WSL_COMPAT_DISTRO ?? 'Ubuntu'
  const repo = wslRepo(distro)
  try {
    const generated = await worldRows()
    return {
      ...repo,
      preset: 'three-arm',
      driverOptions: { arm, profileRows: profileRows(repo.cwd, true), worldRows: generated },
      linuxCwd: repo.linuxCwd,
      withWorld: true,
      probeFile: join(repo.cwd, PROBE_FILE),
    }
  } catch (error) {
    await repo.cleanup()
    throw error
  }
}

function toolValue (result) {
  const first = result?.results?.[0]
  if (first?.result?.isError) throw new Error(JSON.stringify(first.result.value ?? first.result))
  return first?.result?.value
}

function exactToolStderr (value) {
  const text = value?.stderr?.text
  return typeof text === 'string' ? text : ''
}

async function dispatch (driver, session, name, args) {
  return driver.dispatchTool({
    sessionId: session.sessionId,
    calls: [{ id: `${session.sessionId}-${name}`, name, arguments: JSON.stringify(args) }],
  })
}

async function runForgeBranches ({ arm, driver, session, prepared }) {
  if (arm === 'A' && (prepared.withWorld || isWslPath(session.cwd))) {
    return { ok: false, detail: 'arm A must be a Windows scratch repo without wsl-world' }
  }
  if (arm === 'B' && (!prepared.withWorld || !isWslPath(session.cwd))) {
    return { ok: false, detail: 'arm B must mount the generated wsl-world and use a real WSL path' }
  }
  if (arm === 'C' && !isUnc(session.cwd)) {
    return { ok: false, detail: 'arm C must use a real WSL UNC workspace/session' }
  }

  const observed = {
    provider: arm === 'B' ? 'wsl-world' : 'ForgePanelController',
    realm: arm === 'B' ? 'wsl-world' : 'root',
    argv: arm === 'B' ? ['bash', '-lc', BASH_COMMAND] : ['forgePanel.branches', session.sessionId],
  }

  if (arm === 'B') {
    const bash = toolValue(await dispatch(driver, session, 'bash', { command: BASH_COMMAND, description: 'three-arm B: prove WSL bash' }))
    if (bash?.exitCode !== 0 || !String(bash?.stdout?.text ?? '').includes(PROBE_TEXT) || !String(bash?.stdout?.text ?? '').includes(prepared.linuxCwd)) {
      return { ok: false, ...observed, exitCode: bash?.exitCode ?? null, detail: 'WSL bash capability did not return the probe from the Linux cwd', stderr: exactToolStderr(bash) }
    }
    const read = toolValue(await dispatch(driver, session, 'read', { file_path: prepared.probeFile }))
    if (!JSON.stringify(read ?? null).includes(PROBE_TEXT)) {
      return { ok: false, ...observed, exitCode: 0, detail: 'WSL read capability did not return the probe file' }
    }
    observed.exitCode = 0
  }

  if (arm === 'C') {
    try {
      const git = toolValue(await dispatch(driver, session, 'bash', { command: GIT_COMMAND, description: 'three-arm C: capture exact WSL git stderr' }))
      observed.stderr = exactToolStderr(git)
      observed.stderrBase64 = Buffer.from(observed.stderr, 'utf8').toString('base64')
      observed.exitCode = git?.exitCode ?? null
      if (git?.exitCode !== 0) {
        return { ok: false, ...observed, detail: 'WSL git branch probe failed before Host Forge was called' }
      }
    } catch (error) {
      return {
        ok: false,
        ...observed,
        detail: `WSL git branch probe threw: ${String(error?.message ?? error)}`,
        stderr: typeof error?.stderr === 'string' ? error.stderr : '',
        stderrBase64: typeof error?.stderrBase64 === 'string' ? error.stderrBase64 : '',
      }
    }
  }

  let branches
  try {
    branches = await driver.callService({
      sessionId: session.sessionId,
      service: 'forgePanel',
      method: 'branches',
      args: [],
    })
  } catch (error) {
    return {
      ok: false,
      ...observed,
      detail: `forgePanel.branches threw: ${String(error?.message ?? error)}`,
      error: { name: error?.name ?? 'Error', code: error?.code ?? null, message: String(error?.message ?? error) },
    }
  }

  const listed = Array.isArray(branches?.branches) ? branches.branches : []
  if (typeof branches?.current !== 'string' || !listed.includes(EXPECTED_BRANCH)) {
    return { ok: false, ...observed, branches, detail: `forgePanel.branches did not return ${EXPECTED_BRANCH}` }
  }
  return { ok: true, ...observed, branches, detail: `${arm}: Host Forge returned ${listed.length} branch(es)` }
}

export function forgeBranchesScenario ({ prepare = prepareRealArm } = {}) {
  return {
    name: 'forge-branches',
    arms: ['A', 'B', 'C'],
    prepare,
    run: runForgeBranches,
  }
}

export { EXPECTED_BRANCH, PROBE_FILE, PROBE_TEXT, prepareRealArm, runForgeBranches }
