import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { WslSkillsProvider, type WslSkillIo } from '../src/host/wsl-skills.ts'

const home = '/home/fixture'
const workspace = home + '/repro-ws-root'
const unc = (linux: string) => '\\\\wsl.localhost\\Ubuntu' + linux.replaceAll('/', '\\')
const md = (name: string, description: string, extra = '') =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\nBody of ${name}.\n`
const folder = 'proj/.dsh/skills'
const brainstorming = md('brainstorming', 'Structured brainstorming')
const projectSkill = 'proj-a/.dsh/skills/brainstorming/SKILL.md'

// Index the same entries by absolute Linux path and by parent. Listing a link
// may follow it, but reading through a linked ancestor must not magically work.
interface Entry {
  directory: boolean
  children: Map<string, Entry>
  content: string
  symlink?: boolean
  target?: string
}
interface Options {
  follow?: boolean
  fallback?: boolean
  nonDirStat?: boolean
  poll?: number
  discovery?: number
  observe?: (op: string) => void
  beforeList?: () => Promise<void>
  warnings?: boolean
}
function stamp(content: string) {
  let hash = 7
  for (let i = 0; i < content.length; i++) hash = (hash * 31 + content.charCodeAt(i)) % 1_000_000_007
  return { mtimeMs: hash, size: content.length }
}
function fixture(t: TestContext, options: Options = {}) {
  const absolute = (path: string) => path.startsWith('/') ? path : path ? workspace + '/' + path : workspace
  const entries = new Map<string, Entry>()
  function put(path: string, props: Partial<Entry> = {}): Entry {
    const key = absolute(path)
    const entry: Entry = { directory: true, content: '', children: new Map(), ...props }
    if (key !== '/') {
      const slash = key.lastIndexOf('/')
      const parent = key.slice(0, slash) || '/'
      const dir = entries.get(parent) ?? put(parent)
      dir.children.set(key.slice(slash + 1), entry)
    }
    entries.set(key, entry)
    return entry
  }
  put('/')
  const dir = (path: string) => entries.get(absolute(path)) ?? put(path)
  const file = (path: string, content: string) => put(path, { directory: false, content })
  const link = (path: string, target: string) => put(path, { symlink: true, target: absolute(target) })
  function linuxOf(path: string) {
    const match = /^\/\/wsl\.localhost\/[^/]+(\/.*)?$/.exec(path.replaceAll('\\', '/'))
    return match ? match[1] ?? '/' : undefined
  }
  // The share can expose a directory entry flagged as a link with no target.
  // The distribution resolver always needs a concrete target.
  function lookup(path: string, follow = false, distribution = false) {
    let key = linuxOf(path)
    for (let i = 0; i < 40 && key !== undefined; i++) {
      const node = entries.get(key)
      if (!node) return
      if (!follow || !node.symlink || (!node.target && !distribution)) return { node, key }
      key = node.target
    }
  }
  const calls = { reads: 0, lists: 0, resolutions: 0, paths: 0, invalidations: 0 }
  const io: WslSkillIo = {
    async readdir(path) {
      calls.reads++
      calls.lists++
      if (options.beforeList) await options.beforeList()
      const raw = lookup(path)?.node
      if (!raw?.directory) throw Error(`ENOENT: ${path}`)
      const listed = raw.symlink ? options.follow && lookup(path, true)?.node : raw
      if (!listed) throw Error(`ENOENT (9P cannot follow): ${path}`)
      return [...listed.children].map(([name, child]) => ({
        name, parentPath: path, path,
        isDirectory: () => child.directory && !child.symlink,
        isFile: () => !child.directory, isSymbolicLink: () => !!child.symlink,
        isBlockDevice: () => false, isCharacterDevice: () => false, isFIFO: () => false, isSocket: () => false,
      }))
    },
    async readFile(path) {
      calls.reads++
      const node = lookup(path)?.node
      if (!node || node.directory) throw Error(`ENOENT: ${path}`)
      return node.content
    },
    async stat(path) {
      calls.reads++
      const raw = lookup(path)?.node
      if (!raw || (raw.symlink && !options.follow && !options.nonDirStat)) throw Error(`ENOENT (9P cannot follow): ${path}`)
      const node = lookup(path, options.follow)?.node
      if (!node) throw Error(`ENOENT: ${path}`)
      return { isDirectory: () => node.directory && (!raw.symlink || !!options.follow), ...stamp(node.content) }
    },
  }
  if (options.fallback) io.resolveLinks = async paths => {
    calls.resolutions++
    calls.paths += paths.length
    return paths.map(path => {
      const real = lookup(path, true, true)
      return real && unc(real.key)
    })
  }
  // Keep guest metadata independent of foreground share calls, including when stopped mid-walk.
  if (options.observe) io.observe = async () => async (op, path) => {
    options.observe!(op)
    const entry = entries.get(path)
    if (!entry) return ['missing']
    if (op === 'list') {
      if (!entry.directory) return ['missing']
      const children = [...entry.children].map(([name, child]) =>
        (child.symlink ? 'l' : child.directory ? 'd' : 'f') + name)
      return ['directory', ...children]
    }
    if (entry.directory) return ['directory']
    const { mtimeMs, size } = stamp(entry.content)
    return ['file', new Date(mtimeMs).toISOString() + '|' + size]
  }
  const life = new AbortController()
  t.after(() => life.abort())
  const warnings: string[] = []
  const provider = new WslSkillsProvider({
    signal: life.signal, invalidate: () => { calls.invalidations++ },
    ...(options.warnings && { warn: (message: string) => warnings.push(message) }),
  }, io, options.poll, options.discovery)
  const list = (cwd = unc(workspace)) => provider.list({ cwd })
  const names = async (cwd?: string) => (await list(cwd)).map(skill => skill.name)
  async function afterPoll(ms: number, expected: number, reason?: string) {
    await delay(ms)
    assert.equal(calls.invalidations, expected, reason)
  }
  return { provider, calls, warnings, life, dir, file, link, list, names, afterPoll }
}

const drive = 'D:\\ProgramData\\dsh-wsl-workspace'
test('returns nothing for non-WSL cwds', async t => {
  const { provider } = fixture(t)
  for (const cwd of [undefined, drive, '/home/fixture/proj']) assert.deepEqual(await provider.list({ cwd }), [])
})
test('an unregistered drive folder is never walked through the distribution', async t => {
  const f = fixture(t)
  assert.deepEqual(await f.list(drive), [])
  assert.equal(f.calls.lists, 0, `the provider made ${f.calls.lists} listing calls into a plain Windows folder`)
})
test('discovers nested project skills under a WSL workspace root', async t => {
  const f = fixture(t)
  f.file(projectSkill, brainstorming)
  f.file('proj-a/.dsh/skills/systematic-debugging/SKILL.md', md('systematic-debugging', 'Systematic debugging walkthrough'))
  f.file('proj-b/.agents/skills/writing-plans.md', md('writing-plans', 'Plan writing', 'whenToUse: When a task needs a plan\n'))
  const skills = await f.list()
  assert.deepEqual(skills.map(s => s.name).sort(), ['brainstorming', 'systematic-debugging', 'writing-plans'])
  const brain = skills.find(s => s.name === 'brainstorming')
  assert.ok(brain !== undefined)
  assert.equal(brain.source, 'project-dsh')
  assert.equal(brain.rank, 100)
  assert.equal(brain.provider, 'wsl-workspace')
  assert.equal(brain.locator.path, unc(workspace + '/proj-a/.dsh/skills/brainstorming/SKILL.md'))
  assert.equal(brain.locator.directory, unc(workspace + '/proj-a/.dsh/skills/brainstorming'))
  const plans = skills.find(s => s.name === 'writing-plans')
  assert.ok(plans !== undefined)
  assert.equal(plans.source, 'project-agents')
  assert.equal(plans.rank, 200)
  assert.equal(plans.whenToUse, 'When a task needs a plan')
})

for (const [title, file, text, body, name, description] of [
  ['get() returns the parsed body', 'brainstorming/SKILL.md', brainstorming, 'Body of brainstorming.', 'brainstorming'],
  ["get() keeps the body's first character when it starts right after the delimiter", 'tight/SKILL.md',
    '---\nname: tight\ndescription: Body starts immediately\n---\nBody starts immediately.\nSecond line.\n',
    'Body starts immediately.\nSecond line.'],
  ['get() keeps the whole body of a CRLF skill with no blank line after the delimiter', 'crlf/SKILL.md',
    '---\r\nname: crlf\r\ndescription: CRLF tight body\r\n---\r\nCRLF body first line.\r\n', 'CRLF body first line.'],
  ['parses a skill saved with a UTF-8 BOM', 'bom.md',
    '\uFEFF---\nname: bom\ndescription: Saved with a BOM\n---\nBody after the BOM.\n',
    'Body after the BOM.', 'bom', 'Saved with a BOM'],
  ['parses a BOM skill whose body follows the delimiter directly', 'bom-tight/SKILL.md',
    '\uFEFF---\r\nname: bom-tight\r\ndescription: BOM and a tight body\r\n---\r\nBOM body first character.\r\n',
    'BOM body first character.'],
] as const) test(title, async t => {
  const f = fixture(t)
  f.file('proj-a/.dsh/skills/' + file, text)
  const [candidate] = await f.list()
  assert.ok(candidate !== undefined)
  if (description) {
    assert.equal(candidate.name, name)
    assert.equal(candidate.description, description)
  }
  const definition = await f.provider.get(candidate, { cwd: unc(workspace) })
  assert.equal(definition?.content, body)
  if (name && !description) assert.equal(definition?.name, name)
})

test('skips pruned heavy directories and dot-directories while walking', async t => {
  const f = fixture(t)
  f.file('proj/node_modules/pkg/.dsh/skills/hidden.md', md('hidden', 'Must not appear'))
  f.file('.hidden-zone/.dsh/skills/dot.md', md('dot', 'Must not appear either'))
  f.file('.dsh/skills/root-skill.md', md('root-skill', 'At the workspace root'))
  assert.deepEqual(await f.names(), ['root-skill'])
})
test('skips files without valid frontmatter and ignores unknown fields', async t => {
  const f = fixture(t)
  f.file(folder + '/ok.md', '---\nname: ok\ndescription: Fine skill\nmetadata: { x: 1 }\n'
    + 'user-invocable: false\ndisable-model-invocation: true\n---\n\nOK body.\n')
  f.file(folder + '/bad.md', 'no frontmatter at all')
  f.file(folder + '/noname.md', '---\ndescription: Missing name\n---\n\nNope.\n')
  const skills = await f.list()
  assert.deepEqual(skills.map(s => s.name), ['ok'])
  assert.deepEqual(skills[0]?.invocation, { modelInvocable: false, userInvocable: false })
})
test('respects deep-nesting bounds and skill-root budget', async t => {
  const f = fixture(t)
  f.file('p1/p2/p3/p4/deep/.dsh/skills/x.md', md('x', 'Too deep'))
  f.file(folder + '/shallow.md', md('shallow', 'In bounds'))
  assert.deepEqual(await f.names(), ['shallow'])
})
const enclosing = home + '/ws'
test('serves the enclosing project when the cwd sits deeper than the project root', async t => {
  const f = fixture(t)
  f.dir(enclosing + '/.git')
  f.file(enclosing + '/.dsh/skills/workspace-skill.md', md('workspace-skill', 'At the project root'))
  f.file(enclosing + '/proj-a/.dsh/skills/nested-skill.md', md('nested-skill', 'Nested below the project root'))
  assert.deepEqual((await f.names(unc(enclosing + '/proj-a/src'))).sort(), ['nested-skill', 'workspace-skill'])
})
test('does not leak skills above the nearest .git ancestor', async t => {
  const f = fixture(t)
  f.file(enclosing + '/.dsh/skills/outer.md', md('outer', 'Above the project root'))
  f.dir(enclosing + '/proj-a/.git')
  f.file(enclosing + '/proj-a/.dsh/skills/inner.md', md('inner', 'Inside the project root'))
  assert.deepEqual(await f.names(unc(enclosing + '/proj-a/src')), ['inner'])
})

test('serves a completed lookup from cache until its watcher invalidates it', async t => {
  const f = fixture(t, { poll: 10 })
  f.file(projectSkill, brainstorming)
  const first = await f.list()
  const reads = f.calls.lists
  assert.equal(first.length, 1)
  assert.ok(reads > 0)
  const second = await f.list()
  assert.equal(f.calls.lists, reads)
  assert.deepEqual(second.map(s => s.name), ['brainstorming'])
  second.push({ ...second[0]!, name: 'poison' })
  assert.deepEqual(await f.names(), ['brainstorming'])
  assert.equal(f.calls.lists, reads)
  f.file('proj-a/.dsh/skills/late.md', md('late', 'Added after caching'))
  await f.afterPoll(60, 1)
  const after = await f.names()
  assert.ok(f.calls.lists > reads)
  assert.deepEqual(after.sort(), ['brainstorming', 'late'])
})
test('get() re-reads the body instead of serving a cached one', async t => {
  const f = fixture(t)
  f.file(projectSkill, brainstorming)
  const [candidate] = await f.list()
  assert.ok(candidate !== undefined)
  const read = () => f.provider.get(candidate, { cwd: unc(workspace) })
  assert.equal((await read())?.content, 'Body of brainstorming.')
  f.file(projectSkill, '---\nname: brainstorming\ndescription: Structured brainstorming\n---\n\nRewritten body.\n')
  assert.equal((await read())?.content, 'Rewritten body.')
})

const realSkill = 'real-project/.dsh/skills/brainstorming/SKILL.md'
test('prunes unresolvable directory symlinks without failing the scan', async t => {
  const f = fixture(t)
  f.file(realSkill, brainstorming)
  f.dir('linked-project').symlink = true
  f.file('dangling', '').symlink = true
  assert.deepEqual(await f.names(), ['brainstorming'])
})
function resolvedProject(t: TestContext, fallback: boolean) {
  const f = fixture(t, { follow: true, fallback })
  f.file(realSkill, brainstorming)
  f.link('linked-project', 'real-project')
  return f
}
test('publishes aliased skill files once when the substrate resolves symlinks', async t => {
  assert.deepEqual(await resolvedProject(t, false).names(), ['brainstorming'])
})
test('bounds symlink hops by the depth budget on resolving substrates', async t => {
  const f = fixture(t, { follow: true })
  f.dir('p1/p2/p3/p4/p5').symlink = true
  assert.deepEqual(await f.list(), [])
})
const target = '/srv/projects/linked-project'
function linkedProject(t: TestContext, description: string, nonDirStat = false) {
  const f = fixture(t, { fallback: true, nonDirStat })
  f.dir('')
  f.file(target + '/.dsh/skills/linked-skill/SKILL.md', md('linked-skill', description))
  f.link('linked-project', target)
  return f
}
test('follows a linked-in project through the distribution when the share cannot', async t => {
  const f = linkedProject(t, 'Reached through a Linux symlink')
  const skills = await f.list()
  assert.deepEqual(skills.map(s => s.name), ['linked-skill'])
  assert.equal(skills[0]?.locator.path, '\\\\wsl.localhost\\Ubuntu\\srv\\projects\\linked-project\\.dsh\\skills\\linked-skill\\SKILL.md')
  const definition = await f.provider.get(skills[0]!, { cwd: unc(workspace) })
  assert.equal(definition?.content, 'Body of linked-skill.')
})
test('keeps walking below a linked-in project and does not publish it twice', async t => {
  const f = fixture(t, { fallback: true })
  f.file('real-project/.dsh/skills/outer/SKILL.md', md('outer', 'At the linked project root'))
  f.file('real-project/nested/.agents/skills/nested.md', md('nested', 'Below the linked project'))
  for (const alias of ['alias-a', 'alias-b']) f.link(alias, 'real-project')
  assert.deepEqual((await f.names()).sort(), ['nested', 'outer'])
})
function linkedNotes(f: ReturnType<typeof fixture>) {
  f.file('notes.md', '# notes\n')
  f.link('notes-link', 'notes.md')
}
test('skips links the distribution resolves to a file or cannot resolve at all', async t => {
  const f = fixture(t, { fallback: true })
  linkedNotes(f)
  f.link('broken', '/srv/never-created')
  f.link('ghost', '/srv/ghost-project')
  f.file(folder + '/real.md', md('real', 'A plain in-workspace project'))
  assert.deepEqual(await f.names(), ['real'])
})
test('stays bounded when the distribution resolves a link back to an ancestor', async t => {
  const f = fixture(t, { fallback: true })
  f.file(folder + '/once.md', md('once', 'Published once despite the loop'))
  f.link('proj/loop', workspace)
  assert.deepEqual(await f.names(), ['once'])
})
test('does not call the distribution when the share resolves links itself', async t => {
  const f = resolvedProject(t, true)
  assert.deepEqual(await f.names(), ['brainstorming'])
  assert.equal(f.calls.resolutions, 0)
})
test('never asks the distribution for link targets when no lookup needs it', async t => {
  const f = fixture(t, { fallback: true })
  f.file(folder + '/plain.md', md('plain', 'No links here'))
  assert.deepEqual(await f.names(), ['plain'])
  assert.equal(f.calls.paths, 0)
})

function watched(t: TestContext, options: Options = {}) {
  const f = fixture(t, { poll: 10, ...options })
  f.file(folder + '/first.md', md('first', 'First skill'))
  return f
}
test('re-checks a served scan root and invalidates when a skill appears', async t => {
  const f = watched(t)
  assert.deepEqual(await f.names(), ['first'])
  await f.afterPoll(40, 0)
  f.file(folder + '/second.md', md('second', 'Added while the session runs'))
  await f.afterPoll(60, 1)
  assert.deepEqual((await f.names()).sort(), ['first', 'second'])
  await f.afterPoll(40, 1)
  f.file(folder + '/third.md', md('third', 'Third skill'))
  await f.afterPoll(60, 2)
})
test('stops watching when the registration is disposed', async t => {
  const f = watched(t)
  await f.list()
  f.life.abort()
  f.file(folder + '/late.md', md('late', 'Too late'))
  await f.afterPoll(50, 0)
})
test('does not poll a stopped distribution, and resumes when it runs again (issue #130)', async t => {
  let running = false
  const f = watched(t, { observe: () => { if (!running) throw Error('stopped') } })
  assert.deepEqual(await f.names(), ['first'])
  const initial = f.calls.reads
  f.file(folder + '/second.md', md('second', 'Added while the distribution sleeps'))
  await delay(70)
  assert.equal(f.calls.reads, initial, 'no 9P read while stopped')
  assert.equal(f.calls.invalidations, 0)
  running = true
  await f.afterPoll(80, 1, 'the first poll after it runs sees the change')
  assert.equal(f.calls.reads, initial, 'live ticks also avoid the share')
})
async function pollTicks(t: TestContext, count: number) {
  for (let i = 0; i < count; i++) {
    t.mock.timers.tick(3000)
    await new Promise<void>(done => setImmediate(done))
  }
}
test('#130 a shutdown mid-walk suspends the sample and preserves the catalog for three discovery periods', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })
  let running = true, suspendOnListing = false, reads = 0
  const f = fixture(t, { observe(op) {
    if (!running) throw Error('distribution stopped before the read')
    reads++
    if (suspendOnListing && op === 'list') running = false
  } })
  f.file(folder + '/one.md', md('one', 'First'))
  assert.equal((await f.list()).length, 1)
  await pollTicks(t, 9)
  const before = reads
  suspendOnListing = true
  await pollTicks(t, 1)
  await pollTicks(t, 30)
  assert.equal(reads, before + 1, 'no descent or subsequent reads while stopped')
  assert.equal(f.calls.invalidations, 0)
  suspendOnListing = false
  running = true
  f.file(folder + '/two.md', md('two', 'Second'))
  await pollTicks(t, 1)
  assert.equal(f.calls.invalidations, 1)
  assert.equal((await f.list()).length, 2)
})
for (const [title, discovery, expected] of [
  ['publishes a project skill added mid-session as a new scan root too', 10, 1],
  ['a brand-new skills directory waits for the discovery cadence, not the cheap pass', 1_000_000, 0],
] as const) test(title, async t => {
  const f = fixture(t, { poll: 10, discovery })
  f.dir('')
  assert.deepEqual(await f.list(), [])
  f.file('late-project/.dsh/skills/late.md', md('late', 'A project added mid-session'))
  await f.afterPoll(60, expected, `discovery every ${discovery} ms, cheap polls only check known roots`)
  if (expected) assert.deepEqual(await f.names(), ['late'])
})
test('invalidates when an existing skill file is edited, without a directory change', async t => {
  const f = fixture(t, { poll: 10, discovery: 1_000_000 })
  const write = (description: string) => f.file(folder + '/first.md', md('first', description))
  const descriptions = async () => (await f.list()).map(s => s.description)
  write('Original description')
  assert.deepEqual(await descriptions(), ['Original description'])
  await f.afterPoll(40, 0, 'an unchanged catalog stays quiet')
  write('Edited description')
  await f.afterPoll(60, 1, 'an edited skill file invalidates the catalog')
  assert.deepEqual(await descriptions(), ['Edited description'])
  await f.afterPoll(40, 1)
})
test('a slow poll never stacks up behind itself', async t => {
  const gate = Promise.withResolvers<void>()
  let stalling = false, reads = 0
  const f = watched(t, { beforeList: async () => {
    if (stalling && ++reads === 1) await gate.promise
  } })
  await f.list()
  stalling = true
  await delay(80)
  const duringStall = reads
  gate.resolve()
  await delay(40)
  assert.equal(duringStall <= 1, true, `polls stacked: ${duringStall} readdir calls while one was stalled`)
})
test('parses block scalars in frontmatter', async t => {
  const f = fixture(t)
  f.file(folder + '/literal.md', '---\nname: literal\ndescription: |\n  First line of the description.\n  Second line.\n'
    + 'whenToUse: >\n  Folded when-to-use\n  spanning two lines.\nuser-invocable: false\n---\n\nLiteral body.\n')
  f.file(folder + '/folded.md', '---\nname: folded\ndescription: >\n  A folded description\n  on two source lines.\n---\n\nFolded body.\n')
  f.file(folder + '/mixed.md', '---\nname: mixed\ndescription: Single line stays unchanged\n'
    + 'whenToUse: |\n  Multi-line\n  when to use\n---\n\nMixed body.\n')
  const skills = await f.list()
  assert.deepEqual(skills.map(s => s.name).sort(), ['folded', 'literal', 'mixed'])
  const find = (name: string) => skills.find(s => s.name === name)
  assert.equal(find('literal')?.description, 'First line of the description.\nSecond line.')
  assert.equal(find('literal')?.whenToUse, 'Folded when-to-use spanning two lines.')
  assert.equal(find('folded')?.description, 'A folded description on two source lines.')
  assert.equal(find('mixed')?.whenToUse, 'Multi-line\nwhen to use')
})
test('follows a linked-in project when 9P stat answers isDirectory() === false without throwing', async t => {
  const f = linkedProject(t, 'Reached despite a non-directory stat answer', true)
  linkedNotes(f)
  assert.deepEqual(await f.names(), ['linked-skill'])
  assert.ok(f.calls.paths >= 1, 'the non-directory symlink must be handed to the distribution resolver')
})

test('skill root budget warns only past 64 roots, once per provider across repeated truncating walks', async t => {
  const projects = (count: number) => {
    const f = fixture(t, { warnings: true })
    for (let i = 0; i < count; i++) f.file(`p${i}/.dsh/skills/s.md`, md(`skill-${i}`, `Root ${i}`))
    return f
  }
  const exact = projects(64)
  assert.equal((await exact.list()).length, 64)
  assert.deepEqual(exact.warnings, [], 'hitting the 64-root budget exactly on a complete tree is not truncation')
  const cut = projects(65)
  const other = home + '/second-workspace'
  for (let i = 0; i < 65; i++) cut.file(`${other}/q${i}/.dsh/skills/s.md`, md(`other-${i}`, `Other ${i}`))
  const skills = await cut.list()
  assert.ok(skills.length <= 64, `catalog must respect the 64-root budget, got ${skills.length}`)
  assert.equal(cut.warnings.length, 1, 'one omission sentence for a truncated catalog')
  assert.match(cut.warnings[0] ?? '', /partial.*64|64.*partial/)
  await cut.list(unc(other))
  assert.equal(cut.warnings.length, 1, 'provider deduplicates deterministic budget warnings across walks')
})
// Test both sides of the boundary on independent providers. The root
// itself costs one visit, but never consumes a link resolution.
async function warningsAt(t: TestContext, count: number, kind: 'directory' | 'link') {
  const f = fixture(t, { warnings: true, fallback: kind === 'link' })
  for (let i = 0; i < count; i++) {
    if (kind === 'directory') f.dir('d' + i)
    else {
      f.dir('/srv/targets/t' + i)
      f.link('link' + i, '/srv/targets/t' + i)
    }
  }
  await f.list()
  return f.warnings
}
test('#130 a slow 4096-directory discovery publishes the last new root on its first walk', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] })
  let probes = 0
  const f = fixture(t, { observe(op) {
    if (op === 'list' && ++probes % 16 === 0) t.mock.timers.tick(300)
  } })
  for (let i = 0; i < 4095; i++) f.dir('d' + i)
  assert.deepEqual(await f.list(), [])
  f.file('d4094/.dsh/skills/late.md', md('late', 'New at the end'))
  await pollTicks(t, 10)
  assert.ok(Date.now() > 60000)
  assert.equal(probes, 4097, '4096 directories and one skill listing')
  assert.equal(f.calls.invalidations, 1)
  assert.deepEqual(await f.names(), ['late'])
})
test('directory visit budget warns at 4097 directories but not on an exact 4096-directory fit', async t => {
  assert.deepEqual(await warningsAt(t, 4095, 'directory'), [], '4095 children plus root exactly fit 4096 visits')
  const cut = await warningsAt(t, 4097, 'directory')
  assert.equal(cut.length, 1)
  assert.match(cut[0] ?? '', /4096/)
})
test('symlink resolution budget warns at 33 links and not at 32, and depth cap never warns', async t => {
  assert.deepEqual(await warningsAt(t, 32, 'link'), [], '32 links fit the resolution budget exactly')
  const cut = await warningsAt(t, 33, 'link')
  assert.equal(cut.length, 1)
  assert.match(cut[0] ?? '', /32/)
  const deep = fixture(t, { warnings: true })
  deep.file('p1/p2/p3/p4/beyond/.dsh/skills/deep.md', md('beyond-depth', 'Below the depth boundary'))
  await deep.list()
  assert.deepEqual(deep.warnings, [], 'pruning by the depth scope boundary must never raise a budget warning')
})
