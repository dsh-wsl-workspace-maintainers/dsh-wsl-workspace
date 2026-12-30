// Host-side framing, matching and renderer parity. Keep the real DSH
// retainers and presenters as independent oracles for WSL output.
import { sessionDirectory, jobDirectory } from '../src/shared/session-directory.ts'
import { buildSessionSpec, PROBE_CONFIG } from '../src/host/wsl-bash-tool.ts'
import { worktreeCommand } from '../src/host/wsl-worktree-context.ts'
import { backendCwd } from '../src/host/wsl-terminal-tool.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { workspaceStore } from './support/workspace-store.ts'
import { fakeContext } from './support/fake-context.ts'
import { ItemRetainer } from '@deepseek-ai/dsh-output-retention'
import {
  formatGlobOutput, formatGrepOutput, presentGlobResult, presentGrepResult, sampleAcrossTopLevel,
} from '@deepseek-ai/dsh-tool-fs-search'
import {
  apply, buildWslArgv, capMetaBytes, displayPath, expandBraces, globCardPage, globSearchMeta,
  globToRegExp, grepSearchMeta, linuxTarget, matchGlob, normalizeSpill, parseGlobRecords,
  parseGrepRecords, renderGlobText, renderGrepText, resolveTarget, retainMatches, retainPaths,
} from '../src/host/wsl-search.ts'

const CONFIG = {
  grepMaxMatches: 250, grepMaxLineBytes: 2000, globMaxResults: 100, sampleOverCapGlobResults: false,
  searchMetaMaxBytes: 65536, rawOutputMaxBytes: 20_000_000, timeoutMs: 30_000, wslPath: 'wsl.exe',
}

const match = (path: string, lineNumber: number, line: string) => ({ path, lineNumber, line })
const sample = () => [match('src/a.ts', 3, 'one'), match('src/a.ts', 9, 'two'), match('lib/b.ts', 4, 'three')]

describe('parseGrepRecords', () => {
  // GNU grep separates path and line number with NUL. A newline can be part of a path.
  function grep(bytes: string, ...rows: ReturnType<typeof match>[]) {
    assert.deepEqual(parseGrepRecords(Buffer.from(bytes)), rows)
  }
  it('frames path, line number and text around colons, spaces and NULs', () => {
    grep('/ws/a file.txt\u000012:needs: a colon\n/ws/ünï.txt\u00003:中文 ünïcode\n',
      match('/ws/a file.txt', 12, 'needs: a colon'), match('/ws/ünï.txt', 3, '中文 ünïcode'))
  })
  it('keeps a newline inside a path addressable', () => {
    grep('/ws/od\nd name.txt\u00007:body\n', match('/ws/od\nd name.txt', 7, 'body'))
  })
  it('drops a truncated tail and an empty stream without losing earlier matches', () => {
    grep('')
    grep('/ws/a.txt\u00001:one\n/ws/b.txt\u0000', match('/ws/a.txt', 1, 'one'))
  })
})

describe('parseGlobRecords', () => {
  function glob(bytes: string, mode: 'gnu' | 'plain', root: string, ...files: [string, number][]) {
    assert.deepEqual(parseGlobRecords(Buffer.from(bytes)), {
      mode, root, files: files.map(([path, mtimeMs]) => ({ path, mtimeMs })),
    })
  }
  it('reads the GNU listing with modification times', () => {
    glob('G/ws\0', 'gnu', '/ws')
    glob('G/ws\u00001700000000.500000000\t/ws/a.txt\u00001700000001.250000000\t/ws/b c.txt\0',
      'gnu', '/ws', ['/ws/a.txt', 1_700_000_000_500], ['/ws/b c.txt', 1_700_000_001_250])
  })
  it('keeps a root whose own name contains a newline in one piece', () => {
    glob('G/ws/od\nd dir\u00001700000000.000000000\t/ws/od\nd dir/a.txt\0',
      'gnu', '/ws/od\nd dir', ['/ws/od\nd dir/a.txt', 1_700_000_000_000])
  })
  it('reads the plain fallback listing without times', () => {
    glob('P/ws\0/ws/a.txt\0/ws/b.txt\0', 'plain', '/ws', ['/ws/a.txt', 0], ['/ws/b.txt', 0])
  })
  it('tolerates an empty or headerless stream', () => {
    glob('', 'plain', '')
    glob('G', 'gnu', '')
  })
})

