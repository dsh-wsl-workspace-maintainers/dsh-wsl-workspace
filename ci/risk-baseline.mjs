/**
 * One-off migration report: "existing tests -> candidate seams/classes/duplicates/orphans".
 *
 * This is deliberately NOT a gate. It clusters test names and files by the seam they appear to touch
 * and by the result shape their name names, then prints candidates for a person to accept or reject.
 * A name is not an assertion: every row is a hypothesis, and the report says so.
 *
 *   node ci/risk-baseline.mjs --root <tree> --out docs/risk-baseline-YYYY-MM-DD.md --json
 *
 * The unit of value is the branch (one seam, one result shape), not the input value: two tests in one
 * cluster are duplicate *candidates*, not proven duplicates. The cost order is time > maintenance >
 * resource, so the report leads with bucket tiers and measured wall-clock, then comprehension cost.
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const options = {
  root: resolve('.'),
  out: null,
  json: false,
  timings: {},
  memory: {},
}
for (let index = 2; index < process.argv.length; index += 1) {
  const arg = process.argv[index]
  if (arg === '--json') options.json = true
  else if (arg === '--root') options.root = resolve(process.argv[++index])
  else if (arg === '--out') options.out = resolve(process.argv[++index])
  else if (arg === '--timings') options.timings = JSON.parse(process.argv[++index])
  else if (arg === '--memory') options.memory = JSON.parse(process.argv[++index])
  else throw new Error(`risk-baseline: unknown argument ${arg}`)
}

const TEST_FILE = /\.test\.(?:mjs|ts|js|mts|cts)$/
const CHECK_LINE = /^\s*(?:test|it)(?:\.(?:skip|only|todo|failing))?\s*\(/
const CHECK_NAME = /^\s*(?:test|it)(?:\.(?:skip|only|todo|failing))?\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/

/** File-level hints come first because a suite's fixture decides what it can observe. */
const FILE_SEAMS = [
  [/wsl-bash-protocol|wsl-output-decode/, 'S-PROTOCOL'],
  [/wsl-bash-session|wsl-bash-parity|wsl-jobs|fake-child-process|pty-readiness|shell\.test/, 'S-PROCESS'],
  [/paths|fs-policy|world-consistency|wsl-bash-starve/, 'S-PATH'],
  [/wsl-search|capabilities[\\/]search|search\.test/, 'S-SEARCH'],
  [/skills/, 'S-SKILLS'],
  [/jobs|background/, 'S-JOBS'],
  [/preset|variants|host-declare|host-materialize|profile-factory/, 'S-PRESET'],
  [/host-version|host-probe|realm-probe|confine-probe|rc2-consumers|host-profile|contract|three-arm/, 'S-HOST'],
  [/client-dom|client-lifecycle|client-apply|client-api|client-references|client-classnames|locales/, 'S-CLIENT'],
  [/workspace/, 'S-WORKSPACE'],
  [/install|consumer-coverage|artifact|lib-sync|verify-install/, 'S-INSTALL'],
  [/docs-debt|parity|mutation|replay|script-reachability|workflow|tech-debt|probe-hygiene|deliberate-reds|default-distro|readme-compat|tool-contract|driver|telemetry|fixture-recipes/, 'S-APPARATUS'],
]

const NAME_SEAMS = [
  [/frame|record|nonce|echo|snapshot|stdin|base64|stripRecords|protocol/i, 'S-PROTOCOL'],
  [/\bbash\b|shell|exit code|signal|timeout|cancel|spawn|stdio|pty|pager|keyboard/i, 'S-PROCESS'],
  [/\bpath|UNC|drive|cwd|mount|9P|symlink|permissions|long path/i, 'S-PATH'],
  [/\bgrep|glob|search|match\b/i, 'S-SEARCH'],
  [/\bskill|catalog|frontmatter/i, 'S-SKILLS'],
  [/\bjob|output|pull|poll|producer/i, 'S-JOBS'],
  [/\bpreset|variant|persona|delegation|world|image/i, 'S-PRESET'],
  [/\bhost|service|version|archive|realm|sandbox|inject|loader|working.?directory/i, 'S-HOST'],
  [/\bclient|dialog|render|trigger|retry|message|error row|picker|composer/i, 'S-CLIENT'],
  [/\bworkspace|register|remove|list|user/i, 'S-WORKSPACE'],
  [/\binstall|manifest|pack|tarball|closure|peer|dependency/i, 'S-INSTALL'],
  [/gate|matrix|docs|claim|ledger|mutation|replay|fixture|harness/i, 'S-APPARATUS'],
]

