/**
 * Load the SHIPPED product bytes (`<root>/lib/`) into a minimal real-host
 * composition. This file is the driver, not the oracle: it never decides pass.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function fileUrl(path) {
  return pathToFileURL(path).href
}

async function importFrom(root, rel) {
  return import(fileUrl(join(root, rel)))
}

export async function loadDecoder(root) {
  const files = readdirSync(join(root, 'lib')).filter(name => /^wsl-.*\.js$/.test(name))
  for (const name of files) {
    const mod = await importFrom(root, join('lib', name))
    const fn = Object.values(mod).find(value => typeof value === 'function' && value.name === 'decodeWslOutput')
    if (fn !== undefined) return { decodeWslOutput: fn, file: name }
  }
  throw new Error('no decodeWslOutput found in lib/')
}

export async function mountShell(root, config = {}) {
  const { Context } = await importFrom(root, join('node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js'))
  const { default: LocalSubprocessRuntime } = await importFrom(
    root,
    join('node_modules', '@deepseek-ai', 'dsh-subprocess-local', 'lib', 'index.js'),
  )
  const { WslShellExecutor } = await importFrom(root, join('lib', 'shell.js'))
  const ctx = new Context()
  const runtimeFiber = await ctx.plugin(LocalSubprocessRuntime)
  const shellFiber = await ctx.plugin(WslShellExecutor, {
    distro: process.env.DSH_DRILL_DISTRO ?? 'Ubuntu',
    timeoutMs: 20_000,
    maxOutputBytes: 2048,
    ...config,
  })
  // cordis Context has no dispose(); each plugin fiber does. Exposed so race drills
  // can force dispose x deadline x cancel orderings explicitly.
  const dispose = async () => {
    await shellFiber?.dispose()
    await runtimeFiber?.dispose()
  }
  return { ctx, shell: ctx.shell, dispose }
}

export async function loadPlugin(root) {
  return importFrom(root, join('lib', 'index.js'))
}
