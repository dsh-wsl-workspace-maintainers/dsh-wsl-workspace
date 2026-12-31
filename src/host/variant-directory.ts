/** Legacy on-disk presets. A matching name alone never authorizes replacement or removal. */
import { createHash } from 'node:crypto'
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isWslVariantId } from './variants.ts'

const MANIFEST = '.dsh-wsl-variant.json'

function entry(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })
}

/** Include nested assets, empty directories and their names. Never follow links. */
function fingerprint(root: string): string {
  const hash = createHash('sha256')
  function visit(dir: string, prefix: string): void {
    for (const name of readdirSync(dir).sort()) {
      if (!prefix && name === MANIFEST) continue
      const path = join(dir, name)
      const item = lstatSync(path)
      const key = prefix + name
      if (item.isDirectory()) {
        hash.update(JSON.stringify([key, 'dir']))
        visit(path, key + '/')
      } else if (item.isFile()) {
        const bytes = readFileSync(path)
        hash.update(JSON.stringify([key, bytes.length])).update(bytes)
      } else {
        throw new Error('Cannot verify a linked or special preset file')
      }
    }
  }
  visit(root, '')
  return hash.digest('hex')
}

function owned(dir: string, id: string): boolean {
  try {
    const file = join(dir, MANIFEST)
    if (!entry(dir)?.isDirectory() || !entry(file)?.isFile()) return false
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    return manifest?.version === 1 && manifest.id === id && manifest.sha256 === fingerprint(dir)
  } catch {
    return false
  }
}

/** Only remove unchanged outputs. A broken source may still need its previous good version. */
export function sweepVariants(root: string, keep: ReadonlySet<string>): void {
  if (!entry(root)?.isDirectory()) return
  for (const item of readdirSync(root, { withFileTypes: true })) {
    const id = item.name
    if (!item.isDirectory() || !isWslVariantId(id) || keep.has(id)) continue
    const dir = join(root, id)
    if (!owned(dir, id)) {
      console.warn(`dsh-wsl-workspace: kept unverified or modified preset ${id}`)
      continue
    }
    rmSync(dir, { recursive: true })
  }
}

/** Stage in a fresh directory and roll back a failed publish. Never reuse an unverified backup. */
export function publishVariant(root: string, id: string, source: string, composition: string, metadata: string): void {
  if (!isWslVariantId(id)) throw new Error('Invalid WSL preset directory name')
  mkdirSync(root, { recursive: true })
  if (!entry(root)?.isDirectory()) throw new Error('Cannot publish to a linked preset root')
  const dest = join(root, id)
  const previous = dest + '.previous'
  if (entry(previous)) {
    if (!owned(previous, id)) throw new Error(`Preserved unverified backup of ${id}`)
    if (!entry(dest)) renameSync(previous, dest)
    else if (owned(dest, id)) rmSync(previous, { recursive: true })
  }
  if (entry(dest) && !owned(dest, id)) throw new Error(`Preserved unverified or modified preset ${id}`)
  const staging = mkdtempSync(dest + '.staging-')
  try {
    cpSync(source, staging, {
      recursive: true,
      filter(path) {
        const item = lstatSync(path)
        if (!item.isFile() && !item.isDirectory()) throw new Error('Cannot mirror a linked or special preset file')
        return true
      },
    })
    writeFileSync(join(staging, 'agent.cordis.yml'), composition)
    writeFileSync(join(staging, 'preset.yml'), metadata)
    const manifest = { version: 1, id, sha256: fingerprint(staging) }
    writeFileSync(join(staging, MANIFEST), JSON.stringify(manifest), { flag: 'wx' })
    if (entry(dest)) {
      if (!owned(dest, id)) throw new Error(`Preserved changed preset ${id}`)
      renameSync(dest, previous)
    }
    try {
      renameSync(staging, dest)
    } catch (error) {
      if (!entry(dest) && owned(previous, id)) renameSync(previous, dest)
      throw error
    }
    if (owned(previous, id)) rmSync(previous, { recursive: true })
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
