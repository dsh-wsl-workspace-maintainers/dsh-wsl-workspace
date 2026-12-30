// npm ci in lint-build installs no optional host peers. Check the transitive
// imports of every unit entry against that smaller installation.
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'
import { fail, flag, read, root } from './gate-files.mjs'
import { inspectSource } from './source-tree.mjs'

const pkg = JSON.parse(read('package.json').replace(/^\uFEFF/, ''))
const installed = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }))

export function externalImports(entry, seen = new Set(), found = []) {
  if (seen.has(entry)) return found
  seen.add(entry)
  const imports = []
  inspectSource(entry, read(entry), node => {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined
    if (specifier && ts.isStringLiteralLike(specifier)) imports.push(specifier.text)
  })
  for (const specifier of imports) {
    if (specifier.startsWith('node:')) continue
    if (specifier.startsWith('.')) {
      const base = resolve(dirname(entry), specifier)
      const next = [base, `${base}.ts`, `${base}.mjs`, `${base}.js`]
        .find(path => statSync(path, { throwIfNoEntry: false })?.isFile())
      if (next) externalImports(next, seen, found)
      continue
    }
    const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier
    if (/^@(deepseek-ai|cordisjs)\//.test(name) || !installed.has(name)) found.push({ package: name, from: entry })
  }
  return found
}

if (flag('--self-test')) {
  const found = externalImports(resolve(root, 'src/host/wsl-bash-tool.ts'))
  assert.ok(found.some(entry => entry.package === '@deepseek-ai/schemastery'),
    `the walker must find schemastery where it is imported; found ${JSON.stringify(found)}`)
  assert.ok(externalImports(resolve(root, 'src/shared/wsl-stdin.ts')).length === 0,
    'the shared stdin module must stay host-free — that is the whole reason it exists')
  console.log('check-unit-closure: self-test OK — the rule bites on the file that has the import')
  process.exit(0)
}

const bucket = pkg.scripts['test:unit'].split(/\s+/).filter(arg => /\.(?:tsx?|m?js)$/.test(arg) && !arg.startsWith('--'))
const seen = new Set()
const offenders = bucket.flatMap(file => externalImports(resolve(root, file), seen))
if (offenders.length) {
  console.error(`check-unit-closure: RED — the pure-node bucket (${bucket.length} files, npm ci installs only this package's own dependencies) reaches a package it cannot install:`)
  for (const entry of offenders) console.error(`  ${entry.package} imported from ${entry.from.replace(root + '/', '')}`)
  fail('instead: keep the symbol the test needs in a module under src/shared with no host import (see src/shared/wsl-stdin.ts), or move the test into `test:node`, which runs after ci/install-pinned.mjs.')
}
console.log(`check-unit-closure: OK — ${bucket.length} bucket files, no host package on any path they import`)
