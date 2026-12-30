// Resolve from the checkout even when the driver runs from a different working directory.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const root = resolve(import.meta.dirname, '..')
export const read = file => readFileSync(resolve(root, file), 'utf8')
export const json = file => JSON.parse(read(file))
export const flag = name => process.argv.includes(name)
export function option(name, fallback) {
  const at = process.argv.indexOf(name)
  return at < 0 ? fallback : process.argv[at + 1]
}

export function fail(message, status = 1) {
  console.error(message)
  process.exit(status)
}

// Scanning installed packages can require following directory links. Source scans
// use directory entries directly so they don't traverse a linked dependency tree.
export function* files(dir, { skip, follow = false } = {}) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    const info = follow && entry.isSymbolicLink() ? statSync(path) : entry
    if (!info.isDirectory()) yield path
    else if (!skip?.test(entry.name)) yield* files(path, { skip, follow })
  }
}

// Preserve one-based evidence locations and the caller's choice of line ending.
export function* numbered(lines) {
  for (const [index, text] of lines.entries()) yield { text, line: index + 1 }
}

export function around(lines, line, before, after, separator = ' ') {
  return lines.slice(Math.max(0, line - 1 - before), line + after).join(separator)
}

// Use a lexical scope for ordinary returns and throws. Drivers that call
// process.exit must remove the directory before exiting or register a listener.
export function temporaryDirectory(prefix, base = tmpdir()) {
  const path = mkdtempSync(join(base, prefix))
  const remove = () => rmSync(path, { recursive: true, force: true })
  return { path, remove, [Symbol.dispose]: remove }
}
