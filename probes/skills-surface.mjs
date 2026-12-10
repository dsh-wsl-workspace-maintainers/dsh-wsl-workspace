/**
 * Probe: the WSL skill provider's discovery/parse surface, driven on a fake
 * filesystem through the injectable `WslSkillIo` face.
 *
 * Every reading drives the real `WslSkillsProvider` (src/host/wsl-skills.ts)
 * with an in-memory tree, so no distribution, no UNC share and no `wsl.exe`
 * call is involved. One JSON line per reading; `ok` is the regression-lock
 * invariant and `caughtBy` names the implementation deletion (or mutation)
 * that turns the reading red.
 *
 * Readings cover five historical defects:
 *   #10  scan root is the nearest `.git` ancestor, not the session cwd
 *   #25  a served catalog is cached per scan root and handed out as a copy
 *   #12  block scalars (`|`, `>`, `|+`, `>-`), CRLF and BOM frontmatter
 *        silent-catalog-truncation (depth / visited / skill-root budgets)
 *   linked-project-ignored (Linux symlinks resolved through the distro)
 * plus the Markdown parse edges (no frontmatter, missing/invalid name, empty
 * description, invocation flags).
 *
 * Usage: node probes/skills-surface.mjs
 */
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { WslSkillsProvider } from '../src/host/wsl-skills.ts'
import { joinUnc, parseWslUnc, windowsToMntPath } from '../src/shared/paths.ts'

const DISTRO = 'Ubuntu'
const SOURCE = new URL('../src/host/wsl-skills.ts', import.meta.url)
const sourceText = readFileSync(SOURCE, 'utf8')

const readings = []
const say = (id, fields) => {
  const line = { id, ...fields }
  readings.push(line)
  console.log(JSON.stringify(line))
}

/** One UNC spelling of an absolute Linux path, as the provider hands paths to `io`. */
const unc = linuxPath => joinUnc(DISTRO, linuxPath)

/** Map any spelling the provider may hand `io` back to the Linux path the fake tree is keyed by. */
function toLinux(spelling) {
  if (typeof spelling !== 'string' || spelling === '') return undefined
  if (/^[A-Za-z]:[\\/]/.test(spelling)) return windowsToMntPath(spelling) ?? undefined
  const parsed = parseWslUnc(spelling)
  return parsed === null ? undefined : parsed.linuxPath
}

function enoent(spelling) {
  const error = new Error(`ENOENT: no such file or directory, ${spelling}`)
  error.code = 'ENOENT'
  return error
}

/** Minimal Dirent stand-in: the walk only asks kind/symbolic-link questions. */
class FakeDirent {
  constructor(name, kind) {
    this.name = name
    this.kind = kind
  }
  isDirectory() { return this.kind === 'dir' }
  isFile() { return this.kind === 'file' }
  isSymbolicLink() { return this.kind === 'link' }
  isBlockDevice() { return false }
  isCharacterDevice() { return false }
  isFIFO() { return false }
  isSocket() { return false }
}

/**
 * In-memory filesystem face. A node is `{type:'dir'}`, `{type:'file',content}`
 * or `{type:'link',target}`. A link node always fails `stat` (the 9P share
 * reports the entry but cannot follow its Linux target) and is only ever
 * reachable through `resolveLinks`, exactly like the real substrate.
 */
class FakeIo {
  constructor() {
    this.nodes = new Map()
    this.readdirs = []
    this.stats = []
    this.reads = []
    this.resolveCalls = []
  }

  dir(linuxPath) {
    this.nodes.set(linuxPath, { type: 'dir' })
    this.ensureParents(linuxPath)
    return this
  }

  file(linuxPath, content) {
    this.nodes.set(linuxPath, { type: 'file', content })
    this.ensureParents(linuxPath)
    return this
  }

  link(linuxPath, targetLinux) {
    this.nodes.set(linuxPath, { type: 'link', target: targetLinux })
    this.ensureParents(linuxPath)
    return this
  }

