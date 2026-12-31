// G4 (#101). Desktop's app.asar can hide peers. In #47 a missing host
// import and a sibling's js-yaml 5.x silently left a profile with no variants.
// Check declarations and actual Node resolution separately after install-pinned.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { files, json, read, root } from '../scripts/gate-files.mjs'
import { moduleImports } from '../scripts/source-tree.mjs'
import { scratch } from './support/scratch.ts'

const manifest = json('package.json')
const imports = []
for (const file of files(join(root, 'src'), { follow: true })) {
  if (!/\.tsx?$/.test(file)) continue
  const path = relative(root, file)
  for (const row of moduleImports(file, read(file), { runtime: true })) imports.push({ path, ...row })
}

const packageOf = specifier => (specifier.startsWith('@')
  ? specifier.split('/').slice(0, 2).join('/')
  : specifier.split('/')[0])

test('publishing checks the committed bundle before packing and again after the build', () => {
  const steps = manifest.scripts.prepublishOnly.split(/\s*&&\s*/)
  const pack = steps.indexOf('node scripts/verify-install.mjs')
  const checks = steps.map(step => /^node scripts\/verify-lib-sync\.mjs(?: --check-only)?$/.test(step))
  assert.ok(pack > 0 && checks[0], 'packing can delete uncommitted lib files')
  assert.ok(checks.slice(pack + 1).includes(true), 'the rebuilt files must still match HEAD')
})

test('every specifier src/ imports is declared in the manifest', () => {
  const declared = new Set(Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies }))
  const undeclared = new Set()
  for (const { path, specifier } of imports) {
    if (specifier.startsWith('.') || specifier.startsWith('node:')) continue
    // The client loader supplies dsh.client.inject and React externals.
    if (path.startsWith(join('src', 'client') + sep) && /^(@deepseek-ai\/|react(-dom)?(\/|$))/.test(specifier)) continue
    const name = packageOf(specifier)
    if (!declared.has(name)) undeclared.add(`${name} (from ${path})`)
  }
  assert.deepEqual([...undeclared].sort(), [],
    'a specifier resolves here but is not in the manifest — the tarball install would not have it')
})

test('runtime dependencies are real, bounded and never peers; no host package is imported at call time', () => {
  // A wildcard or peer lets the enclosing profile choose an incompatible parser.
  for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
    assert.match(String(range), /^\^?\d+\./, `${name} must be pinned to a major, found ${JSON.stringify(String(range))}`)
    assert.equal(manifest.peerDependencies?.[name], undefined,
      `${name} must not be a peer: a peer lets the host choose a major this code cannot read`)
  }
  assert.match(String(manifest.dependencies?.['js-yaml'] ?? ''), /^\^?4\./,
    'js-yaml must stay on the 4.x line the generated dialect is built against — the next major changed the schema API')
  const dynamicHostImports = imports.filter(row => row.dynamic && row.specifier.startsWith('@deepseek-ai/'))
    .map(({ path, specifier }) => `${path}: import(${specifier})`)
  assert.deepEqual(dynamicHostImports, [],
    'a host package imported at call time cannot be guaranteed present in a profile (issue #47)')
})

// Each process resolves from the profile, with a fresh module cache.
function probeImport(cwd, specifier) {
  const script = `import(${JSON.stringify(specifier)}).then(m => { console.log('OK exports=' + Object.keys(m).sort().join(',')) }, e => { console.error('ERR ' + e.code + ' ' + e.message); process.exit(1) })`
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd, encoding: 'utf8' })
  return { ok: run.status === 0, stdout: run.stdout.trim(), stderr: run.stderr.trim() }
}

test('a profile-shaped tree loads the published entry; without the closure the failure names the package', t => {
  const profile = join(scratch(t, 'dsh-install-shape-'), 'profiles', 'desktop')
  const modules = join(profile, 'node_modules')
  const installed = join(modules, 'dsh-wsl-workspace')
  mkdirSync(installed, { recursive: true })
  // A linked plugin resolves against the checkout and invalidates the missing-closure arm.
  copyFileSync(join(root, 'package.json'), join(installed, 'package.json'))
  cpSync(join(root, 'lib'), join(installed, 'lib'), { recursive: true })
  const host = join(modules, '@deepseek-ai')
  symlinkSync(join(root, 'ci', 'deps', 'node_modules', '@deepseek-ai'), host, 'junction')
  try {
    const loaded = probeImport(profile, 'dsh-wsl-workspace')
    assert.equal(loaded.ok, true, `the published entry did not load from a profile shape: ${loaded.stderr}`)
    assert.match(loaded.stdout, new RegExp('OK exports=.*apply'),
      `the published entry loaded but does not export apply: ${loaded.stdout}`)
  } finally {
    rmSync(host, { recursive: true, force: true })
  }
  const orphaned = probeImport(profile, 'dsh-wsl-workspace')
  assert.equal(orphaned.ok, false, 'the entry should not load without its host closure — nothing else proves the fixture is real')
  assert.match(orphaned.stderr, new RegExp('@deepseek-ai/'),
    `the failure must name the missing package, got: ${orphaned.stderr}`)
})