describe('glob matching', () => {
  function cases(matches: (pattern: string, path: string) => boolean, ...rows: [string, string, boolean][]) {
    for (const [pattern, path, expected] of rows) assert.equal(matches(pattern, path), expected, pattern + ' on ' + path)
  }
  it('expands brace alternations', () => {
    assert.deepEqual(expandBraces('*.{js,jsx}'), ['*.js', '*.jsx'])
    assert.deepEqual(expandBraces('src/*.{a,b}.{c,d}'), ['src/*.a.c', 'src/*.a.d', 'src/*.b.c', 'src/*.b.d'])
    assert.deepEqual(expandBraces('plain.ts'), ['plain.ts'])
  })
  it('translates star, globstar, question mark, classes and braces', () => {
    cases((pattern, path) => globToRegExp(pattern).test(path),
      ['*', 'a/b', false], ['src/*.ts', 'src/a.ts', true], ['src/*.ts', 'src/deep/a.ts', false],
      ['**/*.ts', 'a.ts', true], ['**/*.ts', 'deep/nested/a.ts', true],
      ['a?c', 'abc', true], ['a?c', 'a/c', false],
      ['file[0-9].txt', 'file7.txt', true], ['file[!0-9].txt', 'filea.txt', true],
      ['*.{js,jsx}', 'a.jsx', true], ['a.b', 'axb', false])
  })
  it('matches a basename when the pattern carries no separator, a path otherwise', () => {
    cases(matchGlob, ['*.ts', 'src/deep/a.ts', true], ['src/*.ts', 'src/deep/a.ts', false],
      ['src/*.ts', 'src/a.ts', true], ['!*.md', 'src/a.ts', true], ['!*.md', 'src/a.md', false])
  })
})

describe('displayPath', () => {
  it('relativizes inside the workdir and keeps outside paths absolute', () => {
    assert.equal(displayPath('/ws/src/a.ts', '/ws'), 'src/a.ts')
    assert.equal(displayPath('/ws', '/ws'), '.')
    assert.equal(displayPath('/other/a.ts', '/ws'), '/other/a.ts')
    assert.equal(displayPath('/ws-sibling/a.ts', '/ws'), '/ws-sibling/a.ts')
  })
})

describe('retention', () => {
  const matches = [1, 2, 3].map(index => ({ path: '/ws/a.txt', lineNumber: index, line: `line ${index}` }))

  it('matches the host suite\u2019s own ItemRetainer outcome', () => {
    for (const maxItems of [2, 5]) {
      const reference = new ItemRetainer({ kind: 'head', maxItems })
      for (const item of matches) reference.push(item)
      assert.deepEqual(retainMatches(matches, maxItems, 2000), reference.finish())
    }
  })
  it('previews an over-long line inside the retention pass', () => {
    const retained = retainMatches([match('/ws/a.txt', 1, 'x'.repeat(30))], 250, 10)
    assert.equal(retained.items[0]?.line, 'xxxxxxxxxx (line truncated)')
  })

  it('caps a path list', () => {
    assert.deepEqual(retainPaths(['a', 'b', 'c'], 2), {
      items: ['a', 'b'], truncated: true, seen: 3, kept: 2, omitted: { kind: 'exact', count: 1 },
    })
    assert.deepEqual(retainPaths(['a'], 2).omitted, { kind: 'none' })
  })
})