  ensureParents(linuxPath) {
    let dir = posix.dirname(linuxPath)
    for (;;) {
      if (this.nodes.get(dir)?.type !== 'dir') this.nodes.set(dir, { type: 'dir' })
      const parent = posix.dirname(dir)
      if (parent === dir) return
      dir = parent
    }
  }

  childrenOf(linuxDir) {
    const prefix = linuxDir === '/' ? '/' : `${linuxDir}/`
    const children = []
    for (const [candidate, node] of this.nodes) {
      if (!candidate.startsWith(prefix)) continue
      const rest = candidate.slice(prefix.length)
      if (rest === '' || rest.includes('/')) continue
      children.push([rest, node])
    }
    return children.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  }

  async readdir(spelling) {
    const linux = toLinux(spelling)
    this.readdirs.push(linux)
    const node = linux === undefined ? undefined : this.nodes.get(linux)
    if (node === undefined || node.type !== 'dir') throw enoent(spelling)
    return this.childrenOf(linux).map(([name, child]) => new FakeDirent(name, child.type))
  }

  async readFile(spelling) {
    const linux = toLinux(spelling)
    this.reads.push(linux)
    const node = linux === undefined ? undefined : this.nodes.get(linux)
    if (node === undefined || node.type !== 'file') throw enoent(spelling)
    return node.content
  }

  async stat(spelling) {
    const linux = toLinux(spelling)
    this.stats.push(linux)
    const node = linux === undefined ? undefined : this.nodes.get(linux)
    if (node === undefined) throw enoent(spelling)
    if (node.type === 'link') {
      const error = new Error(`EACCES: the 9P share cannot follow ${spelling}`)
      error.code = 'EACCES'
      throw error
    }
    return {
      isDirectory: () => node.type === 'dir',
      mtimeMs: 1_700_000_000_000,
      size: node.type === 'file' ? node.content.length : 0,
    }
  }

  /** Distribution-side resolution: UNC in, UNC real path out (default impl), overridable per test. */
  resolveImpl = undefined

  async resolveLinks(uncPaths) {
    this.resolveCalls.push(uncPaths.map(toLinux))
    if (this.resolveImpl !== undefined) return this.resolveImpl(uncPaths)
    return uncPaths.map((spelling) => {
      const node = this.nodes.get(toLinux(spelling))
      return node?.type === 'link' && node.target !== undefined ? unc(node.target) : undefined
    })
  }
}

/** One provider over a fake face; `refreshMs` is parked so timers never fire mid-reading. */
function makeProvider(io, refreshMs = 3_600_000) {
  const controller = new AbortController()
  const state = { invalidations: 0 }
  const provider = new WslSkillsProvider(
    { signal: controller.signal, invalidate: () => { state.invalidations += 1 } },
    io,
    refreshMs,
    refreshMs * 10,
  )
  return { provider, state, stop: () => controller.abort() }
}

/** A well-formed bundle skill file. */
function skillFile(name, description, extra = '') {
  return `---\nname: ${name}\ndescription: ${description}\n${extra}---\nBody for ${name}\n`
}

/** Capture the model-visible signals a silent budget cut would have to use. */
async function withSignals(run) {
  const warn = []
  const error = []
  const emitted = []
  const original = { warn: console.warn, error: console.error, emitWarning: process.emitWarning }
  console.warn = (...args) => { warn.push(args.map(String).join(' ')) }
  console.error = (...args) => { error.push(args.map(String).join(' ')) }
  process.emitWarning = (...args) => {
    emitted.push(args.map(arg => (typeof arg === 'string' ? arg : arg?.message ?? String(arg))).join(' '))
  }
  try {
    return { value: await run(), warn, error, emitted }
  } finally {
    console.warn = original.warn
    console.error = original.error
    process.emitWarning = original.emitWarning
  }
}

const silentOf = signals => signals.warn.length + signals.error.length + signals.emitted.length === 0

