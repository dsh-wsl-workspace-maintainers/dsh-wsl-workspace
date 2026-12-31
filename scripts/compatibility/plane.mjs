// Source by default. The lib run must exercise the committed entry or fail.
// Fixture helpers may use source, never a minified alias in a hashed chunk.
// Keep both passes until two green frames justify changing defaults (#44).
//   DSH_WSL_TEST_PLANE=lib node --experimental-strip-types scripts/compatibility/fs-real.mjs
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { root } from '../gate-files.mjs'

export function plane() {
  const value = process.env.DSH_WSL_TEST_PLANE ?? 'src'
  if (value !== 'src' && value !== 'lib') {
    throw new Error(`plane: DSH_WSL_TEST_PLANE must be "src" or "lib", got ${JSON.stringify(value)}`)
  }
  return value
}

// Only subjects belong here. null marks a file-local class with no tsdown entry.
const LOCATIONS = {
  fs: { src: 'src/fs.ts', lib: 'lib/fs.js' },
  search: { src: 'src/host/wsl-search.ts', lib: 'lib/wsl-search.js' },
  relay: { src: 'src/host/wsl-relay.ts', lib: 'lib/wsl-relay.js' },
  shell: { src: 'src/shell.ts', lib: 'lib/shell.js' },
  'wsl-bash-tool': { src: 'src/host/wsl-bash-tool.ts', lib: 'lib/wsl-bash-tool.js' },
  'wsl-terminal-tool': { src: 'src/host/wsl-terminal-tool.ts', lib: 'lib/wsl-terminal-tool.js' },
  'wsl-image-tool': { src: 'src/host/wsl-image-tool.ts', lib: 'lib/wsl-image-tool.js' },
  skills: { src: 'src/host/wsl-skills.ts', lib: null },
}

/** The repo-relative specifier for one subject module on the active plane. */
export function specifierFor(key) {
  const table = LOCATIONS[key]
  if (table === undefined) {
    throw new Error(`plane: unknown subject module ${JSON.stringify(key)}; add it to LOCATIONS `
      + 'with its src and lib specifiers (lib: null when tsdown declares no entry)')
  }
  const active = plane()
  const specifier = table[active]
  if (specifier === null) {
    throw new Error(`plane: plane=lib has no lib/ entry for "${key}". tsdown.config.ts does not `
      + 'declare an entry for it; reaching it would mean importing a content-hashed chunk or a '
      + 'file-local class, so this driver stays on the src plane and says so. Add a tsdown entry '
      + '(a shipped-file decision) to make it testable as published.')
  }
  return specifier
}

export async function load(key) {
  return import(pathToFileURL(resolvePath(key)).href)
}

// Both imports and spawns must leave evidence for verify-plane-log.
export function resolvePath(key) {
  const specifier = specifierFor(key)
  console.log(`plane-module: ${key} -> ${specifier}`)
  return join(root, specifier)
}
