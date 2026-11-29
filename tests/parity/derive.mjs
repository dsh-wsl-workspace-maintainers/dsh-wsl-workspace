/**
 * Source-derived facts shared by parity and tool-contract gates, so values are not maintained twice.
 * A derivation that cannot find its subject throws: not comparing must never read as agreement.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

/** The repository root, from this file's own location (`tests/parity/`). */
export const repoRoot = join(import.meta.dirname, '..', '..')

/** Subject presence is reported separately from red/green on baselines where a file is absent. */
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

/**
 * Read a module-scope number/string constant without importing product modules. Unsupported or
 * missing source shapes throw rather than silently skipping the claim.
 * @param {string} file repository-relative path
 * @param {string} name constant identifier
 */
export function hostConst(file, name) {
  // Strip comments first so an old value in a block comment cannot mask the real declaration.
  const source = stripStringsAndComments(read(file))
  const pattern = new RegExp(`(?:^|\\n)(?:export )?const ${name}\\s*=\\s*([^\\n]+?)\\s*;?\\s*(?://[^\\n]*)?$`, 'm')
  const match = pattern.exec(source)
  if (match === null) {
    throw new Error(`parity/derive: no \`const ${name}\` in ${file}. The constant moved or was `
      + 'renamed; re-point this gate rather than letting it report a green it did not earn.')
  }
  const literal = match[1].trim()
  // Single-quoted string.
  const string = /^'([^']*)'$/.exec(literal)
  if (string !== null) return string[1]
  // A plain number, or integer arithmetic over plain numbers (`32 * 1024`). Several of this
  // plugin's budgets are written as an expression, and refusing those would mean stating the
  // number a second time in the gate — which is the thing this file exists to prevent.
  const value = evalIntegerLiteral(literal)
  if (value !== undefined) return value
  throw new Error(`parity/derive: \`const ${name}\` in ${file} is not a literal this gate can read `
    + `(${JSON.stringify(literal)}). Rewrite the derivation for this shape — a silently skipped `
    + 'constant would make the gate below vacuously true.')
}

/** Parse non-negative integer arithmetic without executing source; `/` floors. */
function evalIntegerLiteral(text) {
  const src = text.replaceAll('_', '')
  if (!/^[\d\s+\-*/()]+$/.test(src)) return undefined
  let i = 0
  const skip = () => { while (i < src.length && /\s/.test(src[i])) i++ }
  const fail = () => undefined
  let broken = false
  function expr() {
    let value = term()
    skip()
    while (src[i] === '+' || src[i] === '-') {
      const op = src[i++]
      const right = term()
      value = op === '+' ? value + right : value - right
      skip()
    }
    return value
  }
  function term() {
    let value = factor()
    skip()
    while (src[i] === '*' || src[i] === '/') {
      const op = src[i++]
      const right = factor()
      value = op === '*' ? value * right : Math.floor(value / right)
      skip()
    }
    return value
  }
  function factor() {
    skip()
    if (src[i] === '(') {
      i++
      const value = expr()
      skip()
      if (src[i] !== ')') { broken = true; return 0 }
      i++
      return value
    }
    const digits = /^\d+/.exec(src.slice(i))
    if (digits === null) { broken = true; return 0 }
    i += digits[0].length
    return Number(digits[0])
  }
  const value = expr()
  skip()
  if (broken || i !== src.length) return fail()
  return Number.isInteger(value) && value >= 0 ? value : undefined
}

/** Registered tool names: exported `TOOL_NAME` constants plus grep/glob literal registrations. */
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

/**
 * Default `bash` shell from `src/index.ts`; `undefined` means the caller must fail, not agree.
 * @returns {'session'|'pty'|undefined}
 */
export function sessionShellDefault() {
  const source = read(join('src', 'index.ts'))
  if (/DSH_WSL_PTY_SHELL === '1' \? 'pty' : 'session'/.test(source)) return 'session'
  if (/DSH_WSL_PTY_SHELL === '1' \? 'session' : 'pty'/.test(source)) return 'pty'
  return undefined
}

/** Every help string of one language, joined — the text a user actually reads. */
export function panelText(dict) {
  return Object.entries(dict)
    .filter(([key]) => key.startsWith('help.'))
    .map(([, value]) => value)
    .join('\n')
}

/** The panel's lines with the key each came from, so a failure can name the sentence. */
export function panelLines(dict) {
  const out = []
  for (const [key, value] of Object.entries(dict)) {
    if (!key.startsWith('help.')) continue
    for (const line of value.split('\n')) out.push({ key, line })
  }
  return out
}