describe('model-facing renderers', () => {
  function grep(maxMatches: number) {
    const matches = sample()
    const caps = { maxMatches, maxLineBytes: 2000 }
    const text = () => renderGrepText(matches, caps)
    assert.equal(text(), formatGrepOutput(retainMatches(matches, maxMatches, 2000), undefined))
    return text
  }
  it('renders grep exactly like the host suite when nothing is capped', () => {
    const render = grep(250)
    assert.equal(render().startsWith('Found 3 matches'), true)
  })
  it('renders grep exactly like the host suite when capped', () => {
    const render = grep(2)
    assert.equal(render().startsWith('Found 2 of 3 matches'), true)
    assert.equal(render().includes('The complete result could not be saved'), true)
  })
  it('words an empty grep result like the host suite', () => {
    assert.equal(renderGrepText([], { maxMatches: 250, maxLineBytes: 2000 }), 'No matches found')
  })

  it('treats the inline cap as inclusive: exactly maxResults is not a capped page', () => {
    // A <= to < mutation previously passed both sides while breaking equality.
    const head = { maxResults: 3, sampleOverCapGlobResults: false }
    assert.equal(renderGlobText(['a', 'b', 'c'], head, '.'), 'a\nb\nc',
      'exactly maxResults is the inline page, with no capped footer')
    assert.match(renderGlobText(['a', 'b', 'c', 'd'], head, '.') ?? '', new RegExp('\\(Showing 3 of 4 paths'),
      'one over the cap is a capped page')
    assert.deepEqual(globCardPage(['a', 'b', 'c'], head, '.'), { items: ['a', 'b', 'c'], truncated: false },
      'and the card agrees with the text at the same boundary')
  })

  it('renders glob exactly like the host suite in both cap modes', () => {
    const paths = ['a', 'b', 'c', 'd', 'e']
    const head = { maxResults: 3, sampleOverCapGlobResults: false }
    const sampled = { maxResults: 3, sampleOverCapGlobResults: true }
    assert.equal(renderGlobText(paths, head, '.'), `${['a', 'b', 'c'].join('\n')}\n\n(Showing 3 of 5 paths. The complete result could not be saved; narrow pattern or path to see more.)`)
    assert.equal(
      renderGlobText(paths, sampled, '.'),
      formatGlobOutput(sampleAcrossTopLevel(paths, 3, '.'), 5, undefined),
    )
    assert.equal(renderGlobText(paths.slice(0, 2), head, '.'), 'a\nb')
    assert.equal(renderGlobText([], head, '.'), 'No files found')
    assert.deepEqual(globCardPage(paths, head, '.'), { items: ['a', 'b', 'c'], truncated: true })
    assert.deepEqual(globCardPage(paths.slice(0, 2), head, '.'), { items: ['a', 'b'], truncated: false })
    assert.deepEqual(globCardPage(paths, sampled, '.'), { items: sampleAcrossTopLevel(paths, 3, '.').items, truncated: true })
  })
})

describe('search-card metadata', () => {
  it('narrows back into a search view through the host suite\u2019s own reader', () => {
    const matches = sample()
    const meta = grepSearchMeta(retainMatches(matches, 250, 2000), 65536)
    const result = { content: [], isError: false, meta }
    const view = presentGrepResult({ pattern: 'x' }, result)
    assert.deepEqual(view, {
      card: 'search',
      shape: 'matches',
      files: [
        { path: 'src/a.ts', matches: [{ lineNumber: 3, line: 'one' }, { lineNumber: 9, line: 'two' }] },
        { path: 'lib/b.ts', matches: [{ lineNumber: 4, line: 'three' }] },
      ],
      truncated: false,
      total: 3,
    })
    assert.equal(presentGrepResult({ pattern: 'x' }, { ...result, meta: { shape: 'nope' } }), undefined)
  })

  it('projects a glob card the host suite\u2019s reader accepts', () => {
    const view = presentGlobResult({ pattern: 'x' }, { content: [], isError: false, meta: globSearchMeta(retainPaths(['a', 'b'], 1), 65536) })
    assert.deepEqual(view, { card: 'search', shape: 'paths', paths: ['a'], truncated: true, total: 2 })
  })

  it('drops trailing groups to fit the metadata budget but never empties the card', () => {
    const long = { path: 'src/a.ts', lineNumber: 1, line: `${'x'.repeat(400)}` }
    const meta = grepSearchMeta(retainMatches([long, long, long], 250, 2000), 500)
    assert.equal(meta.truncated, true)
    assert.equal(meta.total, 3)
    assert.ok('files' in meta, 'a matches-shaped meta carries its groups')
    assert.equal(meta.files.length, 1)
    const single = capMetaBytes({ shape: 'paths', paths: ['x'.repeat(500)], truncated: false, total: 1 }, 10)
    assert.ok('paths' in single, 'a paths-shaped meta carries its paths')
    assert.equal(single.paths.length, 1, 'one oversized item survives rather than emptying the card')
  })
})

