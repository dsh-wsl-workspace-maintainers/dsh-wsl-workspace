// #35 Desktop injects windowsHide through plain functions, stripping
// promisify.custom. Compare all three discovery calls in fresh processes.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { joinUnc } from '../src/shared/paths.ts'
import { checks } from './support/checks.mjs'
import { isolatedProbe } from './support/child-probe.mjs'

const { check: assert, finish } = checks('EXEC SHAPE')
const wsl = (...args) => execFileSync('wsl.exe', args, { encoding: 'buffer', timeout: 20_000 })

function firstDistro() {
  try {
    const names = wsl('-l', '-q').toString('utf16le').split(/\r?\n/)
    return names.map(line => line.trim()).find(name => name && !name.startsWith('docker-desktop'))
  } catch { return undefined }
}

const distro = firstDistro()
assert(distro !== undefined, `a WSL distribution is installed (found ${distro ?? 'none'})`)
if (distro === undefined) {
  console.error('exec-shape: no distribution to test against')
  process.exit(1)
}

// A symlink only the distribution can resolve, for the links.ts call site.
const LINK = '/tmp/dsh-exec-shape-link'
const TARGET = '/tmp/dsh-exec-shape-target'
wsl('-d', distro, '--', 'ln', '-sfn', TARGET, LINK)
try {
  const probe = wrapped => isolatedProbe('./exec-shape.mjs', 'exec-shape', undefined, {
    wrapped, distro, link: LINK,
  })
  const wrapped = probe(true)
  const plain = probe(false)
  assert(wrapped.promisifyShapeBroken === true,
    'the wrapper really strips promisify metadata (otherwise this test proves nothing)')
  assert(plain.promisifyShapeBroken === false,
    'without the wrapper promisify(execFile) still resolves { stdout, stderr }')

  for (const [label, report] of [['wrapped', wrapped], ['plain', plain]]) {
    assert(report.distrosError === undefined, `${label}: listDistros() does not throw (${report.distrosError ?? ''})`)
    assert(Array.isArray(report.distros) && report.distros.includes(distro),
      `${label}: listDistros() reports ${distro}`)
    assert(report.defaultDistro === distro,
      `${label}: defaultDistro() reports ${distro} (got ${String(report.defaultDistro)})`)
    assert(report.link === joinUnc(distro, TARGET),
      `${label}: resolveLinuxSymlink() resolves the link to ${TARGET} (got ${String(report.link)})`)
  }
  assert(JSON.stringify(wrapped.distros) === JSON.stringify(plain.distros),
    'the wrapped and unwrapped runs agree on the distribution list')
} finally {
  try { wsl('-d', distro, '--', 'rm', '-f', LINK) } catch { /* best effort */ }
}

const total = readFileSync(import.meta.filename, 'utf8').split('\n').filter(line => /assert\(/.test(line)).length
finish(' (' + total + ' assertion sites)')
