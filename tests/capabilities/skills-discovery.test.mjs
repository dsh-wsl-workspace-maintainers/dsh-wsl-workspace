import { test } from 'node:test'
import assert from 'node:assert/strict'
import { posix } from 'node:path'
import { WslSkillsProvider } from '../../src/host/wsl-skills.ts'

const WORKSPACE = '/home/tester/workspace'
const unc = linux => `\\\\wsl.localhost\\Ubuntu${linux.replaceAll('/', '\\')}`
const markdown = name => `---\nname: ${name}\ndescription: ${name} description\n---\nBody for ${name}.\n`

class Tree {
  nodes = new Map([['/', { kind: 'directory', children: new Map() }]])

  directory (path) {
    const normalized = posix.normalize(path)
    if (this.nodes.has(normalized)) return
    const parent = posix.dirname(normalized)
    this.directory(parent)
    const node = { kind: 'directory', children: new Map() }
    this.nodes.set(normalized, node)
    this.nodes.get(parent).children.set(posix.basename(normalized), normalized)
  }

  file (path, content) {
    this.directory(posix.dirname(path))
    this.nodes.set(path, { kind: 'file', content })
    this.nodes.get(posix.dirname(path)).children.set(posix.basename(path), path)
  }

  skill (project, relative, name) {
    this.file(posix.join(project, '.dsh', 'skills', relative), markdown(name))
  }

  io () {
    const linuxOf = value => value.replaceAll('\\', '/').replace(/^\/\/wsl\.localhost\/[^/]+/i, '') || '/'
    const readable = value => {
      const node = this.nodes.get(linuxOf(value))
      if (node === undefined) throw new Error(`ENOENT: ${value}`)
      return node
    }
    return {
      readdir: async value => {
        const node = readable(value)
        if (node.kind !== 'directory') throw new Error(`ENOTDIR: ${value}`)
        return [...node.children.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([name, path]) => ({
          name,
          isDirectory: () => this.nodes.get(path).kind === 'directory',
          isFile: () => this.nodes.get(path).kind === 'file',
          isSymbolicLink: () => false,
        }))
      },
      readFile: async value => {
        const node = readable(value)
        if (node.kind !== 'file') throw new Error(`EISDIR: ${value}`)
        return node.content
      },
      stat: async value => {
        const node = readable(value)
        return { isDirectory: () => node.kind === 'directory', mtimeMs: 1, size: node.content?.length ?? 0 }
      },
    }
  }
}

function install (t, tree) {
  const lifecycle = new AbortController()
  const provider = new WslSkillsProvider({ signal: lifecycle.signal, invalidate: () => {} }, tree.io(), 10, 1_000_000)
  t.after(() => lifecycle.abort())
  return provider
}

test('non-WSL workspaces have no skill catalog', async t => {
  const provider = install(t, new Tree())
  for (const cwd of [undefined, '', 'relative/path', '/home/tester/project']) {
    assert.deepEqual(await provider.list({ cwd }), [])
  }
})

test('nested projects below the nearest Git root join the catalog', async t => {
  const tree = new Tree()
  tree.file(`${WORKSPACE}/.git`, 'gitdir: elsewhere\n')
  tree.skill(WORKSPACE, 'root.md', 'root')
  const project = `${WORKSPACE}/projects/app`
  tree.directory(`${project}/.git`)
  tree.skill(project, 'app.md', 'app')
  tree.skill(`${project}/packages/core`, 'core/SKILL.md', 'core')
  const provider = install(t, tree)
  const skills = await provider.list({ cwd: unc(`${project}/src/deep`) })
  assert.deepEqual(skills.map(skill => skill.name).sort(), ['app', 'core'])
})
