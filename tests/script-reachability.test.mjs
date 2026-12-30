// Static manifest → file checks, including chained commands. Workflow →
// manifest is checked separately in workflow-shape.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { files, json, read, root } from '../scripts/gate-files.mjs'
import { inspectSource } from '../scripts/source-tree.mjs'

function scriptTargets(command) {
  const targets = []
  for (const part of command.split(/&&|\|\||;/)) {
    const [head, ...args] = part.trim().split(/\s+/)
    if (head !== 'node' && head !== 'npx') continue
    const file = args.find(arg => !arg.startsWith('-'))
    if (file) targets.push(file)
  }
  return targets
}

const scripts = Object.entries(json('package.json').scripts ?? {}).map(([name, command]) =>
  ({ name, command, targets: scriptTargets(command) }))
// Only explicit paths are generated. Neither comments nor directory globs
// in .gitignore can excuse a typo in a script.
const generated = new Set(read('.gitignore').split('\n').map(line => line.trim())
  .filter(line => line && !line.startsWith('#') && !line.includes('*') && !line.endsWith('/')))
const absent = path => !generated.has(path) && !existsSync(join(root, path))

// Only follow scripts reachable from test buckets. A quoted example in a
// comment (e.g. mutation-engine's tech-debt example) must not register a test.
function runnerPaths(seeds) {
  const visited = new Set(seeds.filter(path => path.startsWith('scripts/')))
  const tests = new Set()
  for (const path of visited) {
    if (!existsSync(join(root, path))) continue
    inspectSource(path, read(path), node => {
      if (!ts.isStringLiteralLike(node) || !/^(tests|scripts)\/[A-Za-z0-9._/-]+$/.test(node.text)) return
      if (node.text.startsWith('scripts/')) visited.add(node.text)
      else tests.add(node.text)
    })
  }
  return tests
}

test('the extractor reads the targets out of a script, and skips what is not a path', () => {
  assert.deepEqual(scriptTargets('node --experimental-strip-types --test tests/variants.test.ts tests/paths.test.ts'),
    ['tests/variants.test.ts'])
  assert.deepEqual(scriptTargets('npm run build && node scripts/verify-lib.mjs'), ['scripts/verify-lib.mjs'])
  assert.deepEqual(scriptTargets('node a.mjs && node b.mjs'), ['a.mjs', 'b.mjs'])
})

test('every script that names a file names a file that exists', () => {
  assert.ok(generated.size > 0, 'no generated paths were read from .gitignore')
  assert.ok(generated.has('tests/smoke-built.ts'), 'the generated-file exemption does not cover the file it exists for')
  const dangling = []
  for (const { name, targets } of scripts) {
    for (const target of targets) {
      if ((target.startsWith('.') || target.includes('/')) && absent(target)) dangling.push(`  ${name} → ${target}`)
    }
  }
  assert.deepEqual(dangling, [], `script(s) point at file(s) this repository does not contain:\n${dangling.join('\n')}`
    + '\n  The step fails at the chain, after the tests have already printed green.')
})

test('the unit bucket registers test files, and every test file is registered somewhere', () => {
  const buckets = scripts.filter(script => script.name.startsWith('test:'))
  // --test accepts multiple targets. Include them all, plus runner argv arrays.
  const mentioned = new Set(buckets.flatMap(({ command }) => command.split(/\s+/))
    .filter(token => /^(tests|scripts)\//.test(token)))
  const nested = runnerPaths(buckets.flatMap(script => script.targets))
  for (const path of nested) mentioned.add(path)
  assert.ok(mentioned.size > 0,
    'no test bucket names a file, so the two comparisons below would pass without checking anything')
  assert.ok(nested.has('tests/tech-debt-exposure.test.ts'),
    'the recursive scan found no suite registered inside a runner script, so it is not reading them')
  const missing = [...mentioned].filter(absent)
  assert.deepEqual(missing, [], 'the buckets name file(s) that are not in the tree and are not generated:\n'
    + missing.map(file => `  ${file}`).join('\n'))

  const orphans = [...files(join(root, 'tests'))]
    .filter(file => /\.(test|spec)\.(mjs|js|ts|mts)$/.test(file))
    .map(file => relative(root, file).replaceAll('\\', '/')).filter(file => !mentioned.has(file))
  assert.deepEqual(orphans, [], `test file(s) that no script runs:\n${orphans.map(file => `  ${file}`).join('\n')}`
    + '\n  Register it, or delete it: an unrun test is a coverage claim nobody can check.')
})
