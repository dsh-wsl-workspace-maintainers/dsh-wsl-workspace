// Compare every extracted member by path and bytes. Report tarball hashes
// too, but gzip/tar headers may differ without changing published content.
// Pack the committed lib first. A prepack rebuild can hide a stale bundle.
import { runNpm } from './run-npm.mjs'
import { root } from './gate-files.mjs'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')

// npm emits gzipped ustar with small member names. MSYS tar interprets
// a Windows drive letter as a remote host. Parse the same bytes we hash.
function tarMembers(bytes) {
  const buf = gunzipSync(bytes)
  const members = []
  let offset = 0
  const field = (at, length) => buf.toString('utf8', offset + at, offset + at + length).split('\0')[0]
  while (offset + 512 <= buf.length) {
    const name = field(0, 100)
    if (!name) {
      if (buf.subarray(offset, offset + 512).some(byte => byte !== 0)) throw Error('invalid tar end marker')
      return members.sort()
    }
    const size = Number.parseInt(field(124, 12).trim() || '0', 8)
    const prefix = field(345, 155)
    const full = prefix ? `${prefix}/${name}` : name
    const type = buf[offset + 156]
    offset += 512
    if (!Number.isSafeInteger(size) || size < 0 || offset + size > buf.length) {
      throw Error(`invalid tar member: ${full}`)
    }
    if (type === 0 || type === 48) { // regular file (NUL or ASCII '0')
      members.push(`${full.replace(/^package\//, '')}\0${digest(buf.subarray(offset, offset + size))}`)
    }
    offset += Math.ceil(size / 512) * 512
  }
  throw Error('truncated tar header or missing end marker')
}

const modes = [
  ['ignore-scripts (committed lib)', ['--ignore-scripts']],
  ['release-path (prepack rebuild)', []],
  ['repeat release-path', []],
]
const scratch = mkdtempSync(join(tmpdir(), 'dsh-artifact-identity-'))
try {
  const packs = []
  for (const [label, args] of modes) {
    const dir = join(scratch, label.replace(/[^a-z-]/g, '_'))
    mkdirSync(dir)
    const run = runNpm(['pack', '--pack-destination', dir, ...args], root)
    const tarball = readdirSync(dir).find(name => name.endsWith('.tgz'))
    if (!tarball || run.status !== 0) {
      const why = tarball ? `pack failed (exit ${run.status})` : 'produced no tarball'
      console.error(`artifact-identity: ${label} ${why} — ${run.error ?? ((run.stdout ?? '') + (run.stderr ?? ''))}`)
      process.exitCode = 1
      continue
    }
    const bytes = readFileSync(join(dir, tarball))
    const members = tarMembers(bytes)
    if (!members.length) {
      console.error(`artifact-identity: ${label}: ${tarball} contained no members`)
      process.exitCode = 1
      continue
    }
    const tgz = digest(bytes), content = digest(members.join('\n'))
    packs.push({ tgz, content })
    console.log(`artifact-identity: ${label} -> ${tarball} tgz=${tgz.slice(0, 16)}… members=${content.slice(0, 16)}…`)
  }
  if (packs.length !== 3) process.exitCode = 1
  if (new Set(packs.map(pack => pack.content)).size !== 1) {
    console.error('artifact-identity: RED — extracted member contents differ between pack modes (committed lib is not what the release path ships)')
    process.exitCode = 1
  }
  if (!process.exitCode) {
    console.log(packs.every(pack => pack.tgz === packs[0].tgz)
      ? 'artifact-identity: tarballs are byte-identical (full TESTING.md contract satisfied)'
      : 'artifact-identity: member contents identical; tarball bytes differ (header-level drift only)')
    console.log('artifact-identity: OK')
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
