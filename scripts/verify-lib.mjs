// Check every emitted JS file, including split chunks. In 0.2.3 an unbound
// statSync() failed inside a catch and made every workspace look absent.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { libEntryNames } from '../tests/support/lib-entries.mjs'
import { fail, root } from './gate-files.mjs'

const dir = join(root, 'lib')
const entries = readdirSync(dir).filter(name => name.endsWith('.js'))
const expected = await libEntryNames()
const missing = expected.filter(name => !entries.includes(name))
if (missing.length) {
  fail(`verify-lib FAILED: lib/ is missing declared entry output: ${missing.join(', ')}\n`
    + 'Rebuild (`npm run build`) or remove the entry from tsdown.config.ts.')
}

// Use the runtime's exports, plus the non-enumerable fs access flags.
// Browser/Node globals are valid without imports. Ambient types must not supply
// bindings for a bare call in the actual bundle.
const modules = ['fs', 'path', 'url', 'os', 'util', 'child_process', 'http',
  'async_hooks', 'events', 'stream', 'buffer', 'process']
const builtins = new Set(['F_OK', 'R_OK', 'W_OK', 'X_OK',
  ...modules.flatMap(name => Object.keys(process.getBuiltinModule(name)))])
const globals = new Set(['URL', 'URLSearchParams', 'Buffer', 'process', 'console',
  'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'setImmediate', 'clearImmediate',
  'TextDecoder', 'TextEncoder', 'atob', 'btoa', 'performance', 'queueMicrotask', 'fetch'])

const program = ts.createProgram(entries.map(file => join(dir, file)), {
  allowJs: true, noResolve: true, noLib: true, types: [], moduleDetection: ts.ModuleDetectionKind.Force,
})
const checker = program.getTypeChecker()

function verifyEntry(source) {
  const imports = new Map()
  const used = new Set()
  const unbound = new Set()
  const symbol = node => checker.getSymbolAtLocation(node)
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const specifier = node.moduleSpecifier.text
      const bindings = node.importClause?.namedBindings
      if (specifier.startsWith('node:') && bindings && ts.isNamedImports(bindings)) {
        for (const { name } of bindings.elements) imports.set(symbol(name), [name.text, specifier])
      }
      return
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression
      if (ts.isIdentifier(callee) && builtins.has(callee.text) && !globals.has(callee.text) && !symbol(callee)) {
        unbound.add(callee.text)
      }
    }
    // Object shorthand and re-exports can have their own symbols. Resolve the
    // underlying local binding so aliases count, but a shadowing parameter cannot.
    if (ts.isShorthandPropertyAssignment(node)) used.add(checker.getShorthandAssignmentValueSymbol(node))
    if (ts.isExportSpecifier(node)) used.add(checker.getExportSpecifierLocalTargetSymbol(node))
    if (ts.isIdentifier(node)) used.add(symbol(node))
    ts.forEachChild(node, visit)
  }
  visit(source)
  const problems = Array.from(unbound, name => `  unbound call: ${name}() — missing node:* import`)
  for (const [binding, [name, from]] of imports) {
    if (!binding || !used.has(binding)) problems.push(`  imported ${name} from ${from} but never used (tree-shaken)`)
  }
  return problems
}

let failed = false
for (const entry of entries) {
  const problems = verifyEntry(program.getSourceFile(join(dir, entry)))
  if (!problems.length) continue
  failed = true
  console.error(`verify-lib: ${entry} has unbound calls:`)
  for (const problem of problems) console.error(problem)
}
if (failed) {
  fail('\nverify-lib FAILED: a lib entry calls an identifier that is not imported.\n'
    + 'Add the missing import to the source file (src/*.ts) and rebuild.')
}
console.log(`verify-lib OK: ${entries.length} lib entries `
  + `(${expected.length} declared entries + ${entries.length - expected.length} hashed chunk(s)), all calls bound.`)
