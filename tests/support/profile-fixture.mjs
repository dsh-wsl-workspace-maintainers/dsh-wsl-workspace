// Fixtures for probes that boot actual profiles. Keep resolution in host-closure:
// importing one class and mounting a second copy breaks instanceof on Windows.
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalUrl, hostModule, mountedRow, repoRoot } from './host-closure.mjs'

export const libPath = file => join(repoRoot, 'lib', file).replaceAll('\\', '/')
export const message = error => String(error?.message ?? error ?? 'unknown')

// Consumer and session probes need a referenced timer to prevent a pending await
// silently exiting. The other probes own their watchdog or exit explicitly.
function deadline(work, ms, label, referenced) {
  let timer
  const timeout = new Promise((_, reject) => {
    const reason = referenced ? 'exceeded' : 'did not answer within'
    timer = setTimeout(() => reject(new Error(`${label} ${reason} ${ms}ms`)), ms)
    if (!referenced) timer.unref?.()
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}
export const within = (work, ms, label) => deadline(work, ms, label, true)
export const bounded = (work, ms, label) => deadline(work, ms, label, false)

// Search nested groups too. loader.resolve only walks the root store.
export function entryOf(loader, id, parent) {
  return [...loader.entries()].find(entry => entry.options.id === id
    && (parent === undefined || (entry.parent?.ctx?.fiber?.entry?.options?.id ?? 'root') === parent))
}

export function profileDir(home, profile, { scope, dependencies = {}, bundles = [] } = {}) {
  const dir = join(home, 'profiles', profile)
  mkdirSync(dir, { recursive: true })
  if (scope) {
    // Match a profile-local installation: bare imports resolve from the profile.
    const local = join(dir, 'node_modules', '@deepseek-ai')
    mkdirSync(local, { recursive: true })
    for (const pkg of ['dsh-tool-fs', 'dsh-attachment-local', 'dsh-attachment']) {
      const link = join(local, pkg)
      if (!existsSync(link)) symlinkSync(join(scope, pkg), link, 'junction')
    }
  }
  const manifest = { name: `dsh-profile-${profile}`, private: true, dependencies, dsh: { profile: { bundles } } }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  return dir
}

export function overlay(dir, rows) {
  const file = join(dir, 'overlay.yml')
  writeFileSync(file, ['- insert:', ...rows, ''].join('\n'))
  return file
}

export function snapshot(home, createLaunchEnvironmentSnapshot) {
  process.env.DSH_HOME = home
  return createLaunchEnvironmentSnapshot([{ source: 'process', values: { ...process.env } }])
}

export const fileRow = (id, file) => [`    - id: ${id}`, `      name: '${file.replaceAll('\\', '/')}'`]
export const webConfig = ['      config:', '        host: 127.0.0.1', '        port: 0']
export const pluginRow = fileRow('dsh-wsl-workspace', libPath('index.js'))

export function sandboxRows(mode, workspaceRoot) {
  return [
    ...mountedRow('subprocess-local', '@deepseek-ai/dsh-subprocess-local'),
    ...mountedRow('fs-local', '@deepseek-ai/dsh-fs-local'),
    ...sessionRows(),
    ...mountedRow('sandbox-policy', '@deepseek-ai/dsh-sandbox-policy'),
    '      config:',
    `        mode: ${mode}`,
    `        workspaceRoot: "${workspaceRoot.replaceAll('\\', '\\\\')}"`,
    ...mountedRow('sandbox', '@deepseek-ai/dsh-sandbox-local'),
  ]
}

// Read the shipped patch's composition without round-tripping it through a YAML serializer.
export function composition(file, missing = 'the shipped standard preset carries no plugins: block') {
  const lines = readFileSync(file, 'utf8').split('\n')
  const at = lines.findIndex(line => /^ +plugins:\s*$/.test(line))
  if (at < 0) throw new Error(missing)
  const body = lines.slice(at + 1)
  const indent = /^(\s*)/.exec(body[0])[1].length
  const end = body.findIndex(line => /^[A-Za-z]/.test(line))
  const prefix = new RegExp(`^ {${indent}}`)
  return body.slice(0, end < 0 ? undefined : end).map(line => line.replace(prefix, '')).join('\n')
}

export async function sessionWorld(source, ...imagePath) {
  const { transformPresetForWsl } = await import(canonicalUrl(join(repoRoot, 'src', 'host', 'variants.ts')))
  return transformPresetForWsl(source, libPath('shell.js'), libPath('fs.js'), {
    relayPath: libPath('wsl-relay.js'), nodePath: process.execPath.replaceAll('\\', '/'),
    sandboxPath: libPath('wsl-sandbox.js'), bashPath: libPath('wsl-bash-tool.js'),
    terminalTool: libPath('wsl-terminal-tool.js'), terminalService: libPath('wsl-terminal-service.js'), mode: 'session',
  }, libPath('wsl-search.js'), libPath('wsl-jobs.js'), ...imagePath)
}

export function worldRows(generated, mutate = lines => lines, missing = 'the generated variant carries no `- id: wsl-world` group') {
  const lines = generated.split('\n')
  const start = lines.indexOf('- id: wsl-world')
  if (start < 0) throw new Error(missing)
  return mutate(lines.slice(start)).filter(line => line.trim()).map(line => `    ${line}`)
}

// Each boot owns its data and projections. Reusing a Session after shutdown
// leaves it bound to an expired service, even when the next profile is identical.
export const sessionPackages = [
  ['session-data', '@deepseek-ai/dsh-session-data-persisted'],
  ['session-store', '@deepseek-ai/dsh-session-store'],
  ['session-projection', '@deepseek-ai/dsh-session-projection'],
]
// ToolsService only stores contributions. Registration alone does not
// select a dispatcher on 0.3, even when every plugin reports active.
export const toolPackages = [
  ['system-prompt', '@deepseek-ai/dsh-system-prompt'],
  ['tools', '@deepseek-ai/dsh-tools'],
  ['native-registry', '@deepseek-ai/dsh-tool-registry-native'],
]
export const sessionRows = () => sessionPackages.flatMap(([id, name]) => mountedRow(id, name))

export async function detachedSession(ctx, id, cwd) {
  const { namespace: { Session } } = await hostModule('@deepseek-ai/dsh-session-store')
  const data = await ctx.get('sessionData').create(id, { cwd, isSeeded: false })
  return Session.fromData(data, { mode: 'create' })
}
