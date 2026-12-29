import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'

// Pass the argument vector directly, including paths containing spaces. Node on Windows
// cannot spawn npm.cmd directly, so invoke npm's adjacent JS entry point there.
export function runNpm(args, cwd, stdio) {
  const cli = process.env.npm_execpath
  if (cli?.endsWith('.js')) return spawnSync(process.execPath, [cli, ...args], { cwd, stdio })
  if (process.platform !== 'win32') return spawnSync('npm', args, { cwd, stdio })
  // Portable Node installations may keep npm beside a launcher on PATH instead.
  for (const dir of [dirname(process.execPath), ...(process.env.PATH ?? '').split(delimiter)]) {
    if (!dir) continue
    const entry = join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (existsSync(entry)) return spawnSync(process.execPath, [entry, ...args], { cwd, stdio })
  }
  throw new Error('Cannot locate npm-cli.js beside Node or on PATH. Run this check via npm.')
}
