// Derive the ledger from both generated worlds and the pinned host (never
// the root-first dev tree). Run this file directly for the pair inventory.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { files, json, read, root } from '../../scripts/gate-files.mjs'
import { inspectSource } from '../../scripts/source-tree.mjs'
import { transformPresetForWsl } from '../../src/host/variants.ts'

const host = join(root, 'ci/deps/node_modules/@deepseek-ai')
export function closureRelease() {
  try { return json(join(host, 'dsh/package.json')).version } catch { return undefined }
}

// Persistent mode isolates sandbox and introduces a nested terminals block.
// Read every isolate map until the first non-entry or dedent.
export function isolatedServices() {
  const preset = "# identity\n- id: persona\n  name: '@deepseek-ai/dsh-persona'\n"
  const lib = name => `D:/plugin/lib/${name}.js`
  const persistent = {
    mode: 'pty', relayPath: lib('wsl-relay'), nodePath: 'C:/Program Files/nodejs/node.exe',
    sandboxPath: lib('wsl-sandbox'), bashPath: lib('wsl-bash-tool'), terminalTool: lib('wsl-terminal-tool'),
  }
  const names = new Set()
  for (const mode of [undefined, persistent]) {
    const text = transformPresetForWsl(preset, lib('shell'), lib('fs'), mode)
    let indent
    for (const line of text.split('\n')) {
      const head = /^(\s*)isolate:\s*$/.exec(line)
      if (head) indent = head[1].length
      else if (indent !== undefined) {
        const row = /^(\s+)([a-z][a-z0-9_-]*):\s*true\s*$/.exec(line)
        if (row && row[1].length > indent) names.add(row[2])
        else indent = undefined
      }
    }
  }
  return [...names].sort()
}

const counts = ids => new Map(ids.map(id => [id, { lookup: 0, inject: 0, provider: 0, property: 0 }]))
const named = (node, name) => ts.isIdentifier(node) ? node.text === name
  : ts.isPropertyAccessExpression(node) && node.name.text === name

// #155/#156: JSDoc and catalog strings can contain whole examples. Parse
// candidates once for all services. In inject calls only the first argument
// declares dependencies, not strings in the callback.
function collect(source, totals) {
  if (![...totals.keys()].some(id => source.includes(id))) return
  function literal(node, shape) {
    if (node && ts.isStringLiteralLike(node)) {
      const entry = totals.get(node.text)
      if (entry) entry[shape]++
    }
  }
  function injection(node) {
    literal(node, 'inject')
    ts.forEachChild(node, injection)
  }
  inspectSource('host.js', source, node => {
    if (ts.isPropertyAccessExpression(node) && named(node.expression, 'ctx')) {
      const entry = totals.get(node.name.text)
      if (entry) entry.property++
    }
    if (ts.isCallExpression(node)) {
      if (named(node.expression, 'get')) literal(node.arguments[0], 'lookup')
      if (node.expression.kind === ts.SyntaxKind.SuperKeyword) literal(node.arguments[1], 'provider')
      if (named(node.expression, 'inject') && node.arguments[0]) injection(node.arguments[0])
    }
    if (node.initializer && node.name && named(node.name, 'inject')) injection(node.initializer)
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        named(node.left, 'inject')) injection(node.right)
  })
}

export function sourceMentions(source, id) {
  const totals = counts([id])
  collect(source, totals)
  return totals.get(id)
}

function packageCounts(pkg, ids) {
  const dir = join(host, pkg, 'lib')
  const totals = counts(ids)
  if (existsSync(dir)) {
    for (const file of files(dir)) {
      // Larger bundles are embedded toolchains, not host consumers.
      if (file.endsWith('.js') && statSync(file).size <= 3_000_000) collect(read(file), totals)
    }
  }
  return totals
}

export const mentionShapes = (pkg, id) => packageCounts(pkg, [id]).get(id)

export function derivedConsumers(services = isolatedServices()) {
  const rows = []
  // An interrupted npm install can leave dot-prefixed staging directories.
  for (const pkg of existsSync(host) ? readdirSync(host) : []) {
    if (pkg.startsWith('.')) continue
    for (const [service, shapes] of packageCounts(pkg, services)) {
      const mentions = Object.values(shapes).reduce((sum, count) => sum + count, 0)
      if (mentions) rows.push({ service, pkg, mentions })
    }
  }
  return rows.sort((a, b) => a.service.localeCompare(b.service) || a.pkg.localeCompare(b.pkg))
}

// A mention supports a mounting claim only. Real calls need separate evidence.
// Build one index for this check, and re-read on the next invocation.
export function harnessIndex(packages) {
  const index = new Map(packages.map(pkg => [pkg, []]))
  for (const dir of ['tests', 'scripts']) {
    for (const file of files(join(root, dir), { skip: /node_modules|\.git/ })) {
      if (!/\.(mjs|js|ts)$/.test(file)) continue
      const source = read(file)
      for (const [pkg, paths] of index) {
        if (source.includes(`@deepseek-ai/${pkg}`)) paths.push(relative(root, file).replaceAll('\\', '/'))
      }
    }
  }
  for (const paths of index.values()) paths.sort()
  return index
}

export const harnessMentions = pkg => harnessIndex([pkg]).get(pkg)

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const services = isolatedServices()
  const rows = derivedConsumers(services)
  console.log(JSON.stringify({ services, pairs: rows.length, packages: new Set(rows.map(r => r.pkg)).size, rows }, null, 2))
}
