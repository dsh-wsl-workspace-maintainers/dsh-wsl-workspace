// Read product facts from source, including private constants. Only an
// explicitly absent subject is incomparable. Missing facts must throw.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

export const repoRoot = join(import.meta.dirname, '..', '..')
export function subjectExists(relative) {
  return existsSync(join(repoRoot, relative))
}

export function read(relative) {
  try {
    return readFileSync(join(repoRoot, relative), 'utf8')
  } catch (error) {
    throw new Error(`parity/derive: cannot read ${relative} (${error?.code ?? error?.message}). `
      + 'A gate that cannot read its subject must fail, not pass.')
  }
}

// A stale example inside a block comment can agree with the panel after the
// actual declaration changes. Match only a live, single-line declaration.
export function hostConst(file, name) {
  const raw = read(file)
  const source = stripStringsAndComments(raw)
  const pattern = new RegExp(`(?:^|\\n)(?:export )?const ${name}\\s*=\\s*([^\\n]+?)\\s*;?\\s*(?://[^\\n]*)?$`, 'm')
  const match = pattern.exec(source)
  if (match === null) {
    throw new Error(`parity/derive: no \`const ${name}\` in ${file}. The constant moved or was `
      + 'renamed; re-point this gate rather than letting it report a green it did not earn.')
  }
  const literal = match[1].trim()
  const string = /^'([^']*)'$/.exec(literal)
  if (string) {
    // Only the mask is safe to search. Recover the value at the same offsets.
    const start = match.index + match[0].indexOf("'") + 1
    return raw.slice(start, start + string[1].length)
  }
  const value = evalIntegerLiteral(literal)
  if (value !== undefined) return value
  throw new Error(`parity/derive: \`const ${name}\` in ${file} is not a literal this gate can read `
    + `(${JSON.stringify(literal)}). Rewrite the derivation for this shape — a silently skipped `
    + 'constant would make the gate below vacuously true.')
}

// Parse the small budget grammar without executing source. Division floors
// at each operation. Invalid tokens and incomplete expressions fail closed.
function evalIntegerLiteral(text) {
  const tokens = text.replaceAll('_', '').match(/\d+|\S/g) ?? []
  let pos = 0
  function operand() {
    const token = tokens[pos++]
    if (token !== '(') return /^\d+$/.test(token) ? Number(token) : NaN
    const nested = expression()
    return tokens[pos++] === ')' ? nested : NaN
  }

  function chain(next, operations) {
    let value = next()
    while (Object.hasOwn(operations, tokens[pos])) {
      const apply = operations[tokens[pos++]]
      value = apply(value, next())
    }
    return value
  }
  const term = () => chain(operand, { '*': (a, b) => a * b, '/': (a, b) => Math.floor(a / b) })
  const expression = () => chain(term, { '+': (a, b) => a + b, '-': (a, b) => a - b })
  const value = expression()
  return pos === tokens.length && Number.isInteger(value) && value >= 0 ? value : undefined
}

// This registry scan is independent of the AST-based contract extractor.
// grep and glob register literal names instead of exporting TOOL_NAME.
export function registeredToolNames() {
  const names = new Set()
  for (const file of readdirSync(join(repoRoot, 'src', 'host'))) {
    if (!file.endsWith('.ts')) continue
    const source = read(join('src', 'host', file))
    for (const match of source.matchAll(/export const TOOL_NAME = '([^']+)'/g)) names.add(match[1])
    for (const match of source.matchAll(/^\s+name: '(grep|glob)',$/gm)) names.add(match[1])
  }
  return [...names].sort()
}

// The caller must reject an unrecognizable default.
export function sessionShellDefault() {
  const source = read(join('src', 'index.ts'))
  if (/DSH_WSL_PTY_SHELL === '1' \? 'pty' : 'session'/.test(source)) return 'session'
  if (/DSH_WSL_PTY_SHELL === '1' \? 'session' : 'pty'/.test(source)) return 'pty'
  return undefined
}

export function panelLines(dict) {
  return Object.entries(dict).filter(([key]) => key.startsWith('help.'))
    .flatMap(([key, value]) => value.split('\n').map(line => ({ key, line })))
}

export function panelText(dict) {
  return panelContent(dict).text
}

export function panelContent(dict) {
  const lines = panelLines(dict)
  const text = lines.map(({ line }) => line).join('\n')
  return { lines, text }
}

// Match the entire object from the opening brace at the end of key.
// Matching indentation once stopped at a nested bash parameter and
// missed run_in_background many thousands of characters later.
export function objectBody(file, key) {
  const source = stripStringsAndComments(read(file))
  const match = key.exec(source)
  if (match === null) {
    throw new Error(`parity/derive: ${key} not found in ${file}. The shape moved; re-point this `
      + 'derivation rather than letting it report a fact nobody checked.')
  }
  const start = match.index + match[0].length - 1
  let depth = 0
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`parity/derive: unbalanced braces after ${key} in ${file}`)
}

