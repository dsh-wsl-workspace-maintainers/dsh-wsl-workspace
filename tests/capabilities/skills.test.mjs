import { test } from 'node:test'
import assert from 'node:assert/strict'
import { posix } from 'node:path'
import { WslSkillsProvider } from '../../src/host/wsl-skills.ts'

const DISTRO = 'Ubuntu'
const WORKSPACE = '/home/tester/workspace'
const REFRESH_MS = 10
const DISCOVERY_MS = 1_000_000

const unc = linux => `\\\\wsl.localhost\\${DISTRO}${linux.replaceAll('/', '\\')}`
const cwd = linux => unc(linux)
const names = skills => skills.map(skill => skill.name).sort()
const flush = () => new Promise(resolve => setImmediate(resolve))

function skillMarkdown(name, description = `${name} description`, extra = '', body = `Body for ${name}.`) {
  return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n${body}\n`
}

class MemoryTree {
  nodes = new Map()

  constructor () {
    this.nodes.set('/', { kind: 'directory', children: new Map() })
  }

  normalize (linux) {
    return linux === '/' ? '/' : linux.replace(/\/+$/, '')
  }

  directory (linux) {
    const path = this.normalize(linux)
    const existing = this.nodes.get(path)
    if (existing?.kind === 'directory') return
    const parent = posix.dirname(path)
    if (parent !== path) this.directory(parent)
    this.nodes.set(path, { kind: 'directory', children: new Map() })
    if (path !== '/') this.nodes.get(parent).children.set(posix.basename(path), path)
  }

  file (linux, content) {
    const path = this.normalize(linux)
    this.directory(posix.dirname(path))
    this.nodes.set(path, { kind: 'file', content })
    this.nodes.get(posix.dirname(path)).children.set(posix.basename(path), path)
  }

  link (linux, target) {
    const path = this.normalize(linux)
    this.directory(posix.dirname(path))
    this.nodes.set(path, { kind: 'symlink', target: this.normalize(target) })
    this.nodes.get(posix.dirname(path)).children.set(posix.basename(path), path)
  }

  remove (linux) {
    const path = this.normalize(linux)
    const parent = this.nodes.get(posix.dirname(path))
    if (!this.nodes.delete(path)) throw new Error(`ENOENT: ${path}`)
    parent?.children.delete(posix.basename(path))
  }

  resolve (linux) {
    let path = this.normalize(linux)
    for (let hops = 0; hops < 40; hops += 1) {
      const node = this.nodes.get(path)
      if (node === undefined) return undefined
      if (node.kind !== 'symlink') return { node, path }
      path = node.target
    }
    return undefined
  }

  skill (project, relative, raw, marker = '.dsh') {
    const path = posix.join(project, marker, 'skills', relative)
    this.file(path, raw)
    return path
  }

  io ({ resolveSymlinks = false, distributionFallback = false } = {}) {
    const counters = { readdir: 0, readFile: 0, stat: 0, resolvedLinks: 0 }
    const linuxOf = value => value.replaceAll('\\', '/').replace(/^\/\/wsl\.localhost\/[^/]+/i, '') || '/'
    const readable = (linux, follow) => {
      const path = this.normalize(linux)
      const found = follow
        ? this.resolve(path)
        : this.nodes.has(path) && this.nodes.get(path).kind !== 'symlink'
          ? { node: this.nodes.get(path), path }
          : undefined
      if (found === undefined) throw new Error(`ENOENT: ${linux}`)
      return found
    }
    const io = {
      readdir: async value => {
        counters.readdir += 1
        const { node } = readable(linuxOf(value), resolveSymlinks)
        if (node.kind !== 'directory') throw new Error(`ENOTDIR: ${value}`)
        return [...node.children.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([name, path]) => {
            const child = this.nodes.get(path)
            return {
              name,
              isDirectory: () => child.kind === 'directory',
              isFile: () => child.kind === 'file',
              isSymbolicLink: () => child.kind === 'symlink',
            }
          })
      },
      readFile: async value => {
        counters.readFile += 1
        const { node } = readable(linuxOf(value), false)
        if (node.kind !== 'file') throw new Error(`EISDIR: ${value}`)
        return node.content
      },
      stat: async value => {
        counters.stat += 1
        const { node } = readable(linuxOf(value), resolveSymlinks)
        return { isDirectory: () => node.kind === 'directory', ...stampOf(node) }
      },
    }
    if (distributionFallback) {
      io.resolveLinks = async paths => {
        counters.resolvedLinks += paths.length
        return paths.map(value => {
          const resolved = this.resolve(linuxOf(value))
          return resolved === undefined ? undefined : unc(resolved.path)
        })
      }
    }
    return { io, counters }
  }
}

function stampOf (node) {
  if (node.kind !== 'file') return {}
  let hash = 2166136261
  for (let index = 0; index < node.content.length; index += 1) {
    hash ^= node.content.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return { mtimeMs: hash >>> 0, size: node.content.length }
}

function install (t, tree, options = {}) {
  const lifecycle = new AbortController()
  let invalidations = 0
  const warnings = []
  const { io, counters } = tree.io(options)
  // A test may re-shape the substrate after the tree built it — the real 9P share answers a
  // directory link with a non-directory `stat` instead of a throw, and that shape has to be
  // reproducible without pretending the share follows the link.
  if (options.patchIo !== undefined) options.patchIo(io)
  const provider = new WslSkillsProvider(
    { signal: lifecycle.signal, invalidate: () => { invalidations += 1 }, warn: message => warnings.push(message) },
    io,
    options.refreshMs ?? REFRESH_MS,
    options.discoveryMs ?? DISCOVERY_MS,
  )
  t.after(() => lifecycle.abort())
  return {
    provider,
    counters,
    warnings,
    invalidations: () => invalidations,
    dispose: () => lifecycle.abort(),
  }
}

function useClock (t) {
  t.mock.timers.enable({ apis: ['setInterval'] })
}

async function advance (t, milliseconds) {
  t.mock.timers.tick(milliseconds)
  await flush()
}

test('absent and non-WSL workspaces return an empty catalog without filesystem traffic', async t => {
  const tree = new MemoryTree()
  const harness = install(t, tree)
  for (const workspace of [undefined, '', 'relative/path', '/home/tester/project', '\\\\server\\share\\project']) {
    assert.deepEqual(await harness.provider.list({ cwd: workspace }), [])
  }
  assert.deepEqual(harness.counters, { readdir: 0, readFile: 0, stat: 0, resolvedLinks: 0 })
})

// @risk S-SKILLS/scan-root rep=shape:ancestor role=assert
test('the nearest Git ancestor bounds discovery while nested projects still join', async t => {
  const tree = new MemoryTree()
  const outer = '/home/tester/ws'
  const project = `${outer}/projects/app`
  tree.file(`${outer}/.git`, 'gitdir: elsewhere\n')
  tree.skill(outer, 'outer.md', skillMarkdown('outer'))
  tree.directory(`${project}/.git`)
  tree.skill(project, 'app.md', skillMarkdown('app', 'Application skill', '', 'Application body.'), '.agents')
  tree.skill(`${project}/packages/core`, 'core/SKILL.md', skillMarkdown('core', 'Core skill'))

  const harness = install(t, tree)
  const skills = await harness.provider.list({ cwd: cwd(`${project}/src/deep`) })
  assert.deepEqual(names(skills), ['app', 'core'])
  assert.equal(skills.find(skill => skill.name === 'app').source, 'project-agents')
  assert.equal(skills.find(skill => skill.name === 'app').rank, 200)
  assert.equal(skills.find(skill => skill.name === 'core').source, 'project-dsh')
  assert.equal(skills.find(skill => skill.name === 'core').rank, 100)
})

test('a cwd without a Git ancestor scans itself rather than its parent', async t => {
  const tree = new MemoryTree()
  const scanRoot = '/home/tester/loose/sub'
  tree.skill('/home/tester/loose', 'parent.md', skillMarkdown('parent'))
  tree.skill(scanRoot, 'local.md', skillMarkdown('local'))

  const harness = install(t, tree)
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(scanRoot) })), ['local'])
})

// @risk S-SKILLS/link-follow rep=shape:link role=assert
test('a share that answers a directory link as a non-directory still follows it', async t => {
  const tree = new MemoryTree()
  // The target sits OUTSIDE the scan root, so the link is the only route to the skill.
  tree.skill('/home/tester/outside/linked', 'linked.md', skillMarkdown('linked'))
  tree.link('/home/tester/project/linked-project', '/home/tester/outside/linked')
  let statOnLink = 0
  const harness = install(t, tree, {
    distributionFallback: true,
    patchIo: io => {
      const baseStat = io.stat
      io.stat = async value => {
        if (value.includes('linked-project') && !value.includes('linked-project\\')) {
          statOnLink += 1
          // Measured on the real 9P share (2026-11-30): a resolved call, no throw, not a directory.
          return { isDirectory: () => false }
        }
        return baseStat(value)
      }
    },
  })
  const skills = await harness.provider.list({ cwd: cwd('/home/tester/project') })
  assert.deepEqual(names(skills), ['linked'], 'the linked-in project joins the catalog')
  assert.ok(statOnLink >= 1, 'the share answered the link without resolving it')
  assert.ok(harness.counters.resolvedLinks >= 1, 'the link was handed to the distribution resolver')
})

// @risk S-SKILLS/depth rep=at:4 role=assert
test('discovery includes depth zero and depth four but excludes depth five', async t => {
  const tree = new MemoryTree()
  tree.skill(WORKSPACE, 'root.md', skillMarkdown('root'))
  const depthOne = `${WORKSPACE}/one`
  const depthTwo = `${depthOne}/two`
  const depthThree = `${depthTwo}/three`
  const depthFour = `${depthThree}/four`
  tree.skill(depthThree, 'three.md', skillMarkdown('three'))
  tree.skill(depthFour, 'four.md', skillMarkdown('four'))
  tree.skill(`${depthFour}/five`, 'five.md', skillMarkdown('five'))

  const harness = install(t, tree)
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(WORKSPACE) })), ['four', 'root', 'three'])
})

// @risk S-SKILLS/roots rep=at:64 role=assert
test('the root budget stops at 64 and preserves dsh-before-agents marker order', async t => {
  const tree = new MemoryTree()
  for (let index = 0; index < 63; index += 1) {
    tree.skill(`${WORKSPACE}/p${String(index).padStart(2, '0')}`, 'skill.md',
      skillMarkdown(`skill-${String(index).padStart(2, '0')}`))
  }
  tree.skill(`${WORKSPACE}/zz-dual`, 'dsh.md', skillMarkdown('dsh-last'))
  tree.skill(`${WORKSPACE}/zz-dual`, 'agents.md', skillMarkdown('agents-last'), '.agents')

  const harness = install(t, tree)
  const skills = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.equal(skills.length, 64)
  assert.deepEqual(names(skills), [
    ...Array.from({ length: 63 }, (_, index) => `skill-${String(index).padStart(2, '0')}`),
    'dsh-last',
  ].sort())
})

test('dependency, VCS and hidden directories are outside the discovery domain', async t => {
  const tree = new MemoryTree()
  tree.skill(`${WORKSPACE}/node_modules/pkg`, 'dependency.md', skillMarkdown('dependency'))
  tree.skill(`${WORKSPACE}/.hidden/project`, 'hidden.md', skillMarkdown('hidden'), '.agents')
  tree.skill(`${WORKSPACE}/.git/inside`, 'vcs.md', skillMarkdown('vcs'))
  tree.skill(`${WORKSPACE}/visible`, 'visible.md', skillMarkdown('visible'))

  const harness = install(t, tree)
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(WORKSPACE) })), ['visible'])
})

test('scalar frontmatter supports quotes, unknown fields and invocation equivalents', async t => {
  const tree = new MemoryTree()
  tree.skill(WORKSPACE, 'quoted.md', skillMarkdown('"quoted"', "'Quoted description'",
    'unknown: ignored\nuser-invocable: YES\ndisable-model-invocation: off\nwhenToUse: \n'))
  tree.skill(WORKSPACE, 'closed.md', skillMarkdown('closed', 'Closed invocation',
    'user-invocable: 0\ndisable-model-invocation: true\n'))

  const harness = install(t, tree)
  const skills = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.deepEqual(names(skills), ['closed', 'quoted'])
  assert.equal(skills.find(skill => skill.name === 'quoted').description, 'Quoted description')
  assert.equal(skills.find(skill => skill.name === 'quoted').whenToUse, undefined)
  assert.deepEqual(skills.find(skill => skill.name === 'quoted').invocation,
    { modelInvocable: true, userInvocable: true })
  assert.deepEqual(skills.find(skill => skill.name === 'closed').invocation,
    { modelInvocable: false, userInvocable: false })
})

test('BOM and CRLF are accepted and a tight body keeps its first character', async t => {
  const tree = new MemoryTree()
  tree.skill(WORKSPACE, 'windows.md',
    '\uFEFF---\r\nname: windows\r\ndescription: Windows encoding\r\n---\r\nFirst body character.\r\n')

  const harness = install(t, tree)
  const [candidate] = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.equal(candidate?.description, 'Windows encoding')
  assert.equal((await harness.provider.get(candidate, { cwd: cwd(WORKSPACE) })).content,
    'First body character.')
})

// @risk S-SKILLS/block-scalar rep=shape:block role=assert
test('literal and folded block scalars preserve their distinct line semantics', async t => {
  const tree = new MemoryTree()
  tree.skill(WORKSPACE, 'blocks.md',
    '---\nname: blocks\ndescription: |-\n  First line\n  Second line\nwhenToUse: >-\n  Folded line one\n  and line two\n---\nBlock body.\n')

  const harness = install(t, tree)
  const [candidate] = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.equal(candidate?.description, 'First line\nSecond line')
  assert.equal(candidate?.whenToUse, 'Folded line one and line two')
})

// @risk S-SKILLS/block-scalar rep=shape:block role=negative
test('a block scalar ends at the first non-indented line', async t => {
  const tree = new MemoryTree()
  tree.skill(WORKSPACE, 'end.md',
    '---\nname: end\ndescription: |-\n  first\nname2: not-body\n---\nBody\n')
  const harness = install(t, tree)
  const [candidate] = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.equal(candidate?.description, 'first', 'the next key must not be swallowed into the block')
})

test('unparsable frontmatter is skipped without hiding a valid peer', async t => {
  const tree = new MemoryTree()
  const invalid = {
    'no-fence.md': 'name: no-fence\ndescription: No fence\n',
    'no-close.md': '---\nname: no-close\ndescription: No closing fence\n',
    'no-name.md': '---\ndescription: Missing name\n---\nBody\n',
    'invalid-name.md': '---\nname: Invalid_Name\ndescription: Invalid name\n---\nBody\n',
    'no-description.md': '---\nname: no-description\ndescription: \n---\nBody\n',
    'empty.md': '',
  }
  for (const [file, raw] of Object.entries(invalid)) tree.skill(WORKSPACE, file, raw)
  tree.skill(WORKSPACE, 'valid.md', skillMarkdown('valid'))

  const harness = install(t, tree)
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(WORKSPACE) })), ['valid'])
})

test('get returns a complete definition and re-reads edited metadata and body', async t => {
  const tree = new MemoryTree()
  const path = tree.skill(WORKSPACE, 'bundle/SKILL.md', skillMarkdown('bundle', 'Before'))
  const harness = install(t, tree)
  const [candidate] = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.ok(candidate)

  const before = await harness.provider.get(candidate, { cwd: cwd(WORKSPACE) })
  assert.equal(before.content, 'Body for bundle.')
  assert.equal(before.locator.directory.replaceAll('/', '\\'), unc(posix.dirname(path)))
  assert.equal(before.source, candidate.source)
  assert.equal(before.rank, candidate.rank)

  tree.file(path, skillMarkdown('bundle', 'After', 'whenToUse: After editing\n', 'Edited body.'))
  const after = await harness.provider.get(candidate, { cwd: cwd(WORKSPACE) })
  assert.equal(after.description, 'After')
  assert.equal(after.whenToUse, 'After editing')
  assert.equal(after.content, 'Edited body.')
})

test('get returns undefined when the file is absent or its frontmatter name changes', async t => {
  const tree = new MemoryTree()
  const path = tree.skill(WORKSPACE, 'rename.md', skillMarkdown('rename'))
  const harness = install(t, tree)
  const [candidate] = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.ok(candidate)

  tree.file(path, skillMarkdown('different'))
  assert.equal(await harness.provider.get(candidate, { cwd: cwd(WORKSPACE) }), undefined)
  tree.remove(path)
  assert.equal(await harness.provider.get(candidate, { cwd: cwd(WORKSPACE) }), undefined)
})

// @risk S-SKILLS/cache-serve rep=event:serve role=assert
test('cached lookups return independent arrays without re-reading the catalog', async t => {
  const tree = new MemoryTree()
  tree.skill(WORKSPACE, 'cached.md', skillMarkdown('cached'))
  const harness = install(t, tree)
  const first = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  const listings = harness.counters.readdir
  const reads = harness.counters.readFile

  first.length = 0
  const second = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.deepEqual(names(second), ['cached'])
  assert.equal(harness.counters.readdir, listings)
  assert.equal(harness.counters.readFile, reads)
})

// @risk S-SKILLS/cache-create rep=event:create role=assert
test('creating a skill invalidates the cached catalog on a cheap poll', async t => {
  useClock(t)
  const tree = new MemoryTree()
  tree.skill(WORKSPACE, 'first.md', skillMarkdown('first'))
  const harness = install(t, tree)
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(WORKSPACE) })), ['first'])

  tree.skill(WORKSPACE, 'second.md', skillMarkdown('second'))
  await advance(t, REFRESH_MS - 1)
  assert.equal(harness.invalidations(), 0)
  await advance(t, 1)
  assert.equal(harness.invalidations(), 1)
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(WORKSPACE) })), ['first', 'second'])
})

test('editing a same-length description invalidates and refreshes the catalog', async t => {
  useClock(t)
  const tree = new MemoryTree()
  const path = tree.skill(WORKSPACE, 'edited.md', skillMarkdown('edited', 'alpha'))
  const harness = install(t, tree)
  const [before] = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.equal(before.description, 'alpha')

  tree.file(path, skillMarkdown('edited', 'bravo'))
  await advance(t, REFRESH_MS)
  assert.equal(harness.invalidations(), 1)
  const [after] = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.equal(after.description, 'bravo')
})

test('deleting a skill invalidates and removes it from the next catalog', async t => {
  useClock(t)
  const tree = new MemoryTree()
  const path = tree.skill(WORKSPACE, 'removed.md', skillMarkdown('removed'))
  const harness = install(t, tree)
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(WORKSPACE) })), ['removed'])

  tree.remove(path)
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(WORKSPACE) })), ['removed'])
  await advance(t, REFRESH_MS)
  assert.equal(harness.invalidations(), 1)
  assert.deepEqual(await harness.provider.list({ cwd: cwd(WORKSPACE) }), [])
})

// @risk S-SKILLS/refresh-cadence rep=at:3000 role=assert
test('a new nested skills root becomes visible on the discovery cadence', async t => {
  useClock(t)
  const tree = new MemoryTree()
  const harness = install(t, tree, { discoveryMs: REFRESH_MS * 3 })
  assert.deepEqual(await harness.provider.list({ cwd: cwd(WORKSPACE) }), [])

  tree.skill(`${WORKSPACE}/late-project`, 'late.md', skillMarkdown('late'))
  await advance(t, REFRESH_MS)
  await advance(t, REFRESH_MS)
  assert.equal(harness.invalidations(), 0)
  assert.deepEqual(await harness.provider.list({ cwd: cwd(WORKSPACE) }), [])
  await advance(t, REFRESH_MS)
  assert.equal(harness.invalidations(), 1)
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(WORKSPACE) })), ['late'])
})

test('dispose stops polling and makes later provider calls abort', async t => {
  useClock(t)
  const tree = new MemoryTree()
  tree.skill(WORKSPACE, 'first.md', skillMarkdown('first'))
  const harness = install(t, tree)
  const [candidate] = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.ok(candidate)

  harness.dispose()
  tree.skill(WORKSPACE, 'later.md', skillMarkdown('later'))
  await advance(t, REFRESH_MS * 5)
  assert.equal(harness.invalidations(), 0)
  await assert.rejects(harness.provider.list({ cwd: cwd(WORKSPACE) }), { name: 'AbortError' })
  await assert.rejects(harness.provider.get(candidate, { cwd: cwd(WORKSPACE) }), { name: 'AbortError' })
})

test('a pre-aborted request signal performs no filesystem work', async t => {
  const tree = new MemoryTree()
  const harness = install(t, tree)
  const request = new AbortController()
  request.abort()
  await assert.rejects(harness.provider.list({ cwd: cwd(WORKSPACE), signal: request.signal }),
    { name: 'AbortError' })
  assert.deepEqual(harness.counters, { readdir: 0, readFile: 0, stat: 0, resolvedLinks: 0 })
})

test('resolved directory aliases publish each name and body once', async t => {
  const tree = new MemoryTree()
  tree.skill(`${WORKSPACE}/real-project`, 'shared/SKILL.md', skillMarkdown('shared'))
  tree.link(`${WORKSPACE}/alias-project`, `${WORKSPACE}/real-project`)

  const harness = install(t, tree, { resolveSymlinks: true, distributionFallback: true })
  const skills = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.deepEqual(names(skills), ['shared'])
  assert.equal(harness.counters.resolvedLinks, 0)
})

test('distribution fallback follows a linked project outside the workspace', async t => {
  const tree = new MemoryTree()
  tree.skill('/srv/projects/linked', 'linked.md', skillMarkdown('linked'))
  tree.link(`${WORKSPACE}/linked-project`, '/srv/projects/linked')

  const harness = install(t, tree, { distributionFallback: true })
  const [candidate] = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.equal(candidate?.name, 'linked')
  assert.equal(candidate?.path.replaceAll('/', '\\'), unc('/srv/projects/linked/.dsh/skills/linked.md'))
  assert.equal(harness.counters.resolvedLinks, 1)
})

test('distribution fallback collapses a link back to an ancestor', async t => {
  const tree = new MemoryTree()
  tree.skill(`${WORKSPACE}/project`, 'once.md', skillMarkdown('once'))
  tree.link(`${WORKSPACE}/project/loop`, WORKSPACE)

  const harness = install(t, tree, { distributionFallback: true })
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(WORKSPACE) })), ['once'])
  assert.equal(harness.counters.resolvedLinks, 1)
})

test('a directly resolved link cycle is bounded by the depth budget', async t => {
  const tree = new MemoryTree()
  tree.skill(WORKSPACE, 'once.md', skillMarkdown('once'))
  tree.link(`${WORKSPACE}/loop`, WORKSPACE)

  const harness = install(t, tree, { resolveSymlinks: true })
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(WORKSPACE) })), ['once'])
  assert.ok(harness.counters.readdir > 0 && harness.counters.readdir <= 4)
})

test('file, absent and cyclic link targets are omitted while valid skills remain', async t => {
  const tree = new MemoryTree()
  tree.file(`${WORKSPACE}/notes.md`, 'Notes\n')
  tree.skill(`${WORKSPACE}/project`, 'valid.md', skillMarkdown('valid'))
  tree.link(`${WORKSPACE}/file-link`, `${WORKSPACE}/notes.md`)
  tree.link(`${WORKSPACE}/absent-link`, '/srv/absent')
  tree.link(`${WORKSPACE}/cycle-a`, `${WORKSPACE}/cycle-b`)
  tree.link(`${WORKSPACE}/cycle-b`, `${WORKSPACE}/cycle-a`)

  const harness = install(t, tree, { distributionFallback: true })
  assert.deepEqual(names(await harness.provider.list({ cwd: cwd(WORKSPACE) })), ['valid'])
  assert.equal(harness.counters.resolvedLinks, 4)
})

// @risk S-SKILLS/visited rep=at:4096 role=assert
test('a catalog cut by the 4096-directory budget says it is partial', async t => {
  const tree = new MemoryTree()
  tree.directory(WORKSPACE)
  for (let index = 0; index < 4097; index += 1) tree.directory(posix.join(WORKSPACE, `dir-${index}`))
  tree.skill(WORKSPACE, 'root.md', skillMarkdown('root'))
  const h = install(t, tree)
  const skills = await h.provider.list({ cwd: cwd(WORKSPACE) })
  assert.deepEqual(names(skills), ['root'], 'the shallow skill is still published')
  assert.equal(h.warnings.length, 1, 'a partial catalog says so once')
  assert.match(h.warnings[0], /partial/)
  assert.match(h.warnings[0], /4096/)
})

// @risk S-SKILLS/link-budget rep=at:32 role=assert
test('one lookup hands at most 32 unresolved links to the distribution', async t => {
  const tree = new MemoryTree()
  for (let index = 0; index < 33; index += 1) {
    tree.skill(`/srv/targets/t${index}`, 'linked.md', skillMarkdown(`linked-${index}`))
    tree.link(`${WORKSPACE}/link-${String(index).padStart(2, '0')}`, `/srv/targets/t${index}`)
  }

  const harness = install(t, tree, { distributionFallback: true })
  const skills = await harness.provider.list({ cwd: cwd(WORKSPACE) })
  assert.equal(skills.length, 32)
  assert.equal(harness.counters.resolvedLinks, 32)
})

// @risk S-SKILLS/ancestor rep=at:64 role=assert
test('the ancestor walk finds a .git at 64 hops and stops before 65', async t => {
  const root = '/home/tester/ancestor'
  const tree = new MemoryTree()
  tree.file(`${root}/.git`, 'gitdir: elsewhere\n')
  tree.skill(root, 'root.md', skillMarkdown('root'))
  let deep = root
  for (let index = 0; index < 64; index += 1) {
    deep = posix.join(deep, `d${index}`)
    tree.directory(deep)
  }
  const at64 = install(t, tree)
  assert.deepEqual(names(await at64.provider.list({ cwd: cwd(deep) })), ['root'],
    '64 hops reaches the project root')
  const deeper = posix.join(deep, 'd64')
  tree.directory(deeper)
  const at65 = install(t, tree)
  assert.deepEqual(names(await at65.provider.list({ cwd: cwd(deeper) })), [],
    '65 hops is outside the ancestor budget; the cwd itself is the scan root')
})

// @risk S-SKILLS/cache-size rep=at:32 role=assert
test('the cache evicts its oldest scan root after 32 entries', async t => {
  const tree = new MemoryTree()
  const roots = Array.from({ length: 33 }, (_, index) => `/home/tester/cache/r${index}`)
  for (const root of roots) {
    tree.file(`${root}/.git`, 'gitdir: elsewhere\n')
    tree.skill(root, 'x.md', skillMarkdown('x'))
  }
  const harness = install(t, tree, { refreshMs: 1_000_000, discoveryMs: 1_000_000 })
  for (const root of roots) await harness.provider.list({ cwd: cwd(root) })
  const before = harness.counters.readdir
  await harness.provider.list({ cwd: cwd(roots[0]) })
  assert.ok(harness.counters.readdir > before, 'the oldest root was evicted and re-walked')
})

// @risk S-SKILLS/concurrency rep=at:16 role=assert
test('the walk keeps at most 16 concurrent probes', async t => {
  const root = '/home/tester/concurrent'
  const tree = new MemoryTree()
  for (let index = 0; index < 64; index += 1) tree.directory(posix.join(root, `d${index}`))
  const { io } = tree.io()
  let inFlight = 0
  let maximum = 0
  const base = io.readdir
  io.readdir = async value => {
    inFlight += 1
    maximum = Math.max(maximum, inFlight)
    try {
      await new Promise(resolve => setTimeout(resolve, 2))
      return await base(value)
    } finally {
      inFlight -= 1
    }
  }
  const lifecycle = new AbortController()
  const provider = new WslSkillsProvider(
    { signal: lifecycle.signal, invalidate: () => {} },
    io,
    1_000_000,
    1_000_000,
  )
  t.after(() => lifecycle.abort())
  await provider.list({ cwd: cwd(root) })
  assert.ok(maximum > 1, `the walk was serial (max ${maximum})`)
  assert.ok(maximum <= 16, `the walk exceeded WALK_CONCURRENCY (max ${maximum})`)
})
