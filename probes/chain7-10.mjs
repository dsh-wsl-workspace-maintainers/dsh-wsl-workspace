/**
 * Chain probe: the host filesystem provider (chain 7) and the plugin's materialization (chain 10).
 *
 * Chain 7's bottom is `WslFileSystem` over a `\\wsl.localhost\…` root: what does it need to construct,
 * what does `resolve`/`stat`/`readBytes` return, and what does it do with a path outside the root.
 * Chain 10's bottom is the `DSH_HOME` tree that `apply` writes.
 *
 * Usage: node probes/chain7-10.mjs [distro]
 */
import { Context } from '@deepseek-ai/cordis'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

// ------------------------------------------------------------------ chain 7
const root = `\\\\wsl.localhost\\${DISTRO}\\tmp\\dsh-boundary-fs`
await wsl(['-e', 'bash', '-c', 'rm -rf /tmp/dsh-boundary-fs; mkdir -p /tmp/dsh-boundary-fs/sub; printf "hello fs\\n" > /tmp/dsh-boundary-fs/a.txt'])

{
  let fs
  try {
    const mod = await import('../src/fs.ts')
    const ctx = new Context()
    fs = new mod.WslFileSystem(ctx, mod.WslFileSystem.Config({ cwd: root, distro: DISTRO, diffBasisMaxBytes: 10 * 1024 * 1024 }))
    say('fs-construct', { ok: true })
  } catch (error) {
    say('fs-construct', { ok: false, message: String(error.message).slice(0, 120) })
  }

  if (fs !== undefined) {
    try {
      const target = await fs.resolve('a.txt')
      const info = await fs.stat(target)
      const bytes = await fs.readBytes(target, undefined, 64)
      say('fs-read', {
        displayPath: target.displayPath ?? null,
        type: info?.type ?? null,
        size: info?.size ?? null,
        bytes: Buffer.from(bytes).toString('utf8').trim(),
      })
    } catch (error) {
      say('fs-read', { ok: false, message: String(error.message).slice(0, 120) })
    }

    // A path that climbs out of the root: the sandbox policy decides, not the string.
    try {
      const escaped = await fs.resolve('../../etc/hostname')
      say('fs-escape', { resolved: escaped.displayPath ?? null })
    } catch (error) {
      say('fs-escape', { refused: true, message: String(error.message).slice(0, 90) })
    }

    try {
      const missing = await fs.resolve('nope.txt')
      const info = await fs.stat(missing)
      say('fs-absent', { stat: info === undefined ? 'undefined' : 'object' })
    } catch (error) {
      say('fs-absent', { threw: true, message: String(error.message).slice(0, 90) })
    }
  }
}

// ------------------------------------------------------------------ chain 10
const home = mkdtempSync(join(tmpdir(), 'dsh-boundary-home2-'))
process.env.DSH_HOME = home
{
  const plugin = await import('../src/index.ts')
  const ctx = new Context()
  let ran = false
  try {
    ctx.plugin({ name: 'dsh-wsl-workspace-probe', inject: [], apply: (c, config) => { ran = true; plugin.apply(c, config) } }, {})
    await new Promise(r => setTimeout(r, 700))
    const walk = (dir, depth = 0) => {
      if (depth > 3 || !existsSync(dir)) return []
      return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = join(dir, entry.name)
        return entry.isDirectory() ? [`${entry.name}/`, ...walk(full, depth + 1)] : [entry.name]
      })
    }
    say('materialize', { applyRan: ran, home, entries: walk(home).slice(0, 20) })
  } catch (error) {
    say('materialize', { applyRan: ran, ok: false, message: String(error.message).slice(0, 140) })
  }
}