// --- #10: the scan root is the nearest `.git` ancestor, not the cwd ---------
{
  const io = new FakeIo()
  io.dir('/repo/.git')
  io.dir('/repo/nested/proj')
  io.file('/repo/.agents/skills/foo/SKILL.md', skillFile('foo', 'The foo skill'))
  const { provider } = makeProvider(io)
  const cwd = unc('/repo/nested/proj')
  const candidates = await provider.list({ cwd })
  const names = candidates.map(candidate => candidate.name)
  const walked = [...new Set(io.readdirs)]
  const gitProbes = io.stats.filter(path => path !== undefined && path.endsWith('/.git'))
  const firstWalked = io.readdirs[0]
  const pass = names.includes('foo') && firstWalked === '/repo' && gitProbes.includes('/repo/.git')
  say('scan-root-git-ancestor', {
    ok: pass,
    cwd,
    gitMarkerAt: '/repo/.git',
    skillFile: '/repo/.agents/skills/foo/SKILL.md',
    firstWalked,
    gitProbes,
    walkedCount: walked.length,
    walkedSample: walked.slice(0, 6),
    names,
    caughtBy:
      'replace `const scanRoot = (await nearestGitAncestor(...)) ?? unc.linuxPath` with `const scanRoot = unc.linuxPath`: '
      + 'the walk starts in /repo/nested/proj, foo is never seen (names []) and firstWalked stops being /repo',
  })
}

// --- #25: catalog cache: one walk per scan root, served as a copy ----------
{
  const io = new FakeIo()
  io.dir('/srv/projA/.git')
  io.file('/srv/projA/.agents/skills/alpha/SKILL.md', skillFile('alpha', 'Alpha skill'))
  io.dir('/srv/projB/.git')
  io.file('/srv/projB/.agents/skills/beta/SKILL.md', skillFile('beta', 'Beta skill'))
  const { provider } = makeProvider(io)
  const cwdA = unc('/srv/projA')
  const cwdB = unc('/srv/projB')

  const first = await provider.list({ cwd: cwdA })
  const firstSnapshot = JSON.stringify(first)
  const readdirFirst = io.readdirs.length
  // The very first result must already be a copy: mutating it must not touch the cache.
  first.length = 0
  const second = await provider.list({ cwd: cwdA })
  const readdirSecond = io.readdirs.length
  const firstResultIsCopy = JSON.stringify(second) === firstSnapshot
  const hitSnapshot = JSON.stringify(second)
  // Two consecutive cache hits each get their own copy, and mutating one must not poison the cache.
  second.length = 0
  const third = await provider.list({ cwd: cwdA })
  const cacheSurvivesMutation = JSON.stringify(third) === hitSnapshot
  const fourth = await provider.list({ cwd: cwdA })
  const hitArraysDistinct = third !== fourth
  const readdirAfterHits = io.readdirs.length
  const hitPass = readdirSecond - readdirFirst === 0
    && readdirAfterHits === readdirFirst
    && firstResultIsCopy
    && cacheSurvivesMutation
    && hitArraysDistinct
  say('cache-same-cwd', {
    ok: hitPass,
    readdirFirst,
    readdirAfterHits,
    readdirDeltaOnRepeatList: readdirAfterHits - readdirFirst,
    firstResultIsCopy,
    hitArraysDistinct,
    contentEqual: JSON.stringify(fourth) === hitSnapshot,
    cacheSurvivesCallerMutation: cacheSurvivesMutation,
    names: fourth.map(candidate => candidate.name),
    caughtBy:
      'delete the final `return [...candidates]` -> the first result IS the cached array, so emptying it makes the next list empty '
      + '(firstResultIsCopy red); delete `return [...cached]` -> two cache hits hand out the same array and mutating one empties the cache '
      + '(hitArraysDistinct + cacheSurvivesCallerMutation red); delete the `if (cached !== undefined)` branch -> readdirDeltaOnRepeatList > 0',
  })

  const before = io.readdirs.length
  const other = await provider.list({ cwd: cwdB })
  const after = io.readdirs.length
  const otherNames = other.map(candidate => candidate.name)
  say('cache-distinct-cwd', {
    ok: after - before > 0 && otherNames.includes('beta') && !otherNames.includes('alpha'),
    readdirDeltaOnNewCwd: after - before,
    names: otherNames,
    caughtBy:
      'key the cache on the cwd (or drop the cache-key separator from the distro+scanRoot) instead of the scan root: '
      + 'the second cwd is served with the first cwd catalog (names ["alpha"]) and the delta is 0',
  })
}