// Mask comments and quoted text while preserving UTF-16 indices and newlines.
// This lightweight scan is for constants and braces only. A regex embedded in
// a nested template (as in shell.ts) needs the TypeScript parser below.
export function stripStringsAndComments(source) {
  const quotedOrComment = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|(['"`])(?:\\[\s\S]|(?!\1)[^\\])*(\1|$)/g
  return source.replace(quotedOrComment, (match, quote, end) => {
    if (!quote) return match.replace(/[^\n]/g, ' ')
    const body = match.slice(1, match.length - end.length)
    return quote + body.replace(/[^\n]/g, ' ') + end
  })
}

export function packageVersion() {
  const parsed = JSON.parse(read('package.json'))
  if (typeof parsed.version !== 'string' || parsed.version === '') {
    throw new Error('parity/derive: package.json has no version string')
  }
  return parsed.version
}

// Remove cross-references before scanning bare identifiers or name/value
// pairs. A description can mention another tool's parameter by name.
export function describedParameterNames(description) {
  const withoutCrossReferences = description
    .replace(/`([a-z][a-z0-9_]{2,})`?\s*(?:tool|command)?\s*[\u2019']s\s*`([a-z][a-z0-9_]{2,})(?::[^`]*)?`/gi, ' ')
    .replace(/`([a-z][a-z0-9_]{2,})`?\s+(?:tool|command)[\u2019']s?\s+`([a-z][a-z0-9_]{2,})(?::[^`]*)?`/gi, ' ')

  const names = new Set()
  for (const match of withoutCrossReferences.matchAll(/`([a-z][a-z0-9_]{2,})(?::[^`]*)?`/g)) {
    names.add(match[1])
  }
  for (const match of withoutCrossReferences.matchAll(/\b([a-z][a-z0-9_]{2,})\s*:\s*(?:true|false|'[^']*'|"[^"]*"|an?\b|the\b)/g)) {
    names.add(match[1])
  }
  return [...names].sort()
}

function toolSources() {
  return ['src/host', 'src'].flatMap(dir => readdirSync(join(repoRoot, dir))
    .filter(name => /\.tsx?$/.test(name)).map(name => `${dir}/${name}`)).sort()
}

// Load the compiler only for the tool gate. Scan the tree once for reads:
// args.workdir may live outside the tool literal. Two tools in one file
// share these reads, but each needs its own description and schema.
export function toolContracts(files = toolSources()) {
  const ts = createRequire(import.meta.url)('typescript')
  const literal = node => node && ts.isStringLiteralLike(node)
  const field = node => ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text

  return files.map(file => {
    const source = ts.createSourceFile('probe.ts', read(file), ts.ScriptTarget.ESNext, true)
    const names = new Set()
    const handled = new Set()
    const perTool = []
    const strings = new Map()

    // Resolve name: TOOL_NAME even if the declaration follows the object.
    for (const statement of source.statements.filter(ts.isVariableStatement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name) && initializer && ts.isStringLiteral(initializer)) {
          strings.set(name.text, initializer.text)
        }
      }
    }

    function collectTool(object) {
      const declared = new Set()
      let name = ''
      let description = ''
      function inspect(node) {
        const key = field(node)
        const value = node.initializer
        if (ts.isShorthandPropertyAssignment(node)) name = strings.get(node.name.text) ?? name
        if (key === 'name' && ts.isIdentifier(value)) name = strings.get(value.text) ?? name
        if (key === 'name' && ts.isStringLiteral(value)) name = value.text
        if (key === 'description' && literal(value)) description = value.text
        if (key === 'parameters' && ts.isObjectLiteralExpression(value)) {
          for (const { name: param } of value.properties) {
            if (param && (ts.isIdentifier(param) || ts.isStringLiteral(param))) declared.add(param.text)
          }
          return // A parameter's own description must never overwrite the tool's.
        }
        ts.forEachChild(node, inspect)
      }
      inspect(object)
      if (name) names.add(name)
      if (declared.size) perTool.push({
        tool: name || '(unnamed)',
        declared: [...declared].sort(),
        instructed: describedParameterNames(description),
      })
    }

    function visit(node) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
        && node.name.text.endsWith('_NAME') && literal(node.initializer)) names.add(node.initializer.text)
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
        && ['args', 'input'].includes(node.expression.text)) handled.add(node.name.text)
      if (ts.isObjectLiteralExpression(node) && node.properties.some(p => field(p) === 'parameters')) {
        collectTool(node)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    return { file, tools: [...names].sort(), handled: [...handled].sort(), perTool }
  })
}
