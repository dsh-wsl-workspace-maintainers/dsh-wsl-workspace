import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Pass the argument vector directly, including paths containing spaces. Node on Windows
// cannot spawn npm.cmd directly, so invoke npm's adjacent JS entry point there.
export function runNpm(args, cwd, stdio) {
  const cli = process.env.npm_execpath
  if (cli?.endsWith('.js')) return spawnSync(process.execPath, [cli, ...args], { cwd, stdio })
  if (process.platform !== 'win32') return spawnSync('npm', args, { cwd, stdio })
  const beside = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (!existsSync(beside)) throw new Error('Cannot locate npm-cli.js beside Node. Run this check via npm.')
  return spawnSync(process.execPath, [beside, ...args], { cwd, stdio })
}