/**
 * Brace-match an object body so a nested schema fragment cannot stand in for the whole. Strings and
 * comments are stripped first because descriptions can contain braces.
 * @param {string} file repository-relative path
 * @param {RegExp} key pattern ending at the object's `{`
 * @returns {string} the object body, braces included
 */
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

/**
 * Blank string literals and comments while preserving offsets for `objectBody` brace matching.
 * The host-contract gate shares this scanner so prose cannot be mistaken for code.
 */
export function stripStringsAndComments(source) {
  const out = [...source]
  let i = 0
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ' }
  while (i < source.length) {
    const two = source.slice(i, i + 2)
    if (two === '//') {
      const end = source.indexOf('\n', i)
      const stop = end === -1 ? source.length : end
      blank(i, stop)
      i = stop
      continue
    }
    if (two === '/*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end === -1 ? source.length : end + 2
      blank(i, stop)
      i = stop
      continue
    }
    const quote = source[i]
    if (quote === "'" || quote === '"' || quote === '`') {
      let k = i + 1
      while (k < source.length) {
        if (source[k] === '\\') { k += 2; continue }
        if (source[k] === quote) break
        k++
      }
      blank(i + 1, Math.min(k, source.length))
      i = k + 1
      continue
    }
    i++
  }
  return out.join('')
}

/**
 * The version this package ships, which the panel's "what's new" heading must name.
 */
export function packageVersion() {
  const parsed = JSON.parse(read('package.json'))
  if (typeof parsed.version !== 'string' || parsed.version === '') {
    throw new Error('parity/derive: package.json has no version string')
  }
  return parsed.version
}

// Host-contract derivations read sources, not built artifacts. They use TypeScript rather than the
// lightweight string scanner: nested template/regex quoting in `src/shell.ts` can hide real context
// reads from it. The parser is already a devDependency and loads lazily for these callers only.

let tsModule = null

function typescript() {
  if (tsModule === null) {
    // Through `createRequire` rather than a static import so the compiler is only loaded when one of
    // the host-contract derivations is actually called — the number claims above run in the unit
    // bucket on every `test:unit`, and nothing there should pay for a parser.
    tsModule = createRequire(import.meta.url)('typescript')
  }
  return tsModule
}

const JOB_CONSUMERS = [
  ['@deepseek-ai/dsh-jobs-local', 'ci/deps/node_modules/@deepseek-ai/dsh-jobs-local/lib/index.js'],
  ['@deepseek-ai/dsh-jobs', 'ci/deps/node_modules/@deepseek-ai/dsh-jobs/lib/index.js'],
  ['@deepseek-ai/dsh-tool-jobs', 'ci/deps/node_modules/@deepseek-ai/dsh-tool-jobs/lib/index.js'],
]

function toolSources() {
  const out = []
  for (const dir of ['src/host', 'src']) {
    for (const name of readdirSync(join(repoRoot, dir))) {
      if (name.endsWith('.ts') || name.endsWith('.tsx')) out.push(`${dir}/${name}`)
    }
  }
  return out.sort()
}

/**
 * Parameter names a `description` instructs the model to pass.
 *
 * Two shapes, because the sources use both: a bare backticked name (`` `tty: true` `` is one token
 * with a value, `` `bash_background` `` is a bare tool name) and a `name: value` pair in prose.
 * Everything that is not identifier-shaped is dropped rather than guessed at — a mention that cannot
 * be read as a name is not an instruction we can check, and pretending otherwise would make this
 * derivation report findings it cannot support.
 */
