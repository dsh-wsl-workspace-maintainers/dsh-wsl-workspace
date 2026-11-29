/**
 * Windows/WSL integration risk locks for the workspace skill provider. Run with
 * `node --test tests/wsl-skills.test.ts` from the plugin directory
 * (Node >= 23.6 strips types natively).
 *
 * The injectable IO face models the `\\wsl.localhost\…` 9P share and the
 * distribution's `readlink -f` fallback, so these tests need no live distro.
 * They retain only host-specific filesystem, symlink and polling risks not
 * covered by `tests/capabilities/skills*.test.mjs`; `tests/repro-e2e.mjs`
 * exercises the provider against a real WSL tree.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WslSkillsProvider, type WslSkillIo } from '../src/host/wsl-skills.ts'

interface FakeNode {
  directory: boolean
  content?: string
  symlink?: boolean
  /** Linux path a symlink points at. */
  linkTarget?: string
  children?: Map<string, FakeNode>
}

function tree(): FakeNode {
  return { directory: true, children: new Map() }
}

function dir(node: FakeNode, path: string[]): FakeNode {
  let current = node
  for (const segment of path) {
    let child = current.children?.get(segment)
    if (child === undefined) {
      child = { directory: true, children: new Map() }
      current.children?.set(segment, child)
    }
    current = child
  }
  return current
}

function linkAt(node: FakeNode, fromPath: string[], target: string[]): void {
  const parent = dir(node, fromPath.slice(0, -1))
  parent.children?.set(fromPath[fromPath.length - 1] ?? '', {
    directory: true,
    symlink: true,
    linkTarget: `/${target.join('/')}`,
  })
}

function linkDir(node: FakeNode, fromPath: string[], toPath: string[]): void {
  dir(node, toPath)
  linkAt(node, fromPath, toPath)
}

function file(node: FakeNode, path: string[], content: string): void {
  const parent = dir(node, path.slice(0, -1))
  parent.children?.set(path[path.length - 1] ?? '', { directory: false, content })
}