/** One result shape per branch. The first match groups the row; every match is printed. */
const SHAPES = [
  ['empty', /\b(empty|blank|nothing|no output|no row|no content|absent)\b/i],
  ['over', /\b(over|overflow|cap|capped|truncat|spill|long|200,?000|huge|large|exceed|too large|past the .* line|beyond)\b/i],
  ['at', /\b(at|exactly|max-1|max \+ 1|max\+1|ceiling|boundary|depth four|depth five|64|32|4096|4097|260|303|65536|32768)\b/i],
  ['encoding', /\b(utf-?16|utf-?8|nul|odd|bom|crlf|multi-byte|base64|encode|decode|bytes|characters)\b/i],
  ['signal', /\b(signal|sigkill|kill|non-zero|exit code|exit 1|status)\b/i],
  ['timeout', /\b(timeout|deadline|cancel|abort|wedged|slow|quiet|idle|starve|wait|keyboard)\b/i],
  ['race', /\b(race|exactly once|duplicate|idempotent|retry|again|twice|reopen|re-?run|concurrent|parallel)\b/i],
  ['partial', /\b(partial|incomplete|truncated|half|broken|drop|swallow)\b/i],
  ['case', /\b(case|space|quote|unicode|non-ascii|separator|canonical|spelling|trailing|slash)\b/i],
  ['link', /\b(link|symlink|cycle|dangling|realpath|resolve)\b/i],
  ['cache', /\b(cache|invalidat|stale|refresh|poll|ttl)\b/i],
  ['budget', /\b(depth|root budget|max.*root|visited|budget|limit|cap)\b/i],
  ['lifecycle', /\b(register|remove|dispose|close|unmount|restore|shutdown)\b/i],
  ['state', /\b(render|dialog|trigger|message|error row|picker|menu|panel|button|aria|focus|escape)\b/i],
  ['host', /\b(host|service|version|archive|realm|sandbox|inject|loader|mount|working.?directory)\b/i],
  ['install', /\b(install|manifest|pack|tarball|closure|peer|dependency|specifier)\b/i],
  ['malformed', /\b(invalid|malformed|refus|reject|throw|missing|unknown|foreign|not a|non-string|non-numeric|unparsable|bad)\b/i],
]

const STOPWORDS = new Set('a an the and is are to of in on for with without does do did not never when that this it its at by as or from into than then be been being can cannot will would should may might must has have had one two three'.split(' '))
const ASSERT_KEEP = new Set(['assert', 'expect', 'check', 't', 'this', 'process', 'Buffer', 'JSON', 'String', 'Object', 'Array', 'Promise'])

