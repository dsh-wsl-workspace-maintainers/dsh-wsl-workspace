// prepublishOnly exercises an ordinary npm install with no host or pnpm.
// In 0.7.0 npm auto-installed peers and hit an unpublished dependency (E404).
// Optional peers can also install cleanly yet leave no usable engine (#47).
// Verify each runtime major by walking from the installed package itself.
import { runNpm } from './run-npm.mjs'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json, root } from './gate-files.mjs'

const manifest = json('package.json')
function fail(message) {
  throw new Error(`verify-install: ${message}`)
}

function checkRuntimeDependencies(scratch) {
  const declared = Object.entries(manifest.dependencies ?? {})
  if (declared.length === 0) {
    fail('the manifest declares no dependency at all — the engine that parses a variant composition has to '
      + 'ship with this package rather than be inherited from whatever a profile happens to hoist (issue #47)')
  }
  for (const [name, range] of declared) {
    const wantedLine = /^\^?(\d+)/.exec(range)?.[1]
    const candidates = [
      join(scratch, 'node_modules', manifest.name, 'node_modules', name),
      join(scratch, 'node_modules', name),
    ]
    const found = candidates.find(dir => existsSync(dir))
    if (found === undefined) {
      fail(`plain npm installed ${manifest.name} but left ${name} unreachable from it (looked in: ${candidates.join(', ')})`)
    }
    const version = json(join(found, 'package.json')).version
    const line = /^\d+/.exec(String(version))?.[0]
    if (wantedLine !== undefined && line !== wantedLine) {
      fail(`${name}@${version} at ${found} is not on the ${range} line this package was built against`)
    }
    console.log(`verify-install:   ${name} ${version} reachable at ${found}`)
  }
}

// Keep both the tarball and install under the same disposable root. Inherit
// stdio for sandboxed npm and derive the filename independently of its output.
const scratch = mkdtempSync(join(tmpdir(), 'dsh-verify-install-'))
try {
  console.log(`verify-install: packing ${manifest.name}@${manifest.version} ...`)
  const pack = runNpm(['pack', '--silent', '--pack-destination', scratch], root, 'inherit')
  if (pack.status !== 0) {
    fail(`npm pack failed with exit ${pack.status}${pack.error === undefined ? '' : ` (${pack.error.message})`}`)
  }
  const tarball = join(scratch, `${manifest.name}-${manifest.version}.tgz`)
  writeFileSync(join(scratch, 'package.json'), JSON.stringify({ name: 'verify-install', private: true, version: '1.0.0' }, null, 2))
  console.log('verify-install: installing the tarball with plain npm (no pnpm, no peers present) ...')
  const install = runNpm(['install', tarball, '--no-audit', '--no-fund', '--prefer-online'], scratch, 'inherit')
  if (install.status !== 0) {
    fail(`plain \`npm install ${manifest.name}@${manifest.version}\` failed with exit ${install.status} - a user installing this package with npm cannot complete the install`)
  }
  const installed = json(join(scratch, 'node_modules', manifest.name, 'package.json'))
  if (installed.version !== manifest.version) fail(`installed version ${installed.version} is not ${manifest.version}`)
  checkRuntimeDependencies(scratch)
  console.log(`verify-install: OK - plain npm installs ${manifest.name}@${installed.version} with its runtime surface present`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  // process.exit() would skip cleanup when pack, install or verification fails.
  rmSync(scratch, { recursive: true, force: true })
}
