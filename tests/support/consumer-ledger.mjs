/**
 * The consumer ledger's extractor: **which host packages ask for a service our world isolates.**
 *
 * This exists because three issues arrived from the same place and no gate could see it. Every
 * harness in this repository enters through a tool *we* register (`ctx.tools.get('bash')`, and
 * `read_image` appears in `tests/`, `scripts/` and `docs/` zero times), so the axis "the host's own
 * tool consumes a service inside the world we generated" was never sampled. #54 is `read_image`
 * asking for `fs`, #78 is `run_code`'s provider asking for `sandbox`, and #60 is a tool name
 * colliding at assembly time. None of them can be reached from our side of the seam.
 *
 * So the ledger is **derived from the trees, not from a list somebody remembers**:
 *
 *   · the service names come from the presets this plugin actually generates — the `isolate:` keys
 *     emitted by `wslWorldGroup` (`src/host/variants.ts`). Those keys are exactly the seams where a
 *     realm boundary can starve a consumer, which is what makes them the right set to ask about.
 *   · the consumers come from the pinned host closure (`ci/deps/node_modules/@deepseek-ai/<pkg>/lib`),
 *     matched on the **service id as a string literal**: `get("fs")`, an `inject` declaration
 *     naming `"fs"`, or `super(ctx, "fs")` for a provider. Anchoring on `ctx.fs` instead would
 *     silently miss every bundled package, because the bundler renames `ctx` — measured 2026-10-13:
 *     the property form found 2 consumers of `fs` and missed `dsh-tool-fs`, the string form finds
 *     both. The known pairs from #54 and #78 are pinned as positive controls in
 *     `tests/consumer-coverage.test.mjs`, so "the extractor returned a small set" can never again be
 *     read as "there is no more to find".
 *
 * `tests/consumer-coverage.test.mjs` is what reads this; it can also be run by hand:
 *
 *   node --experimental-strip-types tests/support/consumer-ledger.mjs
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { transformPresetForWsl } from '../../src/host/variants.ts'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const HOST_ROOT = join(repoRoot, 'ci', 'deps', 'node_modules', '@deepseek-ai')

/** The host release whose closure this ledger scans, never the root-first dev tree. */
export function closureRelease () {
  const manifest = join(HOST_ROOT, 'dsh', 'package.json')
  if (!existsSync(manifest)) return undefined
  try {
    return JSON.parse(readFileSync(manifest, 'utf8')).version
  } catch {
    return undefined
  }
}

/** Bundle outputs above this size are skipped: they are vendored toolchains, not service consumers. */
const MAX_SOURCE_BYTES = 3_000_000

/** The paths a generated world needs, in the shape `tests/variants.test.ts` uses. */
const SHELL = 'D:/plugin/lib/shell.js'
const FS = 'D:/plugin/lib/fs.js'
const RELAY = 'D:/plugin/lib/wsl-relay.js'
const NODE = 'C:/Program Files/nodejs/node.exe'
const SANDBOX = 'D:/plugin/lib/wsl-sandbox.js'
const BASH = 'D:/plugin/lib/wsl-bash-tool.js'
const TERMINAL = 'D:/plugin/lib/wsl-terminal-tool.js'

/** A standard-like source preset, so the generator has something to transform. */
const STANDARD_LIKE = `# identity
- id: persona
  name: '@deepseek-ai/dsh-persona'
`

/**
 * The service names our generated worlds cut a realm around.
 *
 * Both shapes are read, because the one-shot world and the persistent-shell world do not isolate the
 * same set: `sandbox` is emitted only when a shell that would call confinement is mounted
 * (`src/host/variants.ts`, the conditional `sandbox: true` row). Reading one shape and reporting the
 * other's consumers as covered would be the same mistake as asserting a preset's text without
 * mounting it.
 * @returns the service names, sorted, across both generated shapes.
 */