describe('target and argv resolution', () => {
  it('resolves a WSL UNC cwd into its distribution and Linux workdir', () => {
    const target = resolveTarget('\\\\wsl.localhost\\Ubuntu\\home\\mille\\ws', undefined)
    assert.equal(target?.distro, 'Ubuntu')
    assert.equal(target?.linuxCwd, '/home/mille/ws')
  })

  it('refuses a cwd that names no world at all', () => {
    // #86: an absolute drive path is a workspace. Missing and relative paths are not.
    assert.equal(resolveTarget(undefined, undefined), undefined)
    assert.equal(resolveTarget('', undefined), undefined)
    assert.equal(resolveTarget('home/mille/ws', undefined), undefined, 'a relative cwd names no world')
  })

  it('resolves a registered drive-letter workspace from its registration (issue #86)', t => {
    // A synthetic drive registration supplies both distro and username without 9P.
    workspaceStore(t, { 'f:\\techenergy\\code\\scanner': { distro: 'Ubuntu-24.04', username: 'linte' } })
    const target = resolveTarget('F:\\TechEnergy\\Code\\Scanner', undefined)
    assert.equal(target?.distro, 'Ubuntu-24.04', 'the registered distribution, not whatever the registry calls default')
    assert.equal(target?.linuxCwd, '/mnt/f/TechEnergy/Code/Scanner', 'the same translation the file tools apply')
    assert.equal(target?.username, 'linte', 'the stored run-as user, symmetric with the UNC branch')
  })

  it('keeps the distribution chain of its sibling providers for a drive cwd', t => {
    workspaceStore(t, { 'f:\\proj': { distro: 'Ubuntu-24.04' } })
    assert.equal(resolveTarget('F:\\proj', 'Debian')?.distro, 'Debian', 'the row config wins over the registration')
    assert.equal(resolveTarget('F:\\proj', '   ')?.distro, 'Ubuntu-24.04', 'a blank config is no config')
    const stored = resolveTarget('F:\\proj', undefined)
    assert.equal(stored?.linuxCwd, '/mnt/f/proj')
    assert.equal('username' in (stored ?? {}), false, 'no stored user means the distribution default, stated by absence not by an empty string')
  })

  it('uses the configured or default distribution for a Linux-absolute cwd', () => {
    const configured = resolveTarget('/home/mille/ws', 'Debian')
    assert.equal(configured?.distro, 'Debian')
    assert.equal(configured?.linuxCwd, '/home/mille/ws')
  })

  it('maps a UNC target back to its Linux spelling', () => {
    assert.equal(linuxTarget('\\\\wsl.localhost\\Ubuntu\\home\\mille\\ws'), '/home/mille/ws')
    assert.equal(linuxTarget('//wsl$/Ubuntu/home', 'ubuntu'), '/home')
    assert.throws(() => linuxTarget('//wsl$/Alpine/home', 'Debian'), /Alpine.*Debian/)
    assert.equal(linuxTarget('src'), 'src')
    assert.equal(linuxTarget(undefined), '')
  })

  it('maps a Windows drive path to the /mnt form the file tools also open', () => {
    // A bare drive letter is drive-relative and passes through unchanged.
    for (const [path, expected] of [
      ['D:\\ProgramData\\proj', '/mnt/d/ProgramData/proj'], ['c:/Users/me', '/mnt/c/Users/me'],
      ['D:\\', '/mnt/d'], ['/already/linux', '/already/linux'], ['D:', 'D:'],
    ] as const) assert.equal(linuxTarget(path), expected, path)
  })

  it('passes every model value as its own argv element after the fixed script', () => {
    const target = { distro: 'Ubuntu', linuxCwd: '/home/mille/ws', username: 'mille' }
    const script = 'set -u; exit 0'
    const values = ['a $(rm -rf /) b', '*.{ts,js}', '', '20000001']
    const argv = buildWslArgv(target, script, values)
    assert.deepEqual(argv.slice(0, 5), ['-d', 'Ubuntu', '-u', 'mille', '--cd'])
    assert.equal(argv[5], '/home/mille/ws')
    assert.deepEqual(argv.slice(6, 11), ['-e', 'bash', '-c', script, 'dsh'])
    assert.deepEqual(argv.slice(11), values)
    assert.equal(argv.includes('a $(rm -rf /) b'), true, 'the value stays one intact element')
  })

  it('omits the user flag when the workspace stores none', () => {
    assert.equal(buildWslArgv({ distro: 'Ubuntu', linuxCwd: '/ws' }, 'exit 0', []).includes('-u'), false)
  })
})

