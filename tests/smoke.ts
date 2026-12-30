// Real WSL smoke. make-smoke-built substitutes both provider imports, so
// the same file and shell operations also exercise the shipped classes.
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WslFileSystem } from '../src/fs.ts'
import { WslShellExecutor } from '../src/shell.ts'
import { defaultDistro, listDistros } from '../src/shared/wsl.ts'
import { joinUnc, windowsToMntPath } from '../src/shared/paths.ts'

async function workspace(config: { distro?: string }) {
  const ctx = new Context()
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(WslFileSystem, config)
  return ctx
}

async function files(fs: Context['fs'], cwd: string, file: string) {
  const target = await fs.resolve(file, { cwd })
  console.log('resolve displayPath:', target.displayPath, '| processPath:', fs.processPath(target))
  if (target.displayPath !== file || fs.processPath(target) !== file) throw new Error('display/process path not in Linux form')
  if (await fs.stat(target) !== undefined) throw new Error('smoke file should not exist yet')
  await fs.writeText(target, 'hello wsl\nline2\n', { kind: 'createIfAbsent' })
  const written = await fs.stat(target)
  if (written === undefined) throw new Error('stat after write missing')
  await checkText(fs, target, 'hello wsl\nline2\n', 'read')
  await fs.editText(target, { oldString: 'hello wsl', newString: 'hello DSH', replaceAll: false }, { version: written.version })
  await checkText(fs, target, 'hello DSH\nline2\n', 'edit')
  const edited = await fs.stat(target)
  if (!edited || edited.version === written.version) throw new Error('version must change across an edit')
  console.log('fs round-trip OK (write/read/edit/stat/version)')

  const listing = await fs.listDir(await fs.resolve('/tmp', { cwd }))
  if (!listing.some(entry => entry.name === 'dsh-wsl-smoke.txt')) throw new Error('listDir missed the smoke file')
  console.log('listDir OK')
  const parent = await fs.resolve('/tmp', { cwd })
  if (!fs.contains(parent, target)) throw new Error('contains should hold for /tmp parent')
  if (fs.contains(target, parent)) throw new Error('contains must be directional')
  console.log('contains OK')
  const url = fs.fileUrl(target)
  if (url !== 'file:///tmp/dsh-wsl-smoke.txt') throw new Error('fileUrl mismatch: ' + url)
  console.log('fileUrl OK')
}

type Target = Awaited<ReturnType<Context['fs']['resolve']>>
async function checkText(fs: Context['fs'], target: Target, expected: string, label: string) {
  const actual = await fs.readText(target)
  if (actual !== expected) throw new Error(label + ' mismatch: ' + JSON.stringify(actual))
}

async function dualAccess(fs: Context['fs']) {
  const winDir = tmpdir()
  const mnt = windowsToMntPath(winDir)
  if (mnt === null) throw new Error('tmpdir is not a drive path: ' + winDir)
  const file = mnt + '/dsh-wsl-dual.txt'
  const target = await fs.resolve(file)
  if (fs.processPath(target) !== file) throw new Error('dual target not in /mnt form: ' + fs.processPath(target))
  await fs.writeText(target, 'dual access\n', { kind: 'createIfAbsent' })
  try { await checkText(fs, target, 'dual access\n', 'dual read') }
  finally { rmSync(join(winDir, 'dsh-wsl-dual.txt'), { force: true }) }
  console.log('dual access OK (Windows files via /mnt/<drive>)')
}

async function shellPaths(shell: WslShellExecutor, unc: string, distro: string) {
  // Plain Linux workdirs rely on the session's DSH_WSL_DISTRO. UNC names its own.
  const cases = [
    {
      command: 'pwd && uname -s && printf "DSH=%s\\n" "$DSH_SESSION_ID" && printf "HOME=%s\\n" "$HOME"',
      workdir: unc, dshEnv: { DSH_SESSION_ID: 'smoke-1' },
      expected: ['/tmp', 'Linux', 'DSH=smoke-1'], success: 'shell execution OK (cwd translation + WSLENV)',
    },
    {
      command: 'pwd && printf "DISTRO=%s\\n" "$DSH_WSL_DISTRO"',
      workdir: '/tmp', dshEnv: { DSH_SESSION_ID: 'smoke-2', DSH_WSL_DISTRO: distro },
      expected: ['/tmp', 'DISTRO=' + distro], success: 'linux workdir OK (session distro fact + WSLENV)',
    },
  ]
  for (const { command, workdir, dshEnv, expected, success } of cases) {
    const result = await shell.run(shell.resolve({ command, workdir, dshEnv: dshEnv as never }))
    const text = result.stdout.text
    if (workdir === unc) console.log('shell exit:', result.exitCode, '| stdout:', JSON.stringify(text))
    const label = workdir === unc ? '' : 'linux-workdir '
    if (result.exitCode !== 0) throw new Error(label + 'shell failed: ' + result.stderr.text)
    if (!expected.every(part => text.includes(part))) {
      const reason = label ? 'linux-workdir output mismatch: ' : 'unexpected shell output: '
      throw new Error(reason + JSON.stringify(text))
    }
    if (!label && !text.includes('HOME=/root') && !text.includes('HOME=/home/')) {
      console.log('note: unexpected HOME value (informational):', text.match(/HOME=[^\n]*/)?.[0])
    }
    console.log(success)
  }
}

async function main() {
  const distros = await listDistros()
  console.log('distros:', distros)
  if (distros.length === 0) throw new Error('no WSL distribution available')
  const def = await defaultDistro()
  console.log('default distro:', def)
  // Docker's 9P share is not a user workspace.
  const distro = distros.find(name => !name.toLowerCase().includes('docker'))
    ?? def ?? distros[0]!
  console.log('smoke distro:', distro)

  const root = await workspace({ distro })
  await root.plugin(WslShellExecutor, { distro, timeoutMs: 30_000, maxOutputBytes: 32_000 })
  const shell = root.shell as unknown as WslShellExecutor
  const unc = joinUnc(distro, '/tmp')
  const file = '/tmp/dsh-wsl-smoke.txt'
  const cleanup = () => rmSync(joinUnc(distro, file), { force: true })
  cleanup() // Leftover from an interrupted run.
  try {
    await files(root.fs, unc, file)
    await shellPaths(shell, unc, distro)
    await dualAccess(root.fs)
    const echo = await shell.run(shell.resolve({ command: 'cat', workdir: unc, stdin: 'from-stdin\n' }))
    if (!echo.stdout.text.includes('from-stdin')) throw new Error('stdin was not relayed into WSL')
    console.log('stdin OK')
    const bg = shell.start(shell.resolve({ command: 'sleep 0.3 && echo background-done', workdir: unc }))
    await bg.done
    const output = bg.readOutput().delta
    if (!output.includes('background-done')) throw new Error('background output mismatch: ' + JSON.stringify(output))
    console.log('background OK')

    // Provider-only calls without a session may still use the Lxss default.
    const bare = await workspace({})
    const bareTarget = await bare.fs.resolve('/etc/hostname')
    if (bareTarget.displayPath !== '/etc/hostname') {
      throw new Error(`bare resolve displayPath mismatch: ${bareTarget.displayPath}`)
    }
    const bareInfo = await bare.fs.stat(bareTarget)
    if (bareInfo === undefined || bareInfo.type !== 'file') {
      throw new Error('bare resolve should stat /etc/hostname as a file')
    }
    console.log('no-config distro fallback OK (default distribution)')
  } finally { cleanup() }
  console.log('SMOKE PASSED')
}

main().catch((error) => {
  console.error('SMOKE FAILED:', error)
  process.exitCode = 1
})