export function isolatedServices () {
  const texts = [
    transformPresetForWsl(STANDARD_LIKE, SHELL, FS),
    transformPresetForWsl(STANDARD_LIKE, SHELL, FS, {
      relayPath: RELAY, nodePath: NODE, sandboxPath: SANDBOX, bashPath: BASH, terminalTool: TERMINAL, mode: 'pty',
    }),
  ]
  const names = new Set()
  for (const text of texts) {
    const lines = text.split('\n')
    for (let index = 0; index < lines.length; index += 1) {
      const head = /^(\s*)isolate:\s*$/.exec(lines[index] ?? '')
      if (head === null) continue
      const indent = head[1].length
      for (let next = index + 1; next < lines.length; next += 1) {
        const row = /^(\s+)([a-z][a-z0-9_-]*):\s*true\s*$/.exec(lines[next] ?? '')
        if (row === null) break
        // A deeper indent is a nested map (`terminals: true` sits under the registry's own isolate
        // block in the persistent shape); anything at or left of the key's own level ends the block.
        if (row[1].length <= indent) break
        names.add(row[2])
      }
    }
  }
  return [...names].sort()
}

/**
 * Every host package directory in the pinned closure, sorted.
 *
 * Dot-prefixed entries are excluded on purpose: npm stages a package under `.dsh-<name>-<hash>` in the
 * scope directory while it installs, and a run interrupted on Windows leaves them behind (measured
 * 2026-10-20: 263 of them, and the ledger read each as a package and reported 45 "new consumers" that
 * do not exist). A package name never starts with a dot, so the filter is the naming rule rather than a
 * special case for this machine.
 * @returns package directory names, without the scope.
 */
function hostPackages () {
  if (!existsSync(HOST_ROOT)) return []
  return readdirSync(HOST_ROOT).filter(entry => entry !== '.bin' && !entry.startsWith('.'))
}

/**
 * Blank JSDoc blocks before counting: a mention inside documentation is prose, not a consumer.
 *
 * Only the `/** … *\/` form is stripped. Plain `/* … *\/` and `//` stay, because a bundle can carry a
 * glob or a URL that looks like either and over-stripping would hide a real consumer — the one
 * direction this extractor must not fail in. The known false positive (liveshare's `ctx.shell` in a
 * JSDoc) is exactly this form; the ledger row it deletes says so and pre-approved the change.
 * @param source - one package file's text.
 * @returns the text with JSDoc blocks blanked, newlines kept.
 */
function stripDocComments (source) {
  return source.replace(/\/\*\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' '))
}

/** The `lib/*.js` files of one host package, skipping vendored megabyte bundles. Walked once per tree. */
const PACKAGE_SOURCES = new Map()
function packageSources (pkg) {
  if (PACKAGE_SOURCES.has(pkg)) return PACKAGE_SOURCES.get(pkg)
  const dir = join(HOST_ROOT, pkg, 'lib')
  const found = []
  if (existsSync(dir)) {
    const walk = current => {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = join(current, entry.name)
        if (entry.isDirectory()) {
          walk(full)
          continue
        }
        if (!entry.name.endsWith('.js')) continue
        if (statSync(full).size > MAX_SOURCE_BYTES) continue
        found.push(full)
      }
    }
    walk(dir)
  }
  PACKAGE_SOURCES.set(pkg, found)
  return found
}

/**
 * The four shapes counted separately, across one package's whole `lib/` tree.
 *
 * `tests/consumer-coverage.test.mjs` pins a known pair on **two** shapes each, so dropping a shape from
 * the union reddens a named assertion instead of quietly shrinking the ledger. That is the lesson from
 * this file's first draft, which claimed the property form missed `dsh-tool-fs` because the check was
 * run through a bash double-quoted string and `\\\\.` arrived at JavaScript as "a literal backslash".
 * @param pkg - the package directory name.
 * @param id - the service name.
 * @returns `{ lookup, inject, provider, property }` occurrence counts.
 */
/**
 * Whether a position sits inside a quoted segment of its own source line.
 *
 * The property shape must count `ctx.fs` in CODE, not prose. A bundled API catalog or a tool
 * description stores sentences like "requires a confining `ctx.shell` executor" inside a string, and
 * a plain text match counted that as a consumer. A small same-line scanner tracks one quote kind at a
 * time (an escaped quote does not close, and a backtick inside a quoted string does not open a
 * template). Only same-line quoting is considered: a real `ctx.fs` on a line with balanced quoting
 * is counted, so a mention cannot be hidden by a quote that opens on another line.
 * @param line - the source line holding the match.
 * @param index - the match offset inside that line.
 * @returns whether the match is inside a quoted segment on this line.
 */