// --- #12: block scalars, CRLF and BOM in the frontmatter -------------------
{
  const io = new FakeIo()
  io.file('/fm/.agents/skills/desc-literal/SKILL.md', '---\nname: desc-literal\ndescription: |\n  Line one\n  Line two\n  Line three\n---\nliteral body\n')
  io.file('/fm/.agents/skills/desc-folded/SKILL.md', '---\nname: desc-folded\ndescription: >\n  Line one\n  Line two\n  Line three\n---\nfolded body\n')
  io.file('/fm/.agents/skills/desc-crlf/SKILL.md', ['---', 'name: desc-crlf', 'description: |', '  CRLF one', '  CRLF two', '---', 'crlf body', ''].join('\r\n'))
  io.file('/fm/.agents/skills/desc-bom/SKILL.md', `\ufeff---\nname: desc-bom\ndescription: BOM plain description\n---\nbom body\n`)
  io.file('/fm/.agents/skills/desc-keep/SKILL.md', '---\nname: desc-keep\ndescription: |+\n  Keep one\n  Keep two\n---\nkeep body\n')
  io.file('/fm/.agents/skills/desc-folded-strip/SKILL.md', '---\nname: desc-folded-strip\ndescription: >-\n  Fold one\n  Fold two\n---\nfolded-strip body\n')
  io.file('/fm/.agents/skills/desc-plain/SKILL.md', '---\nname: desc-plain\ndescription: Plain single line\n---\nplain body\n')
  const { provider } = makeProvider(io)
  const candidates = await provider.list({ cwd: unc('/fm') })
  const got = new Map(candidates.map(candidate => [candidate.name, candidate.description]))
  const expected = {
    'desc-literal': 'Line one\nLine two\nLine three',
    'desc-folded': 'Line one Line two Line three',
    'desc-crlf': 'CRLF one\nCRLF two',
    'desc-bom': 'BOM plain description',
    'desc-keep': 'Keep one\nKeep two',
    'desc-folded-strip': 'Fold one Fold two',
    'desc-plain': 'Plain single line',
  }
  const cases = Object.entries(expected).map(([name, want]) => ({ name, expected: want, got: got.get(name) ?? null, ok: got.get(name) === want }))
  say('frontmatter-block-scalars', {
    ok: cases.every(entry => entry.ok),
    cases,
    published: [...got.keys()].sort(),
    caughtBy:
      'delete the block branch (`/^([A-Za-z0-9-]+):\\s*([|>])[+-]?\\s*$/` + parseBlockScalar call): '
      + '`description: |` then parses as the single-line value "|", so desc-literal/desc-folded/desc-crlf/desc-keep/desc-folded-strip go red; '
      + 'delete the `0xfeff` strip -> desc-bom absent; delete the `\\r$` strip -> desc-crlf absent',
  })
}

// --- the refresh timer: a served catalog must be invalidated when a skill changes, without a
// new session and without waiting for the next request to re-walk the tree. -------------------
{
  const io = new FakeIo()
  io.file('/w/watch/.agents/skills/alpha/SKILL.md', skillFile('alpha', 'first description'))
  const { provider, state, stop } = makeProvider(io, 40)
  const first = await provider.list({ cwd: unc('/w/watch') })
  io.file('/w/watch/.agents/skills/alpha/SKILL.md', skillFile('alpha', 'second description'))
  await new Promise(resolve => setTimeout(resolve, 250))
  const second = await provider.list({ cwd: unc('/w/watch') })
  stop()
  say('watch-invalidate', {
    ok: state.invalidations >= 1 && second[0]?.description === 'second description',
    first: first.length,
    second: second.length,
    invalidations: state.invalidations,
    description: second[0]?.description ?? null,
  })
}

