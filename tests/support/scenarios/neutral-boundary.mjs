import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { createTempDir, wslGitRepo } from '../fixture-recipes.mjs'
import { generateWorldRows, loadHostModules } from '../profile-factory.mjs'
import { mountedPath, mountedRow, repoRoot } from '../host-closure.mjs'
import { InProcessDriver } from '../drivers/in-process.mjs'
import { createTelemetry } from '../telemetry.mjs'
import { runThreeArms } from '../three-arm-runner.mjs'

const PROBE = 'neutral-three-arm-probe'

function rows (cwd, withWorld) {
  return [
    ...mountedRow('system-prompt', '@deepseek-ai/dsh-system-prompt'),
    ...mountedRow('tools', '@deepseek-ai/dsh-tools'),
    ...mountedRow('tool-executor-native', '@deepseek-ai/dsh-tool-executor-native'),
    ...mountedRow('tool-fs', '@deepseek-ai/dsh-tool-fs'),
    ...mountedRow('working-directory', '@deepseek-ai/dsh-working-directory'),
    ...mountedRow('subprocess-local', '@deepseek-ai/dsh-subprocess-local'),
    ...mountedRow('fs-local', '@deepseek-ai/dsh-fs-local'),
    ...mountedRow('session-projection', '@deepseek-ai/dsh-session-projection'),
    '    - id: sandbox-policy',
    `      name: '${mountedPath('@deepseek-ai/dsh-sandbox-policy')}'`,
    '      config:',
    `        mode: ${withWorld ? 'danger-full-access' : 'workspace-write'}`,
    `        workspaceRoot: "${cwd.replaceAll('\\', '\\\\')}"`,
    ...mountedRow('sandbox', '@deepseek-ai/dsh-sandbox-local'),
    '    - id: webserver',
    `      name: '${mountedPath('@deepseek-ai/dsh-host-webserver')}'`,
    '      config:',
    '        host: 127.0.0.1',
    '        port: 0',
    ...(withWorld ? ['    - id: dsh-wsl-workspace', `      name: '${join(repoRoot, 'lib', 'index.js').replaceAll('\\', '/')}'`] : []),
  ]
}

async function prepare ({ arm }) {
  if (arm === 'A') {
    const cwd = createTempDir('dsh-three-arm-a-')
    return {
      cwd,
      preset: 'three-arm',
      driverOptions: { profileRows: rows(cwd, false), worldRows: [] },
      cleanup: () => rmSync(cwd, { recursive: true, force: true }),
    }
  }
  const distro = process.env.WSL_COMPAT_DISTRO ?? 'Ubuntu'
  const repo = wslGitRepo({ distro, files: { 'probe.txt': `${PROBE}\n` } })
  try {
    const modules = await loadHostModules()
    return {
      ...repo,
      preset: 'three-arm',
      driverOptions: { profileRows: rows(repo.cwd, true), worldRows: generateWorldRows(modules, { mode: 'session' }) },
      probeFile: join(repo.cwd, 'probe.txt'),
    }
  } catch (error) {
    await repo.cleanup()
    throw error
  }
}

function valueOf (result) {
  const first = result?.results?.[0]
  if (first?.result?.isError) throw new Error(JSON.stringify(first.result.value ?? first.result))
  return first?.result?.value
}

async function dispatch (driver, session, name, args) {
  return valueOf(await driver.dispatchTool({
    sessionId: session.sessionId,
    calls: [{ id: `${session.sessionId}-${name}`, name, arguments: JSON.stringify(args) }],
  }))
}

async function run ({ arm, driver, session, prepared }) {
  if (arm === 'A') {
    const cwd = await driver.callService({ sessionId: session.sessionId, service: 'workingDirectory', method: 'get', args: [] })
    return {
      ok: typeof cwd === 'string' && cwd.replaceAll('/', '\\').toLowerCase() === session.cwd.replaceAll('/', '\\').toLowerCase(),
      provider: 'host', realm: 'root', argv: ['workingDirectory.get'], exitCode: 0,
    }
  }
  const result = await dispatch(driver, session, 'bash', { command: `printf '%s\\n' '${PROBE}'; pwd`, description: `neutral ${arm} WSL probe` })
  if (result?.exitCode !== 0 || !String(result?.stdout?.text ?? '').includes(PROBE) || !String(result?.stdout?.text ?? '').includes(prepared.linuxCwd)) {
    return { ok: false, provider: 'wsl-world', realm: 'wsl-world', argv: ['bash'], exitCode: result?.exitCode ?? null }
  }
  if (arm === 'B') {
    const read = await dispatch(driver, session, 'read', { file_path: prepared.probeFile })
    return { ok: JSON.stringify(read).includes(PROBE), provider: 'wsl-world', realm: 'wsl-world', argv: ['bash', 'read'], exitCode: 0 }
  }
  const cwd = await driver.callService({ sessionId: session.sessionId, service: 'workingDirectory', method: 'get', args: [] })
  return {
    ok: typeof cwd === 'string' && cwd.replaceAll('/', '\\').toLowerCase().startsWith('\\\\wsl.localhost\\'),
    provider: 'host', realm: 'root', argv: ['workingDirectory.get'], exitCode: 0,
  }
}

export function neutralBoundaryScenario () {
  return { name: 'neutral-host-plugin-boundary', arms: ['A', 'B', 'C'], prepare, run }
}

export async function runNeutralBoundary ({ argv = process.argv.slice(2) } = {}) {
  const report = await runThreeArms({
    scenario: neutralBoundaryScenario(),
    argv,
    driverFactory: ({ arm, prepared }) => new InProcessDriver({ ...prepared.driverOptions, arm, telemetry: createTelemetry({ arm, argv }) }),
  })
  for (const row of report.arms) console.log(JSON.stringify(row))
  console.log(JSON.stringify({ scenario: report.scenario, verdict: report.verdict, exitCode: report.exitCode, attribution: report.attribution }))
  return report
}