describe('apply', () => {
  interface SchemaNode {
    type?: string
    additionalProperties?: boolean
    properties?: Record<string, SchemaNode>
  }
  interface FakeTool {
    name: string
    description: string
    timeoutMs: number
    parameters: { required?: string[]; properties?: Record<string, { description?: string }> }
    output: { schema: SchemaNode; render(args: unknown, value: unknown): Array<{ text: string }> }
    presentCall(args: unknown): { title?: string }
    execute(args: unknown, exec: unknown): Promise<unknown>
  }

  // Pass undefined explicitly to test a world row with no config block.
  function registry(config: Parameters<typeof apply>[1], checkDefaults = false) {
    const tools = new Map<string, FakeTool>()
    const ctx = fakeContext({ tools: { register: (tool: FakeTool) => tools.set(tool.name, tool) }, spillStore: undefined })
    if (checkDefaults) assert.doesNotThrow(() => apply(ctx, config))
    else apply(ctx, config)
    function get(name: string) {
      const tool = tools.get(name)
      assert.ok(tool !== undefined, `${name} was not registered`)
      return tool
    }
    return { get, names: [...tools.keys()] }
  }

  it('registers exactly the grep and glob tools with WSL-honest descriptions', () => {
    const { names, get } = registry(CONFIG)
    assert.deepEqual(names, ['grep', 'glob'])
    const grep = get('grep')
    assert.deepEqual(grep.parameters.required, ['pattern'])
    assert.deepEqual(Object.keys(grep.parameters.properties ?? {}), ['pattern', 'path', 'include'])
    assert.equal(grep.parameters.properties?.pattern?.description?.includes('GNU grep -E'), true)
    assert.equal(grep.parameters.properties?.include?.description?.includes('relative to the search root'), true)
    assert.equal(grep.description.includes('GNU grep extended regular expression'), true)
    assert.equal(grep.timeoutMs, CONFIG.timeoutMs)
    const glob = get('glob')
    assert.deepEqual(glob.parameters.required, ['pattern'])
    assert.equal(glob.description.includes('oldest first'), true)
    assert.equal(typeof grep.presentCall, 'function')
    assert.deepEqual(grep.presentCall({ pattern: 'foo', path: 'src', include: '*.ts' }).title, 'Grep foo in src (*.ts)')
    assert.deepEqual(glob.presentCall({ pattern: '**/*.ts' }).title, 'Glob **/*.ts')
    assert.deepEqual(Object.keys(grep.output).sort(), ['presentationMeta', 'render', 'schema'])
  })

  it('rejects cross-distribution grep and glob before starting the search', async () => {
    const { get } = registry({ ...CONFIG, wslPath: 'must-never-start' })
    const exec = { agent: { session: { header: { cwd: '//wsl$/Ubuntu/work' } } } }
    for (const name of ['grep', 'glob']) {
      await assert.rejects(get(name).execute({ pattern: 'x', path: '//wsl$/Debian/work' }, exec), /Debian.*Ubuntu/)
    }
  })

  it('does nothing when the tools registry is absent', () => {
    assert.doesNotThrow(() => apply(fakeContext({}), CONFIG))
  })

  it('does not refuse a drive-letter session cwd (issue #86)', async t => {
    // A deliberately missing executable distinguishes reaching spawn from
    // incorrectly refusing a registered drive-letter workspace.
    workspaceStore(t, { 'f:\\techenergy\\code\\scanner': { distro: 'Ubuntu-24.04' } })
    const { get } = registry({ ...CONFIG, wslPath: 'dsh-issue-86-no-such-command' })
    const exec = { agent: { session: { header: { cwd: 'F:\\TechEnergy\\Code\\Scanner' } } }, signal: undefined }
    for (const name of ['grep', 'glob']) {
      let message = ''
      try { await get(name).execute({ pattern: 'x' }, exec) }
      catch (error) { message = (error as Error).message }
      assert.equal(message.includes('only available in a WSL workspace session'), false, `${name} refused a WSL drive workspace`)
      assert.equal(message.includes('dsh-issue-86-no-such-command'), true, `${name} never reached the distribution spawn: ${message}`)
    }
  })

  it('mounts with schema defaults when the row carries no config at all', () => {
    const { names, get } = registry(undefined, true)
    assert.deepEqual(names, ['grep', 'glob'])
    assert.equal(get('grep').timeoutMs, CONFIG.timeoutMs)
    assert.deepEqual(get('grep').parameters.required, ['pattern'])
    assert.deepEqual(registry({}).names, ['grep', 'glob'])
  })

  it('declares a spill schema a backend\u2019s own SpillRef satisfies', () => {
    // A closed schema would reject the backend's own bytes field.
    const { get } = registry(CONFIG)
    for (const name of ['grep', 'glob']) {
      const spill = get(name).output.schema.properties?.spill
      assert.ok(spill !== undefined, `${name} declares a spill field`)
      assert.equal(spill.type, 'object')
      assert.equal(spill.additionalProperties, true)
      assert.deepEqual(Object.keys(spill.properties ?? {}).sort(), ['locator', 'retrievalHint'])
    }
    assert.deepEqual(
      normalizeSpill({ locator: 'spill://x', bytes: 12, retrievalHint: 'read it' }),
      { locator: 'spill://x', bytes: 12, retrievalHint: 'read it' },
    )
    assert.equal(normalizeSpill(undefined), undefined)
    assert.equal(normalizeSpill({ bytes: 1 }), undefined, 'a reference with no locator is not renderable')
    assert.deepEqual(normalizeSpill({ locator: 'spill://x' })?.retrievalHint, '')
  })

  it('renders a capped result through a spill reference the backend supplied', () => {
    const { get } = registry(CONFIG)
    const grep = get('grep')
    const matches = Array.from({ length: 300 }, (_, index) => ({ path: 'a.ts', lineNumber: index + 1, line: 'x' }))
    const spill = { locator: 'spill://session/grep-results.txt', bytes: 10, retrievalHint: 'Read it with the read tool.' }
    const rendered = grep.output.render({ pattern: 'x' }, { matches, spill }).map(part => part.text).join('\n')
    assert.equal(rendered.includes('Full grep result stored at: spill://session/grep-results.txt. Read it with the read tool.'), true)
    assert.equal(rendered.startsWith('Found 250 of 300 matches'), true)
  })
})