/** Assertion expressions, normalized so two tests asserting the same shape collide. */
function normalizeAssertion (text) {
  return text
    .replaceAll(/(['"`])(?:\\.|(?!\1).)*\1/g, 'S')
    .replaceAll(/\b\d+(?:\.\d+)?\b/g, 'N')
    .replaceAll(/\b([A-Za-z_$][\w$]*)(?=\s*\.)/g, (match, identifier) => ASSERT_KEEP.has(identifier) ? identifier : 'V')
    .replaceAll(/\s+/g, '')
}

function assertionExpressions (body) {
  const out = []
  for (let index = 0; index < body.length; index += 1) {
    if (!/\b(?:assert\.|expect\(|check\()/.test(body[index])) continue
    let expression = body[index]
    let balance = (expression.match(/\(/g) ?? []).length - (expression.match(/\)/g) ?? []).length
    let follow = index + 1
    while (balance > 0 && follow < body.length && follow < index + 6) {
      expression += ` ${body[follow]}`
      balance += (body[follow].match(/\(/g) ?? []).length - (body[follow].match(/\)/g) ?? []).length
      follow += 1
    }
    out.push(normalizeAssertion(expression))
  }
  return out
}

function walkTests (root) {
  const files = []
  const walk = directory => {
    for (const entry of readdirSync(directory)) {
      if (entry === 'node_modules' || entry.startsWith('.')) continue
      const path = join(directory, entry)
      const info = statSync(path)
      if (info.isDirectory()) walk(path)
      else if (TEST_FILE.test(entry)) files.push(path)
    }
  }
  walk(join(root, 'tests'))
  return files.sort()
}

function unescapeName (raw) {
  return raw.replace(/\\(['"`\\])/g, '$1')
}

function parseFile (root, path) {
  const rel = relative(root, path).replaceAll('\\', '/')
  const text = readFileSync(path, 'utf8')
  const lines = text.split(/\r?\n/)
  const starts = []
  for (let index = 0; index < lines.length; index += 1) {
    if (!CHECK_LINE.test(lines[index])) continue
    const name = lines[index].match(CHECK_NAME)?.[2]
    if (name === undefined) continue
    starts.push({ name: unescapeName(name), line: index + 1 })
  }
  const tests = starts.map((entry, index) => {
    const end = index + 1 < starts.length ? starts[index + 1].line - 1 : lines.length
    const body = lines.slice(entry.line - 1, end)
    return {
      ...entry,
      end,
      lines: Math.max(1, end - entry.line + 1),
      assertions: body.filter(line => /assert\.|\bexpect\(|\bcheck\(/.test(line)).length,
      expressions: assertionExpressions(body),
      skipped: /\.(?:skip|todo)\s*\(/.test(lines[entry.line - 1]),
    }
  })
  return { file: rel, lines: lines.length, tests }
}

function primarySeam (file, name) {
  for (const [pattern, seam] of FILE_SEAMS) if (pattern.test(file)) return seam
  for (const [pattern, seam] of NAME_SEAMS) if (pattern.test(name)) return seam
  return 'unknown'
}

function shapesOf (file, name) {
  return SHAPES.filter(([, pattern]) => pattern.test(`${file} ${name}`)).map(([shape]) => shape)
}

function tokensOf (name) {
  return name.toLowerCase().replaceAll(/[^a-z0-9]+/g, ' ').split(/\s+/)
    .filter(token => token !== '' && !STOPWORDS.has(token) && token.length > 1)
}

function jaccard (a, b) {
  if (a.length === 0 || b.length === 0) return 0
  const left = new Set(a)
  const right = new Set(b)
  let intersection = 0
  for (const token of left) if (right.has(token)) intersection += 1
  return intersection / (left.size + right.size - intersection)
}

function bucketMap (plan) {
  const map = new Map()
  for (const [id, bucket] of Object.entries(plan.TEST_PLAN.buckets)) {
    for (const step of bucket.steps ?? []) {
      for (const arg of step.argv ?? []) {
        const token = String(arg).replaceAll('\\', '/')
        const index = token.indexOf('tests/')
        if (index === -1) continue
        const rel = token.slice(index)
        if (!TEST_FILE.test(rel)) continue
        if (!map.has(rel)) map.set(rel, [])
        if (!map.get(rel).includes(id)) map.get(rel).push(id)
      }
    }
  }
  return map
}

const TIER = {
  unit: 'fast (pure node)', client: 'jsdom', capabilities: 'host-boot', world: 'host-boot',
  install: 'host-boot', contract: 'host-boot', readings: 'host-boot', node: 'host-boot+build',
  win32: 'windows', 'wsl-src': 'real-wsl', 'wsl-lib': 'real-wsl', session: 'real-wsl',
  'host-probe': 'real-wsl', 'command-census': 'real-wsl', seams: 'host-boot',
}

function fmt (value) { return String(value).replaceAll('|', '\\|') }

async function main () {
  const plan = await import(pathToFileURL(join(options.root, 'ci', 'test-plan.mjs')).href)
  const buckets = bucketMap(plan)
  const files = walkTests(options.root)
  const parsed = files.map(path => parseFile(options.root, path))
  const rows = []
  for (const file of parsed) {
    for (const test of file.tests) {
      const seam = primarySeam(file.file, test.name)
      const shapes = shapesOf(file.file, test.name)
      const bucketIds = buckets.get(file.file) ?? []
      rows.push({
        file: file.file,
        name: test.name,
        line: test.line,
        lines: test.lines,
        assertions: test.assertions,
        expressions: test.expressions,
        skipped: test.skipped,
        seam,
        shapes,
        shape: shapes[0] ?? 'ordinary',
        buckets: bucketIds,
        tier: bucketIds.length === 0 ? 'unregistered' : TIER[bucketIds[0]] ?? bucketIds[0],
        tokens: tokensOf(test.name),
      })
    }
  }

  const bySeam = new Map()
  for (const row of rows) {
    if (!bySeam.has(row.seam)) bySeam.set(row.seam, { tests: 0, lines: 0, files: new Set(), ordinary: 0, tiers: new Set() })
    const entry = bySeam.get(row.seam)
    entry.tests += 1
    entry.lines += row.lines
    entry.files.add(row.file)
    entry.tiers.add(row.tier)
    if (row.shape === 'ordinary') entry.ordinary += 1
  }

  const classes = new Map()
  for (const row of rows) {
    const key = `${row.seam}/${row.shape}`
    if (!classes.has(key)) classes.set(key, [])
    classes.get(key).push(row)
  }

  const duplicatePairs = []
  for (const [key, group] of classes) {
    for (let left = 0; left < group.length; left += 1) {
      for (let right = left + 1; right < group.length; right += 1) {
        const a = group[left]
        const b = group[right]
        const similarity = jaccard(a.tokens, b.tokens)
        if (similarity < 0.55) continue
        duplicatePairs.push({
          key,
          left: a,
          right: b,
          similarity: Number(similarity.toFixed(2)),
          savings: Math.min(a.lines, b.lines),
        })
      }
    }
  }
  duplicatePairs.sort((a, b) => b.similarity - a.similarity || b.savings - a.savings)

  const assertionPairs = []
  const assertable = rows.filter(row => row.expressions.length >= 2)
  for (let left = 0; left < assertable.length; left += 1) {
    for (let right = left + 1; right < assertable.length; right += 1) {
      const a = assertable[left]
      const b = assertable[right]
      if (a.seam !== b.seam) continue
      const similarity = jaccard(a.expressions, b.expressions)
      if (similarity < 0.6) continue
      const shared = a.expressions.filter(expression => b.expressions.includes(expression))
      assertionPairs.push({
        seam: a.seam, left: a, right: b, similarity: Number(similarity.toFixed(2)),
        savings: Math.min(a.lines, b.lines), shared: shared.slice(0, 3),
      })
    }
  }
  assertionPairs.sort((a, b) => b.similarity - a.similarity || b.savings - a.savings)

  const ordinary = rows.filter(row => row.shape === 'ordinary')
    .sort((a, b) => b.lines - a.lines)

  const orphan = rows.filter(row => row.seam === 'unknown' || row.seam === 'S-APPARATUS')
  const totalLines = parsed.reduce((sum, file) => sum + file.lines, 0)
  const totalTestLines = rows.reduce((sum, row) => sum + row.lines, 0)
  const bucketStats = new Map()
  for (const row of rows) {
    const id = row.buckets[0] ?? '(unregistered)'
    if (!bucketStats.has(id)) bucketStats.set(id, { tests: 0, lines: 0, tier: row.tier })
    bucketStats.get(id).tests += 1
    bucketStats.get(id).lines += row.lines
  }

  const summary = {
    root: options.root,
    files: parsed.length,
    tests: rows.length,
    testLines: totalTestLines,
    fileLines: totalLines,
    seams: Object.fromEntries([...bySeam].map(([seam, entry]) => [seam, {
      tests: entry.tests, lines: entry.lines, files: entry.files.size,
      ordinary: entry.ordinary, tiers: [...entry.tiers],
    }])),
    duplicatePairs: duplicatePairs.slice(0, 40).map(pair => ({
      key: pair.key, similarity: pair.similarity, savings: pair.savings,
      left: `${pair.left.file}:${pair.left.line} ${pair.left.name}`,
      right: `${pair.right.file}:${pair.right.line} ${pair.right.name}`,
    })),
    assertionPairs: assertionPairs.slice(0, 30).map(pair => ({
      seam: pair.seam, similarity: pair.similarity, savings: pair.savings,
      left: `${pair.left.file}:${pair.left.line} ${pair.left.name}`,
      right: `${pair.right.file}:${pair.right.line} ${pair.right.name}`,
      shared: pair.shared,
    })),
    ordinary: ordinary.slice(0, 60).map(row => ({ file: row.file, line: row.line, name: row.name, lines: row.lines, seam: row.seam })),
    orphan: { tests: orphan.length, lines: orphan.reduce((sum, row) => sum + row.lines, 0) },
    bucketStats: Object.fromEntries([...bucketStats].map(([id, entry]) => [id, { ...entry, measuredSeconds: options.timings[id] ?? null, memory: options.memory[id] ?? null }])),
  }

  const md = []
  md.push('# Risk baseline — existing tests before the seam map')
  md.push('')
  md.push(`Snapshot of \`${options.root}\` at ${new Date().toISOString().slice(0, 10)}. Generated by \`ci/risk-baseline.mjs\`; this is a **candidate report, not a gate**. A name is not an assertion: the clusters below are hypotheses for a person to accept or reject, and the seam/shape labels are keyword-derived.`)
  md.push('')
  md.push('Cost order used for the recommendation: **time > maintenance > resource**. A test earns its place by finding a problem; a suite that only repeats a branch does not.')
  md.push('')
  md.push('## 1. Where the tests are')
  md.push('')
  md.push('| Seam | Tests | Test lines | Files | Time tier(s) | Ordinary-value candidates |')
  md.push('| --- | --- | --- | --- | --- | --- |')
  for (const [seam, entry] of [...bySeam].sort((a, b) => b[1].tests - a[1].tests)) {
    md.push(`| \`${seam}\` | ${entry.tests} | ${entry.lines} | ${entry.files.size} | ${[...entry.tiers].join(', ')} | ${entry.ordinary} |`)
  }
  md.push(`| **total** | **${rows.length}** | **${totalTestLines}** | **${parsed.length}** | — | **${ordinary.length}** |`)
  md.push('')
  md.push('## 2. Candidate classes (coarse: seam × result shape)')
  md.push('')
  md.push('| Seam/Shape | Tests | Lines | Files | Test names |')
  md.push('| --- | --- | --- | --- | --- |')
  for (const [key, group] of [...classes].sort((a, b) => b[1].length - a[1].length).slice(0, 30)) {
    const files = new Set(group.map(row => row.file))
    md.push(`| \`${key}\` | ${group.length} | ${group.reduce((sum, row) => sum + row.lines, 0)} | ${files.size} | ${group.slice(0, 4).map(row => `${basename(row.file)}: ${row.name}`).join('<br>')}${group.length > 4 ? '<br>…' : ''} |`)
  }
  md.push('')
  md.push('## 3. Duplicate candidates (same seam/shape, name-token similarity ≥ 0.55)')
  md.push('')
  md.push('| Similarity | Seam/Shape | Lines | Left | Right |')
  md.push('| --- | --- | --- | --- | --- |')
  for (const pair of duplicatePairs.slice(0, 30)) {
    md.push(`| ${pair.similarity} | \`${pair.key}\` | ${pair.savings} | \`${pair.left.file}:${pair.left.line}\` ${pair.left.name} | \`${pair.right.file}:${pair.right.line}\` ${pair.right.name} |`)
  }
  if (duplicatePairs.length === 0) md.push('| — | — | — | no pair reached the threshold | — |')
  md.push('')
  md.push('### 3b. Assertion-level duplicate candidates (same seam, normalized assertion lines ≥ 0.60)')
  md.push('')
  md.push('Names are not the only way to find one branch written twice. Two tests whose assertions normalize to the same expressions are candidates even when their names differ. Sharing *some* lines is normal (fixtures assert the same shape); the report lists the shared lines so a person can judge.')
  md.push('')
  md.push('| Similarity | Seam | Lines | Left | Right | Shared assertion(s) |')
  md.push('| --- | --- | --- | --- | --- | --- |')
  for (const pair of assertionPairs.slice(0, 25)) {
    md.push(`| ${pair.similarity} | \`${pair.seam}\` | ${pair.savings} | \`${pair.left.file}:${pair.left.line}\` ${pair.left.name} | \`${pair.right.file}:${pair.right.line}\` ${pair.right.name} | ${pair.shared.slice(0, 2).map(expression => `\`${expression}\``).join('<br>')} |`)
  }
  if (assertionPairs.length === 0) md.push('| — | — | — | no pair reached the threshold | — | — |')
  md.push('')
  md.push('## 4. Ordinary-value candidates (no branch/result-shape token in the name)')
  md.push('')
  md.push('| File | Line | Test | Lines | Seam |')
  md.push('| --- | --- | --- | --- | --- |')
  for (const row of ordinary.slice(0, 40)) {
    md.push(`| \`${row.file}\` | ${row.line} | ${row.name} | ${row.lines} | \`${row.seam}\` |`)
  }
  md.push('')
  md.push('## 5. Orphans / apparatus')
  md.push('')
  md.push(`- Tests classified as \`S-APPARATUS\` or \`unknown\`: **${orphan.tests}** (${orphan.lines} test lines). These are candidates for "not a seam test" or "no keyword"; they are not automatically deletable.`)
  md.push(`- Files not named by any bucket step: **${[...bucketStats.keys()].filter(id => id === '(unregistered)').length ? bucketStats.get('(unregistered)').tests : 0}** test(s) across **${[...new Set(rows.filter(row => row.buckets.length === 0).map(row => row.file))].length}** file(s).`)
  md.push('')
  md.push('## 6. Time / resource cost')
  md.push('')
  md.push('| Bucket | Tests | Test lines | Tier | Measured seconds | Peak memory |')
  md.push('| --- | --- | --- | --- | --- | --- |')
  for (const [id, entry] of [...bucketStats].sort((a, b) => b[1].lines - a[1].lines)) {
    const measured = options.timings[id] === undefined ? 'not measured' : `${options.timings[id]}`
    const memory = options.memory[id] === undefined ? 'not measured' : `${options.memory[id]} MB`
    md.push(`| \`${id}\` | ${entry.tests} | ${entry.lines} | ${entry.tier} | ${measured} | ${memory} |`)
  }
  md.push('')
  md.push('Resource cost is ranked third and is not measured here: the suites are child processes whose peak RSS is dominated by jsdom / the booted host / the real distribution, not by the test files. The scanner itself is single-pass and O(files) memory.')
  md.push('')
  md.push('## 7. Maintenance tax of the seam map itself')
  md.push('')
  md.push(`A newcomer now has to learn **12 seams, ${new Set(rows.map(row => row.shape)).size} result-shape words, 57 @risk addresses, 3 generated tables and 4 gates**. The model and gate live in \`ci/\` (not in the apparatus line budget); the pragma is one line beside the check. The report above is the evidence needed before asking a newcomer to pay that tax.`)
  md.push('')
  md.push('## 8. First deletions / merges to review')
  md.push('')
  if (duplicatePairs.length > 0) {
    for (const pair of duplicatePairs.slice(0, 8)) {
      md.push(`- [ ] \`${pair.key}\` (${pair.similarity}): merge \`${basename(pair.left.file)}\` “${pair.left.name}” with \`${basename(pair.right.file)}\` “${pair.right.name}”, or mark one \`role=control\`. Potential saving: ${pair.savings} lines.`)
    }
  } else {
    md.push('- No name-similarity duplicate pair reached 0.55. That is a finding: the duplicates, if any, are in the assertions/inputs, not in the names. The next pass has to read bodies, not names.')
  }
  for (const pair of assertionPairs.slice(0, 8)) {
    md.push(`- [ ] Assertions ${pair.similarity}: \`${basename(pair.left.file)}\` “${pair.left.name}” vs \`${basename(pair.right.file)}\` “${pair.right.name}”. Shared: ${pair.shared.map(expression => `\`${expression}\``).join(', ')}. Potential saving: ${pair.savings} lines.`)
  }
  md.push('')
  md.push('The ordinary-value list is the second cut: a test whose name names no branch or boundary is not automatically useless, but it has to say which existing class it is a second representative of. If it cannot, it is a deletion candidate.')
  md.push('')

  const markdown = `${md.join('\n')}\n`
  if (options.json) console.log(JSON.stringify(summary, null, 2))
  if (options.out !== null) {
    mkdirSync(dirname(options.out), { recursive: true })
    writeFileSync(options.out, markdown, 'utf8')
    console.log(`risk-baseline: wrote ${options.out}`)
  }
  console.log(`risk-baseline: files=${parsed.length} tests=${rows.length} testLines=${totalTestLines} duplicatePairs=${duplicatePairs.length} assertionPairs=${assertionPairs.length} ordinary=${ordinary.length}`)
}

main().catch(error => {
  console.error(`risk-baseline: ${error?.stack ?? error}`)
  process.exitCode = 2
})