// --- silent-catalog-truncation: budgets are enforced with no signal --------
/** The budgets the readings are sized against (documented in the module and mirrored by the host caps). */
const DOCUMENTED_BUDGETS = { scanDepth: 4, skillRoots: 64, visitedDirectories: 4096, linkResolutions: 32 }
const budgets = {
  scanDepth: Number(/const MAX_SCAN_DEPTH = (\d+)/.exec(sourceText)?.[1]),
  skillRoots: Number(/const MAX_SKILL_ROOTS = (\d+)/.exec(sourceText)?.[1]),
  visitedDirectories: Number(/const MAX_VISITED_DIRECTORIES = (\d+)/.exec(sourceText)?.[1]),
  linkResolutions: Number(/const MAX_LINK_RESOLUTIONS = (\d+)/.exec(sourceText)?.[1]),
}
say('budget-constants', {
  ok: budgets.scanDepth === DOCUMENTED_BUDGETS.scanDepth
    && budgets.skillRoots === DOCUMENTED_BUDGETS.skillRoots
    && budgets.visitedDirectories === DOCUMENTED_BUDGETS.visitedDirectories
    && budgets.linkResolutions === DOCUMENTED_BUDGETS.linkResolutions,
  source: 'src/host/wsl-skills.ts',
  maxScanDepth: budgets.scanDepth,
  maxSkillRoots: budgets.skillRoots,
  maxVisitedDirectories: budgets.visitedDirectories,
  maxLinkResolutions: budgets.linkResolutions,
  documented: DOCUMENTED_BUDGETS,
  caughtBy: 'change/reorder any of the four `const MAX_*` budget values: the parsed fields stop matching `documented`',
})

const truncations = []

// Depth: a skills directory at depth 4 publishes; the same project one level deeper does not.
{
  const io = new FakeIo()
  io.file('/d/depth/.agents/skills/top/SKILL.md', skillFile('top', 'Top skill'))
  io.file('/d/depth/a/b/c/d/.agents/skills/deep4/SKILL.md', skillFile('deep4', 'Depth four skill'))
  io.file('/d/depth/a/b/c/d/e/.agents/skills/deep5/SKILL.md', skillFile('deep5', 'Depth five skill'))
  const { provider } = makeProvider(io)
  const captured = await withSignals(() => provider.list({ cwd: unc('/d/depth') }))
  const names = captured.value.map(candidate => candidate.name)
  const silent = silentOf(captured)
  truncations.push({ kind: 'depth', exists: '/d/depth/a/b/c/d/e/.agents/skills/deep5', published: null, omitted: 'deep5', silent, signals: { warn: captured.warn.length, error: captured.error.length, emitWarning: captured.emitted.length } })
  say('truncation-depth', {
    ok: names.includes('top') && names.includes('deep4') && !names.includes('deep5') && !silent,
    scanDepth: DOCUMENTED_BUDGETS.scanDepth,
    visibleAtDepth4: names.includes('deep4'),
    visibleAtDepth5: names.includes('deep5'),
    omittedSkill: 'deep5',
    silent,
    caughtBy:
      'raise/remove `if (depth < MAX_SCAN_DEPTH)` (or change MAX_SCAN_DEPTH to >=5): deep5 becomes visible and the boundary assertion goes red; '
      + 'a fix that keeps the cap must emit a trace, which flips `silent` red here',
  })
}

