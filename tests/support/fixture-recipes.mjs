import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export function shellQuote (value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

export function createTempDir (prefix = 'dsh-fixture-', root = tmpdir()) {
  return mkdtempSync(join(root, prefix))
}

export function writeFiles (root, files = {}) {
  for (const [relative, contents] of Object.entries(files)) {
    const target = join(root, relative)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, contents, 'utf8')
  }
}

export function writePresetSources (home, sources = {}) {
  for (const [id, source] of Object.entries(sources)) {
    const directory = join(home, source.dir ?? `src-${id}`)
    writeFiles(directory, {
      'agent.cordis.yml': source.text,
      ...(source.preset === undefined ? {} : { 'preset.yml': source.preset }),
      ...(source.assets ?? {}),
    })
  }
}

export function writeLegacyPreset (home, id, contents = '# legacy\n') {
  writeFiles(join(home, '.agent-presets', id), { 'agent.cordis.yml': contents })
}

function git (cwd, args, env) {
  const result = spawnSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'dsh-fixture',
      GIT_AUTHOR_EMAIL: 'dsh-fixture@local',
      GIT_COMMITTER_NAME: 'dsh-fixture',
      GIT_COMMITTER_EMAIL: 'dsh-fixture@local',
      ...env,
    },
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed (${result.status}): ${result.stderr}`)
  return result
}

export function windowsGitRepo ({ cwd = createTempDir('dsh-windows-repo-'), files = {}, branches = [] } = {}) {
  try {
    git(cwd, ['init', '-q', '-b', 'main'])
    writeFiles(cwd, files)
    git(cwd, ['add', '.'])
    git(cwd, ['commit', '-q', '-m', 'seed'])
    for (const branch of branches) git(cwd, ['branch', branch])
    return { cwd, cleanup: () => rmSync(cwd, { recursive: true, force: true }) }
  } catch (error) {
    rmSync(cwd, { recursive: true, force: true })
    throw error
  }
}

/**
 * wsl.exe writes its diagnostics as UTF-16LE, and for a missing distribution it writes them to STDOUT
 * (measured 2026-11-30: `不存在具有所提供名称的分发。错误代码：Wsl/Service/WSL_E_DISTRO_NOT_FOUND`).
 * Reading STDERR alone loses that token, and an empty message is why an absent distribution used to be
 * reported as a failed command instead of a blocked arm.
 */
export function wslMessage (buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return ''
  return buffer.includes(0) ? buffer.toString('utf16le') : buffer.toString('utf8')
}

export function defaultWslRunner (distro, args, options = {}) {
  const result = spawnSync('wsl.exe', ['-d', distro, '--exec', ...args], {
    encoding: null,
    windowsHide: true,
    timeout: options.timeoutMs ?? 60_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = wslMessage(result.stderr).trim() || wslMessage(result.stdout).trim() || '(no message)'
    throw new Error(`wsl command failed (${result.status}): ${detail}`)
  }
  return result
}

export function wslGitRepo ({ distro = 'Ubuntu', files = {}, branches = [], runner = defaultWslRunner } = {}) {
  const linuxCwd = `/tmp/dsh-wsl-repo-${process.pid}-${randomUUID()}`
  const script = [
    'set -euo pipefail',
    `root=${shellQuote(linuxCwd)}`,
    'mkdir -p -- "$root"',
    'git -C "$root" init -q -b main',
    'git -C "$root" config user.name dsh-fixture',
    'git -C "$root" config user.email dsh-fixture@local',
  ]
  for (const [relative, contents] of Object.entries(files)) {
    script.push(`target="$root"/${shellQuote(relative)}`)
    script.push('mkdir -p -- "$(dirname -- "$target")"')
    script.push(`printf '%s' ${shellQuote(contents)} > "$target"`)
  }
  script.push('git -C "$root" add .')
  script.push('git -C "$root" commit -q -m seed')
  for (const branch of branches) script.push(`git -C "$root" branch ${shellQuote(branch)}`)
  script.push(`printf '%s\\n' "$root"`)
  runner(distro, ['bash', '-lc', script.join('\n')])
  return {
    linuxCwd,
    cwd: `\\\\wsl.localhost\\${distro}${linuxCwd.replaceAll('/', '\\')}`,
    cleanup: async () => runner(distro, ['bash', '-lc', `root=${shellQuote(linuxCwd)}; case "$root" in /tmp/dsh-wsl-repo-*) rm -rf -- "$root";; *) exit 64;; esac`]),
  }
}

export function createManualClock (start = 0) {
  let now = start
  return {
    now: () => now,
    set: value => { now = value },
    advance: milliseconds => { now += milliseconds },
  }
}

export function createAbortScope () {
  const controller = new AbortController()
  return {
    signal: controller.signal,
    abort: reason => controller.abort(reason),
    throwIfAborted: () => controller.signal.throwIfAborted(),
  }
}
