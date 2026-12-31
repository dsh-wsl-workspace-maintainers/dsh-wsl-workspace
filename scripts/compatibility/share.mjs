// 9P can lag a Windows mkdir. Create roots and symlinks in Linux, write
// fixture files through the share, and never walk the links during cleanup.
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

export const distro = process.env.WSL_COMPAT_DISTRO || 'Ubuntu'
export const compatRoot = process.env.WSL_COMPAT_ROOT || '/tmp/dsh-wsl-compat'
export const uncOf = linux => `\\\\wsl.localhost\\${distro}${linux.replaceAll('/', '\\')}`
export const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const run = promisify(execFile)
export const wsl = (...args) => run('wsl.exe', ['-d', distro, '--', ...args], { timeout: 30_000 })

export async function fileAt(base, relative, content) {
  const file = path.join(base, relative)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content)
  return file
}

export async function withRoots(driver, parent, prefixes, check) {
  if (!parent.startsWith('/') || /[\\\r\n]/.test(parent)) throw new Error(`${driver}: invalid Linux parent`)
  parent = parent.replace(/\/+$/, '') || '/'
  const roots = []
  await wsl('mkdir', '-p', parent)
  try {
    for (const prefix of prefixes) {
      const { stdout } = await wsl('mktemp', '-d', '-p', parent, prefix + '-XXXXXX')
      const root = stdout.trim()
      const expected = path.posix.join(parent, prefix + '-')
      if (!root.startsWith(expected) || !/^[a-zA-Z0-9]{6}$/.test(root.slice(expected.length))
          || path.dirname(path.resolve(uncOf(root))) !== path.resolve(uncOf(parent))) {
        throw new Error(`${driver}: Unexpected fixture root: ${root}`)
      }
      roots.push(root)
    }
    await check(...roots)
  } finally {
    // Only verified mktemp results, including when a later allocation failed.
    if (roots.length) await wsl('rm', '-rf', ...roots).catch(error =>
      console.error(`${driver}: fixture cleanup failed (${error.message})`))
  }
}