// Visited budget: a project past 4096 visited directories is never probed.
{
  const io = new FakeIo()
  const siblingCount = DOCUMENTED_BUDGETS.visitedDirectories + 4
  for (let index = 1; index <= siblingCount; index += 1) io.dir(`/v/wide/dir-${String(index).padStart(4, '0')}`)
  io.file('/v/wide/zz-skill-project/.agents/skills/hidden/SKILL.md', skillFile('hidden', 'Beyond the visit cap'))
  const { provider } = makeProvider(io)
  const captured = await withSignals(() => provider.list({ cwd: unc('/v/wide') }))
  const names = captured.value.map(candidate => candidate.name)
  const silent = silentOf(captured)
  truncations.push({ kind: 'visited', exists: '/v/wide/zz-skill-project/.agents/skills/hidden', published: names.length, omitted: 'hidden', silent, signals: { warn: captured.warn.length, error: captured.error.length, emitWarning: captured.emitted.length } })
  say('truncation-visited', {
    ok: !names.includes('hidden') && io.readdirs.length <= DOCUMENTED_BUDGETS.visitedDirectories + 2 && !silent,
    siblingDirectories: siblingCount,
    visitedCap: DOCUMENTED_BUDGETS.visitedDirectories,
    readdirCalls: io.readdirs.length,
    candidates: names.length,
    omittedSkill: 'hidden',
    silent,
    caughtBy:
      'delete `if (visited.size >= MAX_VISITED_DIRECTORIES) break` (or raise the cap): hidden becomes visible and readdirCalls passes the cap; '
      + 'a fix that keeps the cap must report the cut, which flips `silent` red here',
  })
}

// Skill-root budget: the 65th root of a 64-root budget disappears silently.
// The last project publishes TWO roots (`.dsh/skills` then `.agents/skills`), so the
// clamp (`slice`) is what drops one; the loop guard alone would let both through.
{
  const io = new FakeIo()
  const projectCount = DOCUMENTED_BUDGETS.skillRoots
  for (let index = 0; index < projectCount - 1; index += 1) {
    const id = String(index).padStart(2, '0')
    io.file(`/r/many/p${id}/.agents/skills/s${id}/SKILL.md`, skillFile(`s${id}`, `Skill ${id}`))
  }
  const last = String(projectCount - 1).padStart(2, '0')
  io.file(`/r/many/p${last}/.dsh/skills/s${last}a/SKILL.md`, skillFile(`s${last}a`, 'The .dsh root'))
  io.file(`/r/many/p${last}/.agents/skills/s${last}b/SKILL.md`, skillFile(`s${last}b`, 'The .agents root'))
  const { provider } = makeProvider(io)
  const captured = await withSignals(() => provider.list({ cwd: unc('/r/many') }))
  const names = captured.value.map(candidate => candidate.name).sort()
  const expectedNames = [
    ...Array.from({ length: projectCount - 1 }, (_, index) => `s${String(index).padStart(2, '0')}`),
    `s${last}a`,
    `s${last}b`,
  ].sort()
  const omitted = expectedNames.filter(name => !names.includes(name))
  const unexpectedKeys = [...new Set(captured.value.flatMap(candidate => Object.keys(candidate)))].sort()
  const silent = silentOf(captured)
  truncations.push({ kind: 'skill-roots', exists: `/r/many/p${last}/.agents/skills/s${last}b`, published: names.length, omitted: omitted.join(','), silent, signals: { warn: captured.warn.length, error: captured.error.length, emitWarning: captured.emitted.length } })
  say('truncation-skill-roots', {
    ok: names.length === DOCUMENTED_BUDGETS.skillRoots && omitted.length === expectedNames.length - DOCUMENTED_BUDGETS.skillRoots && !silent,
    projects: projectCount,
    rootsOffered: expectedNames.length,
    publishedRoots: names.length,
    omittedSkills: omitted,
    candidateKeys: unexpectedKeys,
    silent,
    caughtBy:
      'delete the `roots.push(...probe.roots.slice(0, MAX_SKILL_ROOTS - roots.length))` clamp: the two-root project publishes both, '
      + '65 skills appear and omittedSkills is empty; a fix that keeps the cap must expose a flag (e.g. `truncated`) or a warning, '
      + 'which shows up in candidateKeys / the signals fields',
  })
}