export function describedParameterNames(description) {
  // Cross-references are **removed** rather than filtered after the fact, so that what is scanned is
  // exactly the set of names this tool instructs and nothing else. Measured case: `bash_background`'s
  // description says "It is the same producer the `bash` tool's `run_in_background: true` argument
  // uses" — a true statement about *another* tool's parameter, not a demand that this tool accept
  // one. Filtering per mention meant re-testing a context window at every hit, and it kept letting a
  // name through; deleting the span cannot.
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

/**
 * One file's tools: their names, the parameters their schemas accept, the ones the implementation
 * reads, and the ones their descriptions instruct.
 *
 * `handled` is collected from the whole file rather than per tool, which is a real limitation and is
 * stated in the report: a file that defines two tools would attribute one's implementation reads to
 * both. Every tool here currently lives in its own file, and the report says how many files were
 * scanned so a future violation of that is visible rather than silent.
 */
export function toolContracts(files = toolSources()) {
  const ts = typescript()
  const out = []
  for (const file of files) {
    const source = read(file)
    const sf = ts.createSourceFile('probe.ts', source, ts.ScriptTarget.ESNext, true)

    const toolNames = new Set()
    const handled = new Set()
    const perTool = []

    // `const TOOL_NAME = 'bash'` first, so a tool object whose `name:` is the **shorthand**
    // `name: TOOL_NAME` can be resolved. Measured: all of `bash`, `bash_background` and
    // `wsl_terminal` name themselves that way, and a parser reading only string literals reported
    // them as `(unnamed)` — which reads as "no tool here", not as "cannot tell".
    const constStrings = new Map()
    for (const statement of sf.statements) {
      if (!ts.isVariableStatement(statement)) continue
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer
          && ts.isStringLiteral(declaration.initializer)) {
          constStrings.set(declaration.name.text, declaration.initializer.text)
        }
      }
    }
    const nameOf = property => {
      if (ts.isShorthandPropertyAssignment(property) && ts.isIdentifier(property.name)) {
        return constStrings.get(property.name.text)
      }
      if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) {
        const key = property.name.text
        if (key !== 'name') return undefined
        if (ts.isStringLiteral(property.initializer)) return property.initializer.text
        if (ts.isIdentifier(property.initializer)) return constStrings.get(property.initializer.text)
      }
      return undefined
    }

    // `args.workdir` / `input.pattern` — the two conventions this repository uses for a tool's
    // parameter object, read anywhere in the file. **Not** scoped to the tool object:
    // `bash_background` reads `args.workdir` at line 224 and declares it at line 269, so a scan
    // limited to the tool literal reports a parameter as accepted-and-ignored when it is read fifty
    // lines earlier. The limitation is real and the gate prints it: a third naming convention would
    // be invisible here, because "which identifier holds the parameters" is a convention rather than
    // something the source states.
    const PARAM_OBJECT_NAMES = new Set(['args', 'input'])
    const scanHandled = node => {
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
        && PARAM_OBJECT_NAMES.has(node.expression.text)) {
        handled.add(node.name.text)
      }
      ts.forEachChild(node, scanHandled)
    }

    // One record **per tool object**, because a file may define more than one: `wsl-search.ts`
    // carries both `grep` and `glob`, and a single `description` per file meant whichever came last
    // was reported for both — which read as "grep instructs nothing".
    const collectTool = node => {
      const declared = new Set()
      let description = ''
      let name = ''
      const read = inner => {
        const propertyName = nameOf(inner)
        if (propertyName !== undefined) name = propertyName
        if (ts.isPropertyAssignment(inner) && ts.isIdentifier(inner.name)) {
          if (inner.name.text === 'description' && inner.initializer
            && (ts.isStringLiteral(inner.initializer) || ts.isNoSubstitutionTemplateLiteral(inner.initializer))) {
            description = inner.initializer.text
          }
          if (inner.name.text === 'parameters' && ts.isObjectLiteralExpression(inner.initializer)) {
            for (const property of inner.initializer.properties) {
              const key = property.name
              if (key !== undefined && (ts.isIdentifier(key) || ts.isStringLiteral(key))) declared.add(key.text)
            }
            // Not descending: every parameter carries a `description` of its own, and descending
            // would overwrite the tool's with whichever came last. Measured on `wsl-bash-tool.ts`:
            // the tool's description is 1499 characters and the last one in the file is 183.
            return
          }
        }
        ts.forEachChild(inner, read)
      }
      read(node)
      if (name !== '') toolNames.add(name)
      if (declared.size > 0) {
        perTool.push({
          tool: name === '' ? '(unnamed)' : name,
          declared: [...declared].sort(),
          instructed: description === '' ? [] : describedParameterNames(description),
        })
      }
    }

    const visit = node => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
        && /_NAME$/.test(node.name.text) && node.initializer
        && (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer))) {
        toolNames.add(node.initializer.text)
      }
      if (ts.isObjectLiteralExpression(node)
        && node.properties.some(property => ts.isPropertyAssignment(property)
          && ts.isIdentifier(property.name) && property.name.text === 'parameters')) {
        collectTool(node)
      }
      scanHandled(node)
      ts.forEachChild(node, visit)
    }
    visit(sf)

    out.push({
      file,
      tools: [...toolNames].sort(),
      handled: [...handled].sort(),
      perTool,
    })
  }
  return out
}