function inStringOnLine (line, index) {
  let quote = null
  for (let at = 0; at < index; at += 1) {
    const ch = line[at]
    if (quote !== null) {
      if (ch === '\\') { at += 1; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch
  }
  return quote !== null
}

/** One package file's text, read and doc-stripped once. The host tree is immutable during a run. */
const SOURCE_TEXT = new Map()
function sourceText (file) {
  const cached = SOURCE_TEXT.get(file)
  if (cached !== undefined) return cached
  const text = stripDocComments(readFileSync(file, 'utf8'))
  SOURCE_TEXT.set(file, text)
  return text
}

/**
 * `(package, service)` shapes are asked for once per ledger row and again by several tests; the answer
 * only depends on the immutable host tree, so it is computed once per process.
 */
const MENTION_SHAPES = new Map()
export function mentionShapes (pkg, id) {
  const key = `${pkg}\0${id}`
  const cached = MENTION_SHAPES.get(key)
  if (cached !== undefined) return cached
  const quoted = [`"${id}"`, `'${id}'`, `\`${id}\``]
    .map(q => q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const builders = [
    ['lookup', new RegExp(`get\\(\\s*(?:${quoted})\\s*[,)]`, 'g')],
    ['inject', new RegExp(`inject[^;]{0,240}?(?:${quoted})`, 'g')],
    ['provider', new RegExp(`super\\([^,()]{0,40},\\s*(?:${quoted})\\s*[,)]`, 'g')],
    ['property', new RegExp(`\\bctx\\.${id}\\b`, 'g')],
  ]
  const totals = { lookup: 0, inject: 0, provider: 0, property: 0 }
  for (const file of packageSources(pkg)) {
    const source = sourceText(file)
    for (const [shape, pattern] of builders) {
      if (shape !== 'property') { totals[shape] += (source.match(pattern) ?? []).length; continue }
      for (const match of source.matchAll(pattern)) {
        const start = match.index ?? 0
        const lineStart = source.lastIndexOf('\n', start - 1) + 1
        const lineEnd = source.indexOf('\n', start)
        const line = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd)
        if (!inStringOnLine(line, start - lineStart)) totals.property += 1
      }
    }
  }
  MENTION_SHAPES.set(key, totals)
  return totals
}

/**
 * The derived ledger rows: one per (service, host package) pair that actually asks for it.
 * @returns rows of `{ service, pkg, mentions }`, sorted by service then package.
 */
export function derivedConsumers () {
  const rows = []
  for (const service of isolatedServices()) {
    for (const pkg of hostPackages()) {
      const mentions = Object.values(mentionShapes(pkg, service)).reduce((sum, count) => sum + count, 0)
      if (mentions > 0) rows.push({ service, pkg, mentions })
    }
  }
  return rows.sort((a, b) => a.service.localeCompare(b.service) || a.pkg.localeCompare(b.pkg))
}

/**
 * How many of this repository's own harness files name a host package.
 *
 * This is the difference the ledger exists to make visible: a file may mention `@deepseek-ai/dsh-tool-fs`
 * while never calling a single tool that package registers, and that is *not* coverage. The list is
 * derived rather than remembered, so a harness deleted or renamed cannot leave a stale row claiming
 * coverage.
 * @param pkg - the package directory name, without the `@deepseek-ai/` scope.
 * @returns the repository-relative paths that mention it, sorted.
 */
export function harnessMentions (pkg) {
  const needle = `@deepseek-ai/${pkg}`
  return corpus()
    .filter(entry => entry.text.includes(needle))
    .map(entry => entry.file)
    .sort()
}

/**
 * The harness corpus, read once per process. `consumer-coverage.test.mjs` asks this question once per
 * ledger row; re-walking and re-reading the tree for each row was the 4.3 s cost of the queue, not the
 * derivation itself.
 */
let CORPUS = null
function corpus () {
  if (CORPUS !== null) return CORPUS
  const walk = (dir, found = []) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (/node_modules|\.git/.test(entry.name)) continue
        walk(full, found)
      } else if (/\.(?:mjs|js|ts)$/.test(entry.name)) {
        found.push(full)
      }
    }
    return found
  }
  const files = [...walk(join(repoRoot, 'tests')), ...walk(join(repoRoot, 'scripts'))]
  CORPUS = files.map(file => ({
    file: relative(repoRoot, file).replaceAll('\\', '/'),
    text: readFileSync(file, 'utf8'),
  }))
  return CORPUS
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const services = isolatedServices()
  const rows = derivedConsumers()
  console.log(JSON.stringify({
    services,
    pairs: rows.length,
    packages: new Set(rows.map(row => row.pkg)).size,
    rows,
  }, null, 2))
}