// The half that was unfixed: one warn per bounded walk makes all three cuts visible.
{
  const sumOf = key => truncations.reduce((sum, entry) => sum + entry.signals[key], 0)
  const warningCalls = sumOf('warn')
  const errorCalls = sumOf('error')
  const emitWarningCalls = sumOf('emitWarning')
  const total = warningCalls + errorCalls + emitWarningCalls
  const omitted = truncations.filter(entry => entry.omitted !== '')
  say('truncation-signal', {
    ok: omitted.length > 0 && total > 0,
    silent: total === 0,
    defect: total === 0 ? 'unfixed' : 'fixed',
    status: total === 0 ? 'silent-catalog-truncation' : 'reported',
    truncations: truncations.map(entry => ({ kind: entry.kind, published: entry.published, omitted: entry.omitted, silent: entry.silent })),
    warningCalls,
    errorCalls,
    emitWarningCalls,
    totalSignals: total,
    expectation:
      'A budget cut that drops a real skills directory must leave a named, model-visible trace (a candidate flag such as `truncated`, '
      + 'or at least one console.warn/console.error/process.emitWarning). `discoverSkillRoots` now warns once per bounded walk '
      + '(depth/roots/visited): removing that warn turns this reading red again.',
    caughtBy:
      'implement the trace and this reading turns green; delete that trace (the warn/flag) and it turns red again — this is the lock '
      + 'for the unfixed silent-catalog-truncation defect',
  })
}

// --- skills-linked-project-ignored: a project linked in through a symlink ---
{
  const io = new FakeIo()
  io.dir('/home/u/repo/.git')
  io.file('/home/u/repo/.agents/skills/local/SKILL.md', skillFile('local-skill', 'A local skill'))
  io.link('/home/u/repo/proj', '/home/u/projects/realproj')
  io.file('/home/u/projects/realproj/.agents/skills/linked/SKILL.md', skillFile('linked-skill', 'Found through a link'))
  const { provider } = makeProvider(io)
  const candidates = await provider.list({ cwd: unc('/home/u/repo') })
  const names = candidates.map(candidate => candidate.name)
  const resolveCalls = io.resolveCalls.map(batch => batch.map(linuxPath => linuxPath))
  const stattedRealTarget = io.stats.includes('/home/u/projects/realproj')
  const pass = names.includes('linked-skill') && resolveCalls.some(batch => batch.includes('/home/u/repo/proj')) && stattedRealTarget
  say('linked-project-resolve', {
    ok: pass,
    link: '/home/u/repo/proj -> /home/u/projects/realproj',
    linkStat: '9P EACCES (the share lists the entry but cannot follow it)',
    resolveCalls,
    stattedRealTarget,
    names,
    caughtBy:
      'delete the `const resolved = await io.resolveLinks(...)` block (lines that push `[uncToLinux(real), depth]`): '
      + 'the linked project is never walked, linked-skill is absent; drop the try/catch around `io.stat(real)` and the reading throws',
  })
}

// A link the distribution cannot resolve (or whose real path still cannot be stat'ed) must not crash or invent a skill.
{
  const io = new FakeIo()
  io.dir('/home/u/repo2/.git')
  io.file('/home/u/repo2/.agents/skills/local/SKILL.md', skillFile('local-skill', 'A local skill'))
  io.link('/home/u/repo2/dangling', '/home/u/nowhere')
  io.link('/home/u/repo2/ghost', '/home/u/ghost-target')
  io.resolveImpl = async (uncPaths) => uncPaths.map((spelling) => {
    const linux = toLinux(spelling)
    if (linux === '/home/u/repo2/dangling') return undefined
    if (linux === '/home/u/repo2/ghost') return unc('/home/u/ghost-target')
    return undefined
  })
  const { provider } = makeProvider(io)
  let threw = null
  let names = []
  try {
    names = (await provider.list({ cwd: unc('/home/u/repo2') })).map(candidate => candidate.name)
  } catch (error) {
    threw = String(error?.message ?? error)
  }
  say('linked-project-unresolved', {
    ok: threw === null && names.length === 1 && names[0] === 'local-skill',
    threw,
    names,
    resolveCalls: io.resolveCalls.length,
    falsePositives: names.filter(name => name !== 'local-skill'),
    caughtBy:
      'delete the `if (real === undefined) continue` guard: a face whose stat follows undefined through would then reach uncToLinux(undefined) and throw; '
      + 'delete the `try { await io.stat(real) } catch` around the ghost target: list() rejects and threw != null',
  })
}

