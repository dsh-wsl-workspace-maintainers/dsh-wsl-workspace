import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { flag, option, read, root } from './gate-files.mjs'

// --host always reads that exact file. An explicit, broken path must fail
// even in lenient mode. Only skill ranks have a profile-mirror fallback.
export function hostLib(pkg, profile = false) {
  if (flag('--host')) {
    const path = resolve(option('--host'))
    return { path, source: read(path) }
  }
  const roots = [root, join(root, 'ci/deps')]
  if (profile) roots.push(join(process.env.USERPROFILE ?? '', '.dsh/profiles'))
  for (const dir of roots) {
    const path = join(dir, 'node_modules', '@deepseek-ai', pkg, 'lib/index.js')
    if (!existsSync(path)) continue
    try { return { path, source: read(path) } } catch (error) {
      if (!profile) throw error
    }
  }
}
