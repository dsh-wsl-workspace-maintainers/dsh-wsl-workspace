/**
 * Disposable product copy + exact, reversible mutation.
 * Never touches the working tree under test.
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function disposableCopy(sourceRoot, extraDirs = []) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-drill-'))
  const copyDir = (from, to) => {
    mkdirSync(to, { recursive: true })
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const src = join(from, entry.name)
      const dst = join(to, entry.name)
      if (entry.isDirectory()) copyDir(src, dst)
      else copyFileSync(src, dst)
    }
  }
  copyDir(join(sourceRoot, 'lib'), join(dir, 'lib'))
  for (const extra of extraDirs) {
    if (existsSync(join(sourceRoot, extra))) copyDir(join(sourceRoot, extra), join(dir, extra))
  }
  for (const name of ['package.json', 'cordis.patch.yml', 'LICENSE', 'NOTICE', 'TESTING.md',
    'CHANGELOG.md', 'CHANGELOG.zh.md', 'README.md', 'README.zh.md']) {
    if (existsSync(join(sourceRoot, name))) copyFileSync(join(sourceRoot, name), join(dir, name))
  }
  for (const name of ['driving.md', 'driving.zh.md']) {
    const from = join(sourceRoot, 'docs', name)
    if (existsSync(from)) {
      mkdirSync(join(dir, 'docs'), { recursive: true })
      copyFileSync(from, join(dir, 'docs', name))
    }
  }
  const nodeModules = join(sourceRoot, 'node_modules')
  if (existsSync(nodeModules)) symlinkSync(nodeModules, join(dir, 'node_modules'), 'junction')
  return {
    root: dir,
    remove() { rmSync(dir, { recursive: true, force: true }) },
  }
}

export function patch(copyRoot, relPath, find, replace) {
  const full = join(copyRoot, relPath)
  const original = readFileSync(full, 'utf8')
  const first = original.indexOf(find)
  if (first < 0) throw new Error(`patch anchor not found in ${relPath}`)
  if (original.indexOf(find, first + 1) >= 0) throw new Error(`patch anchor not unique in ${relPath}`)
  writeFileSync(full, original.slice(0, first) + replace + original.slice(first + find.length), 'utf8')
  return {
    restore() {
      const now = readFileSync(full, 'utf8')
      const expected = original.slice(0, first) + replace + original.slice(first + find.length)
      if (now !== expected) throw new Error(`copy drifted before restore: ${relPath}`)
      writeFileSync(full, original, 'utf8')
      if (readFileSync(full, 'utf8') !== original) throw new Error(`restore failed: ${relPath}`)
    },
  }
}

export function libHashes(root) {
  const dir = join(root, 'lib')
  const out = {}
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    if (!name.isFile() || !name.name.endsWith('.js')) continue
    out[name.name] = createHash('sha256').update(readFileSync(join(dir, name.name))).digest('hex')
  }
  return out
}