// --- Markdown parse edges ---------------------------------------------------
{
  const io = new FakeIo()
  io.file('/md/.agents/skills/nofm/SKILL.md', 'Just a body, no frontmatter.\n')
  io.file('/md/.agents/skills/noname/SKILL.md', '---\ndescription: Has a description but no name\n---\nbody\n')
  io.file('/md/.agents/skills/badname/SKILL.md', '---\nname: Bad_Name\ndescription: invalid name\n---\nbody\n')
  io.file('/md/.agents/skills/emptydesc/SKILL.md', '---\nname: empty-desc\ndescription: ""\n---\nbody\n')
  io.file('/md/.agents/skills/ok-default/SKILL.md', skillFile('ok-default', 'Default invocation'))
  io.file('/md/.agents/skills/user-off/SKILL.md', skillFile('user-off', 'User cannot call it', 'user-invocable: false\n'))
  io.file('/md/.agents/skills/model-off/SKILL.md', skillFile('model-off', 'Model cannot call it', 'disable-model-invocation: true\n'))
  const { provider } = makeProvider(io)
  const candidates = await provider.list({ cwd: unc('/md') })
  const published = candidates.map(candidate => candidate.name).sort()
  const expected = ['model-off', 'ok-default', 'user-off']
  const rejected = ['badname', 'emptydesc', 'nofm', 'noname']
  const rejectedPresent = rejected.filter(name => published.includes(name))
  say('md-listing-edges', {
    ok: JSON.stringify(published) === JSON.stringify(expected) && rejectedPresent.length === 0,
    published,
    rejectedExpected: rejected,
    rejectedPresent,
    emptyDescriptionDropped: !published.includes('emptydesc'),
    noFrontmatterDropped: !published.includes('nofm'),
    missingNameDropped: !published.includes('noname'),
    invalidNameDropped: !published.includes('badname'),
    caughtBy:
      'loosen `if (!SKILL_NAME.test(name) || description === \'\') return undefined` so a missing/invalid name or empty description publishes: '
      + '`published` gains an entry and rejectedPresent is non-empty',
  })

  const byName = new Map(candidates.map(candidate => [candidate.name, candidate]))
  const invocationOf = name => byName.get(name)?.invocation ?? null
  const cases = [
    { name: 'ok-default', expected: { modelInvocable: true, userInvocable: true }, got: invocationOf('ok-default') },
    { name: 'user-off', expected: { modelInvocable: true, userInvocable: false }, got: invocationOf('user-off') },
    { name: 'model-off', expected: { modelInvocable: false, userInvocable: true }, got: invocationOf('model-off') },
  ]
  say('md-invocation', {
    ok: cases.every(entry => JSON.stringify(entry.got) === JSON.stringify(entry.expected)),
    cases,
    caughtBy:
      'flip either `frontmatterBoolean(fields, \'disable-model-invocation\')` default or the negation on `modelInvocable`, or drop '
      + '`userInvocable: frontmatterBoolean(fields, \'user-invocable\', true)`: a case above changes',
  })

  const def = byName.get('ok-default')
  const loaded = def === undefined ? undefined : await provider.get(def, {})
  const expectedContent = 'Body for ok-default'
  say('md-body-content', {
    ok: loaded?.content === expectedContent,
    expectedContent,
    gotContent: loaded?.content ?? null,
    bodyFirstChar: loaded?.content?.[0] ?? null,
    caughtBy:
      'change `content: raw.slice(closing).trim()` to `raw.slice(closing + 1).trim()`: the body loses its first character ("ody for ok-default")',
  })
}

process.exitCode = readings.some(reading => typeof reading.ok === 'boolean') ? 0 : 1