it('linked checkout lookups inherit the workspace account but never switch users on a move', t => {
  const root = '\\\\wsl.localhost\\Ubuntu\\home\\sample'
  const tree = root + '\\.agents\\worktrees\\first'
  const other = root + '\\.agents\\worktrees\\second'
  workspaceStore(t, { [root]: { username: 'daemon' }, [other]: { username: 'nobody' } })
  const session = { header: { cwd: root } }
  let current = tree
  const ctx = fakeContext({ workingDirectory: { get: () => current } })
  assert.equal(resolveTarget(sessionDirectory(ctx, session), undefined, root)?.username, 'daemon')
  assert.equal(resolveTarget(jobDirectory(tree, 'docs'), undefined, root)?.username, 'daemon')
  assert.equal(resolveTarget(root + '\\ordinary-project', undefined)?.username, undefined)
  current = other
  assert.throws(() => sessionDirectory(ctx, session), /distribution or user/)
  assert.throws(() => jobDirectory(tree, '../second'), /distribution or user/)
})

const registered = '\\\\wsl.localhost\\Ubuntu\\home\\Project'
const alias = '//wsl$/ubuntu/home/Project'
for (const [name, root, folder, ambient, configured] of [
  ['legacy share and distro case', alias, '.agents/worktrees', '', ''],
  ['custom pool', registered, 'trees', '', ''],
  ['foreign host user', registered, '.agents/worktrees', 'Debian', ''],
  ['foreign host and configured distro', registered, '.agents/worktrees', 'Debian', 'Debian'],
  ['same distro, different host account', registered, 'trees', 'ubuntu', ''],
] as const) {
  it('Git, persistent Bash and search agree on the checkout and user: ' + name, t => {
    workspaceStore(t, { [registered]: { username: 'daemon' } })
    const saved = [process.env.DSH_WSL_DISTRO, process.env.DSH_WSL_USER]
    try {
      process.env.DSH_WSL_DISTRO = ambient
      process.env.DSH_WSL_USER = ambient ? 'nobody' : ''
      const tree = root + '/' + folder + '/topic'
      const cwd = sessionDirectory(fakeContext({ workingDirectory: { get: () => tree } }), { header: { cwd: root } })
      assert.equal(cwd, tree)
      const git = worktreeCommand(tree, ['git', 'status'], {})
      const bash = buildSessionSpec({ ...PROBE_CONFIG, distro: configured }, root, 'review', cwd)!
      const search = resolveTarget(cwd, configured, root)!
      const expected = ['ubuntu', 'daemon', '/home/Project/' + folder + '/topic']
      for (const argv of [git, bash.argv]) {
        const at = (flag: string) => argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined
        assert.deepEqual([at('-d')?.toLowerCase(), at('-u'), at('--cd')], expected)
      }
      assert.deepEqual([search.distro.toLowerCase(), search.username, search.linuxCwd], expected)
      assert.equal(bash.env.DSH_WSL_USER, 'daemon')
    } finally {
      for (const [i, key] of ['DSH_WSL_DISTRO', 'DSH_WSL_USER'].entries()) {
        if (saved[i] === undefined) delete process.env[key]
        else process.env[key] = saved[i]
      }
    }
  })
}

