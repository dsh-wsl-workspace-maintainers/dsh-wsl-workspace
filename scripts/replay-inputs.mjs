import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Include uncommitted inputs too. Generated reports and pure documentation
// should neither invalidate a measurement nor change it as it is written.
export function replayFingerprint(root) {
  const inputs = ['package.json', 'package-lock.json', 'tsconfig.json', 'tsdown.config.ts', 'cordis.patch.yml',
    'ci/install-pinned.mjs', 'ci/pinned-deps.json', 'ci/host-contract.json',
    'ci/deps/package-lock.json', 'ci/deps-conflict/package-lock.json']
  function collect(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir + '/' + entry.name
      if (entry.name === 'node_modules' || path === 'tests/replay/last-run.json' || path === 'tests/smoke-built.ts') continue
      if (entry.isDirectory()) collect(path)
      else if (!/\.md$/i.test(entry.name)) inputs.push(path)
    }
  }
  for (const dir of ['src', 'lib', 'tests', 'scripts']) collect(dir)
  const hash = createHash('sha256')
  for (const name of inputs.sort()) {
    hash.update(name + '\0').update(createHash('sha256').update(readFileSync(join(root, name))).digest())
  }
  return hash.digest('hex')
}
