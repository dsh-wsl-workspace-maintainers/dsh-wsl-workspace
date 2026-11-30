import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DriverContractError, withDriverLimits } from './driver-contract.mjs'
import { canonicalUrl, hostFile, mountedPath, mountedRow, repoRoot } from './host-closure.mjs'

export async function loadHostModules () {
  const profileBoot = hostFile('@deepseek-ai/dsh', { subpath: ['lib', 'profile-boot.js'] })
  const launchEnvironment = hostFile('@deepseek-ai/dsh-launch-environment')
  const sessionPackage = hostFile('@deepseek-ai/dsh-session')
  const presetFile = hostFile('@deepseek-ai/dsh-web-app', { subpath: ['presets', 'standard.patch.yml'] })
  if (profileBoot === null || launchEnvironment === null || sessionPackage === null || presetFile === null) {
    throw new DriverContractError('HOST_CLOSURE_MISSING', 'pinned host packages are absent; run node ci/install-pinned.mjs')
  }
  const { runProfile } = await import(canonicalUrl(profileBoot))
  const { createLaunchEnvironmentSnapshot } = await import(canonicalUrl(launchEnvironment))
  const { Session, SESSION_FORMAT_VERSION } = await import(canonicalUrl(sessionPackage))
  const { transformPresetForWsl } = await import(canonicalUrl(join(repoRoot, 'src', 'host', 'variants.ts')))
  return { runProfile, createLaunchEnvironmentSnapshot, Session, SESSION_FORMAT_VERSION, transformPresetForWsl, presetFile }
}

export function shippedPresetBody (presetFile) {
  const source = readFileSync(presetFile, 'utf8').split('\n')
  const pluginsAt = source.findIndex(line => /^ +plugins:\s*$/.test(line))
  if (pluginsAt < 0) throw new DriverContractError('PRESET_INVALID', 'shipped preset has no plugins block')
  const indent = /^(\s*)/.exec(source[pluginsAt + 1])?.[1].length
  if (indent === undefined) throw new DriverContractError('PRESET_INVALID', 'shipped preset has an empty plugins block')
  let end = source.length
  for (let index = pluginsAt + 1; index < source.length; index += 1) {
    if (/^[A-Za-z]/.test(source[index])) { end = index; break }
  }
  return source.slice(pluginsAt + 1, end).map(line => line.replace(new RegExp(`^ {${indent}}`), '')).join('\n')
}

export function generateWorldRows (modules, { mode = 'session' } = {}) {
  const libPath = file => join(repoRoot, 'lib', file).replaceAll('\\', '/')
  const generated = modules.transformPresetForWsl(shippedPresetBody(modules.presetFile), libPath('shell.js'), libPath('fs.js'), {
    relayPath: libPath('wsl-relay.js'),
    nodePath: process.execPath.replaceAll('\\', '/'),
    sandboxPath: libPath('wsl-sandbox.js'),
    bashPath: libPath('wsl-bash-tool.js'),
    terminalTool: libPath('wsl-terminal-tool.js'),
    mode,
  }, libPath('wsl-search.js'), libPath('wsl-jobs.js'))
  const lines = generated.split('\n')
  const worldAt = lines.findIndex(line => line === '- id: wsl-world')
  if (worldAt < 0) throw new DriverContractError('PRESET_INVALID', 'generated preset has no wsl-world group')
  return lines.slice(worldAt).filter(line => line.trim() !== '').map(line => `    ${line}`)
}

export function productionProfileRows (modules, cwd, { mode = 'session', sandboxMode = 'danger-full-access', withWorld = true, withPlugin = true } = {}) {
  const libPath = file => join(repoRoot, 'lib', file).replaceAll('\\', '/')
  return {
    profileRows: [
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
      `        mode: ${sandboxMode}`,
      `        workspaceRoot: "${cwd.replaceAll('\\', '\\\\')}"`,
      ...mountedRow('sandbox', '@deepseek-ai/dsh-sandbox-local'),
      '    - id: webserver',
      `      name: '${mountedPath('@deepseek-ai/dsh-host-webserver')}'`,
      '      config:',
      '        host: 127.0.0.1',
      '        port: 0',
      ...(withPlugin ? ['    - id: dsh-wsl-workspace', `      name: '${libPath('index.js')}'`] : []),
    ],
    worldRows: withWorld ? generateWorldRows(modules, { mode }) : [],
  }
}

export function createProfileHome ({ preset = 'driver', rows, worldRows = [], homeRoot = tmpdir() } = {}) {
  if (!Array.isArray(rows)) throw new DriverContractError('PROFILE_ROWS_INVALID', 'rows must be an array')
  const home = mkdtempSync(join(homeRoot, 'dsh-profile-'))
  try {
    const profileDir = join(home, 'profiles', preset)
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify({
      name: `dsh-profile-${preset}`, private: true, dependencies: {}, dsh: { profile: { bundles: [] } },
    }, null, 2)}\n`, 'utf8')
    const overlay = join(home, 'overlay.yml')
    writeFileSync(overlay, ['- insert:', ...rows, ...worldRows, ''].join('\n'), 'utf8')
    return { home, overlay, cleanup: () => rmSync(home, { recursive: true, force: true }) }
  } catch (error) {
    rmSync(home, { recursive: true, force: true })
    throw error
  }
}

export async function bootProfile ({ modules, home, preset, overlay, timeoutMs = 150_000 } = {}) {
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  let handle
  try {
    const environment = modules.createLaunchEnvironmentSnapshot([{ source: 'process', values: { ...process.env } }])
    await withDriverLimits(async operationSignal => {
      handle = await modules.runProfile({ environment, profile: preset, patchFiles: [overlay], args: [] })
      if (operationSignal.aborted) {
        try { await shutdownProfile(handle) } finally { handle = undefined }
        operationSignal.throwIfAborted()
      }
      const loader = handle.ctx.get('loader', false)
      if (loader === undefined || typeof loader.await !== 'function') {
        throw new DriverContractError('LOADER_MISSING', 'booted profile has no loader.await()')
      }
      await loader.await()
    }, { timeoutMs, maxOutputBytes: null, label: 'profile boot' })
    return { handle, previousHome }
  } catch (error) {
    if (handle?.shutdown !== undefined) {
      try { await shutdownProfile(handle) } catch { /* preserve the boot failure */ }
    }
    if (process.env.DSH_HOME === home) {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    }
    throw error
  }
}

export function createSessionRecord (modules, { id, cwd }) {
  return modules.Session.create(id, undefined, {
    version: modules.SESSION_FORMAT_VERSION,
    id,
    createdAt: Date.now(),
    isSeeded: false,
    cwd,
  })
}

export function createAgentRecord (session, id) {
  return {
    id: `agent-${id}`,
    options: { provider: 'in-process', model: 'in-process' },
    session,
    ctx: {
      fiber: { assertActive () {} },
      on: () => () => {},
      effect: fn => { try { fn?.() } catch { /* detached fixture has no lifecycle */ } return () => {} },
    },
  }
}

export async function shutdownProfile (handle) {
  const shutdown = handle?.shutdown
  if (typeof shutdown === 'function') return shutdown()
  if (shutdown !== undefined && typeof shutdown.shutdown === 'function') return shutdown.shutdown(0)
}

export function restoreProfileHome (previousHome, home) {
  if (process.env.DSH_HOME !== home) return
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
}