it('refuses a foreign explicit UNC target before translation for search, jobs and terminals', () => {
  const foreign = '//wsl$/Debian/home/Project'
  assert.throws(() => linuxTarget(foreign, 'Ubuntu'), /Debian.*Ubuntu/)
  assert.throws(() => backendCwd(foreign, registered), /Debian.*Ubuntu/)
  assert.throws(() => jobDirectory(registered, foreign), /distribution or user/)
  assert.equal(linuxTarget(alias, 'Ubuntu'), '/home/Project')
})

it('does not import a foreign ambient user into an unregistered UNC, or fold Linux case', t => {
  workspaceStore(t, { [registered]: { username: 'daemon' } })
  const saved = [process.env.DSH_WSL_DISTRO, process.env.DSH_WSL_USER]
  try {
    process.env.DSH_WSL_DISTRO = 'Debian'
    process.env.DSH_WSL_USER = 'nobody'
    const other = alias.toLowerCase()
    assert.equal(worktreeCommand(other, ['git', 'status'], {}).includes('-u'), false)
    assert.equal(buildSessionSpec({ ...PROBE_CONFIG, distro: '' }, other)!.argv.includes('-u'), false)
    assert.equal(resolveTarget(other, undefined)?.username, undefined)
  } finally {
    for (const [i, key] of ['DSH_WSL_DISTRO', 'DSH_WSL_USER'].entries()) {
      if (saved[i] === undefined) delete process.env[key]
      else process.env[key] = saved[i]
    }
  }
})