const SKILL_MD = (name: string, description: string): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nBody of ${name}.\n`

const unc = (linux: string): string =>
  `\\\\wsl.localhost\\Ubuntu${linux.replace(/\//g, '\\')}`

/** Model a 9P share that lists Linux links but cannot traverse them Windows-side. */
function createIo(root: FakeNode, distributionFallback = false): WslSkillIo {
  const linuxOf = (path: string): string | undefined => {
    const forward = path.replace(/\\/g, '/')
    const match = /^\/\/wsl\.localhost\/[^/]+(\/.*)?$/.exec(forward)
    return match === null ? undefined : (match[1] ?? '/')
  }
  const lookup = (linux: string): FakeNode | undefined => {
    let current = root
    for (const segment of linux.split('/').filter(segment => segment.length > 0)) {
      const child = current.children?.get(segment)
      if (child === undefined) return undefined
      current = child
    }
    return current
  }
  const realPath = (linux: string): string | undefined => {
    let current = linux
    for (let hops = 0; hops < 40; hops += 1) {
      const node = lookup(current)
      if (node === undefined) return undefined
      if (node.symlink !== true) return current
      if (node.linkTarget === undefined) return undefined
      current = node.linkTarget
    }
    return undefined
  }
  const io: WslSkillIo = {
    readdir: async (path) => {
      const linux = linuxOf(path)
      const node = linux === undefined ? undefined : lookup(linux)
      if (node === undefined || !node.directory || node.symlink === true) {
        throw new Error(`ENOENT (9P cannot follow): ${path}`)
      }
      return [...(node.children?.entries() ?? [])].map(([name, child]) => ({
        name,
        isDirectory: () => child.directory && child.symlink !== true,
        isFile: () => !child.directory,
        isSymbolicLink: () => child.symlink === true,
        parentPath: path,
        path,
        isBlockDevice: () => false,
        isCharacterDevice: () => false,
        isFIFO: () => false,
        isSocket: () => false,
      }))
    },
    readFile: async (path) => {
      const linux = linuxOf(path)
      const node = linux === undefined ? undefined : lookup(linux)
      if (node === undefined || node.directory) throw new Error(`ENOENT: ${path}`)
      return node.content ?? ''
    },
    stat: async (path) => {
      const linux = linuxOf(path)
      const node = linux === undefined ? undefined : lookup(linux)
      if (node === undefined || node.symlink === true) {
        throw new Error(`ENOENT (9P cannot follow): ${path}`)
      }
      const content = node.content ?? ''
      let hash = 7
      for (let index = 0; index < content.length; index += 1) {
        hash = (hash * 31 + content.charCodeAt(index)) % 1_000_000_007
      }
      return { isDirectory: () => node.directory, mtimeMs: hash, size: content.length }
    },
  }
  if (distributionFallback) {
    io.resolveLinks = async paths => paths.map((path) => {
      const linux = linuxOf(path)
      const real = linux === undefined ? undefined : realPath(linux)
      return real === undefined ? undefined : unc(real)
    })
  }
  return io
}

function install(
  t: { after(callback: () => void): void },
  io: WslSkillIo,
  refreshMs = 10,
  discoveryMs = 1_000_000,
): { provider: WslSkillsProvider; invalidations: () => number } {
  const lifecycle = new AbortController()
  let invalidations = 0
  const provider = new WslSkillsProvider({
    signal: lifecycle.signal,
    invalidate: () => { invalidations += 1 },
  }, io, refreshMs, discoveryMs)
  t.after(() => lifecycle.abort())
  return { provider, invalidations: () => invalidations }
}

const CWD_WORKSPACE_ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\mille\\repro-ws-root'
const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

test('an unregistered drive folder is never walked through the distribution', async t => {
  // An empty result alone cannot distinguish "declined" from "scanned through
  // the default distro and found nothing"; no listing is the required boundary.
  let listings = 0
  const inner = createIo(tree())
  const { provider } = install(t, {
    ...inner,
    readdir: async (path, options) => {
      listings += 1
      return inner.readdir(path, options)
    },
  })
  assert.deepEqual(await provider.list({ cwd: 'D:\\ProgramData\\dsh-wsl-workspace' }), [])
  assert.equal(listings, 0, `the provider made ${listings} listing calls into a plain Windows folder`)
})

test('keeps walking below a linked-in project and does not publish it twice', async t => {
  const root = tree()
  dir(root, ['home', 'mille', 'repro-ws-root', 'real-project', '.dsh', 'skills'])
  file(root, ['home', 'mille', 'repro-ws-root', 'real-project', '.dsh', 'skills', 'outer', 'SKILL.md'],
    SKILL_MD('outer', 'At the linked project root'))
  dir(root, ['home', 'mille', 'repro-ws-root', 'real-project', 'nested', '.agents', 'skills'])
  file(root, ['home', 'mille', 'repro-ws-root', 'real-project', 'nested', '.agents', 'skills', 'nested.md'],
    SKILL_MD('nested', 'Below the linked project'))
  linkDir(root, ['home', 'mille', 'repro-ws-root', 'alias-a'], ['home', 'mille', 'repro-ws-root', 'real-project'])
  linkDir(root, ['home', 'mille', 'repro-ws-root', 'alias-b'], ['home', 'mille', 'repro-ws-root', 'real-project'])

  const { provider } = install(t, createIo(root, true))
  const skills = await provider.list({ cwd: CWD_WORKSPACE_ROOT })
  assert.deepEqual(skills.map(skill => skill.name).sort(), ['nested', 'outer'])
})

test('never asks the distribution for link targets when no lookup needs it', async t => {
  const root = tree()
  dir(root, ['home', 'mille', 'repro-ws-root', 'proj', '.dsh', 'skills'])
  file(root, ['home', 'mille', 'repro-ws-root', 'proj', '.dsh', 'skills', 'plain.md'],
    SKILL_MD('plain', 'No links here'))
  const base = createIo(root, true)
  let requested = 0
  const { provider } = install(t, {
    ...base,
    resolveLinks: async paths => {
      requested += paths.length
      return base.resolveLinks!(paths)
    },
  })
  const skills = await provider.list({ cwd: CWD_WORKSPACE_ROOT })
  assert.deepEqual(skills.map(skill => skill.name), ['plain'])
  assert.equal(requested, 0)
})

test('a slow poll never stacks up behind itself', async t => {
  const root = tree()
  dir(root, ['home', 'mille', 'repro-ws-root', 'proj', '.dsh', 'skills'])
  file(root, ['home', 'mille', 'repro-ws-root', 'proj', '.dsh', 'skills', 'first.md'],
    SKILL_MD('first', 'First skill'))
  const base = createIo(root)
  let reads = 0
  let stalling = false
  const gate = Promise.withResolvers<void>()
  const { provider } = install(t, {
    ...base,
    readdir: async (path, options) => {
      if (stalling) {
        reads += 1
        if (reads === 1) await gate.promise
      }
      return base.readdir(path, options)
    },
  })
  await provider.list({ cwd: CWD_WORKSPACE_ROOT })
  stalling = true
  await delay(80)
  const duringStall = reads
  gate.resolve()
  await delay(40)
  assert.ok(duringStall <= 1, `polls stacked: ${duringStall} readdir calls while one was stalled`)
})
