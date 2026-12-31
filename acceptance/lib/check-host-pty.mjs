// Probe the same add-on that the isolated host will use, including its ABI.
// A recursive search for pty.node can both miss ConPTY and find a Unix prebuild.
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative, sep, isAbsolute } from 'node:path'

const modules = realpathSync(join(process.argv[2], 'node_modules'))
function fromHost(entry) {
  const path = realpathSync(entry)
  const rel = relative(modules, path)
  if (isAbsolute(rel) || rel.startsWith('..' + sep)) throw Error('Host dependency escaped isolation: ' + rel)
  return createRequire(path)
}
let load = fromHost(join(modules, '@deepseek-ai/dsh/lib/bin.js'))
for (const dependency of ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-subprocess-local', 'node-pty']) {
  load = fromHost(load.resolve(dependency))
}
const windows = process.platform === 'win32'
const addon = load('./utils').loadNativeModule(windows ? 'conpty' : 'pty').module
if (typeof addon[windows ? 'startProcess' : 'fork'] !== 'function') throw Error('Missing native PTY entry point')
