/** Offline discovery locks for WSL search framing, caps, spill/card contracts and issue #86. */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ItemRetainer } from '@deepseek-ai/dsh-output-retention'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  formatGlobOutput,
  formatGrepOutput,
  presentGlobResult,
  presentGrepResult,
  sampleAcrossTopLevel,
} from '@deepseek-ai/dsh-tool-fs-search'
import {
  apply,
  capMetaBytes,
  globCardPage,
  globSearchMeta,
  grepSearchMeta,
  normalizeSpill,
  parseGlobRecords,
  parseGrepRecords,
  renderGlobText,
  renderGrepText,
  retainMatches,
  retainPaths,
} from '../src/host/wsl-search.ts'
import { fakeContext } from './support/fake-context.ts'

const CONFIG = {
  grepMaxMatches: 250,
  grepMaxLineBytes: 2000,
  globMaxResults: 100,
  sampleOverCapGlobResults: false,
  searchMetaMaxBytes: 65536,
  rawOutputMaxBytes: 20_000_000,
  timeoutMs: 30_000,
  wslPath: 'wsl.exe',
}

/** Give drive-path resolution a deterministic registration without touching the real store. */
async function withStore(entries: Record<string, { distro: string; username?: string }>, run: () => Promise<void>): Promise<void> {
  const previous = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), 'dsh-wsl-search-store-'))
  try {
    writeFileSync(join(home, 'wsl-workspaces.json'), JSON.stringify(entries))
    process.env.DSH_HOME = home
    await run()
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
}

function registry() {
  const tools = new Map<string, ToolDefinition>()
  return {
    tools,
    ctx: fakeContext({ tools: { register: (tool: ToolDefinition) => tools.set(tool.name, tool) }, spillStore: undefined }),
  }
}

function mustGet(tools: Map<string, ToolDefinition>, name: string): ToolDefinition {
  const tool = tools.get(name)
  assert.ok(tool, `${name} was not registered`)
  return tool
}

describe('record framing', () => {
  // @risk S-SEARCH/parse-nul rep=encoding:nul role=assert
  it('parses NUL-framed, multi-byte grep records and drops only a truncated tail', () => {
    const stdout = Buffer.from('/ws/a file.txt\u000012:needs: a colon\n/ws/ünï.txt\u00003:中文 ünïcode\n/ws/od\nd name.txt\u00007:body\n/ws/tail\u0000', 'utf8')
    assert.deepEqual(parseGrepRecords(stdout), [
      { path: '/ws/a file.txt', lineNumber: 12, line: 'needs: a colon' },
      { path: '/ws/ünï.txt', lineNumber: 3, line: '中文 ünïcode' },
      { path: '/ws/od\nd name.txt', lineNumber: 7, line: 'body' },
    ])
    assert.deepEqual(parseGrepRecords(Buffer.alloc(0)), [])
  })

  it('keeps GNU glob roots and complete records, tolerating fallback and truncated input', () => {
    const gnu = 'G/ws/od\nd dir\u00001700000000.500000000\t/ws/od\nd dir/a.txt\u0000truncated'
    assert.deepEqual(parseGlobRecords(Buffer.from(gnu, 'utf8')), {
      mode: 'gnu', root: '/ws/od\nd dir',
      files: [{ path: '/ws/od\nd dir/a.txt', mtimeMs: 1_700_000_000_500 }],
    })
    assert.deepEqual(parseGlobRecords(Buffer.from('P/ws\u0000/ws/a.txt\u0000', 'utf8')), {
      mode: 'plain', root: '/ws', files: [{ path: '/ws/a.txt', mtimeMs: 0 }],
    })
    assert.deepEqual(parseGlobRecords(Buffer.alloc(0)), { mode: 'plain', root: '', files: [] })
    assert.deepEqual(parseGlobRecords(Buffer.from('G', 'utf8')), { mode: 'gnu', root: '', files: [] })
  })
})

describe('host renderer and card contract', () => {
  const matches = [
    { path: 'src/a.ts', lineNumber: 3, line: 'one' },
    { path: 'src/a.ts', lineNumber: 9, line: 'two' },
    { path: 'lib/b.ts', lineNumber: 4, line: 'three' },
  ]

  it('retains and renders grep exactly as the host package does', () => {
    const reference = new ItemRetainer({ kind: 'head', maxItems: 2 })
    for (const match of matches) reference.push(match)
    const retained = retainMatches(matches, 2, 2000)
    assert.deepEqual(retained, reference.finish())
    assert.equal(renderGrepText(matches, { maxMatches: 2, maxLineBytes: 2000 }), formatGrepOutput(retained, undefined))
    assert.equal(renderGrepText([], { maxMatches: 2, maxLineBytes: 2000 }), 'No matches found')
  })

  it('renders sampled glob pages and projects both card shapes through host readers', () => {
    const paths = ['top/a', 'top/b', 'other/c', 'other/d']
    const sampled = { maxResults: 2, sampleOverCapGlobResults: true }
    const sample = sampleAcrossTopLevel(paths, 2, '.')
    assert.equal(renderGlobText(paths, sampled, '.'), formatGlobOutput(sample, paths.length, undefined))
    assert.deepEqual(globCardPage(paths, sampled, '.'), { items: sample.items, truncated: true })
    const result = { content: [], isError: false }
    assert.deepEqual(presentGrepResult({ pattern: 'x' }, {
      ...result, meta: grepSearchMeta(retainMatches(matches, 250, 2000), 65536),
    }), {
      card: 'search', shape: 'matches', total: 3, truncated: false,
      files: [
        { path: 'src/a.ts', matches: [{ lineNumber: 3, line: 'one' }, { lineNumber: 9, line: 'two' }] },
        { path: 'lib/b.ts', matches: [{ lineNumber: 4, line: 'three' }] },
      ],
    })
    assert.deepEqual(presentGlobResult({ pattern: 'x' }, {
      ...result, meta: globSearchMeta(retainPaths(paths, 2), 65536),
    }), { card: 'search', shape: 'paths', paths: paths.slice(0, 2), truncated: true, total: 4 })
  })

  it('preserves partial card groups and one oversized item under the metadata budget', () => {
    const long = { path: 'src/a.ts', lineNumber: 1, line: 'x'.repeat(400) }
    const meta = grepSearchMeta(retainMatches([long, { ...long, path: 'src/b.ts' }, { ...long, path: 'src/c.ts' }], 250, 2000), 500)
    assert.equal(meta.shape, 'matches')
    assert.equal(meta.truncated, true)
    assert.equal(meta.total, 3)
    assert.equal(meta.files.length, 1)
    const single = capMetaBytes({ shape: 'paths', paths: ['x'.repeat(500)], truncated: false, total: 1 }, 10)
    assert.equal(single.shape, 'paths')
    assert.equal(single.paths.length, 1)
  })
})

describe('glob cap regression lock', () => {
  // @risk S-SEARCH/caps rep=at:250 role=assert
  // @risk S-SEARCH/caps rep=at:250 role=negative
  it('treats max-1 and max as complete and max+1 as capped in both text and card', () => {
    const head = { maxResults: 3, sampleOverCapGlobResults: false }
    assert.equal(renderGlobText(['a', 'b'], head, '.'), 'a\nb')
    assert.equal(renderGlobText(['a', 'b', 'c'], head, '.'), 'a\nb\nc')
    assert.match(renderGlobText(['a', 'b', 'c', 'd'], head, '.'), /\(Showing 3 of 4 paths/)
    assert.deepEqual(globCardPage(['a', 'b'], head, '.'), { items: ['a', 'b'], truncated: false })
    assert.deepEqual(globCardPage(['a', 'b', 'c'], head, '.'), { items: ['a', 'b', 'c'], truncated: false })
    assert.deepEqual(globCardPage(['a', 'b', 'c', 'd'], head, '.'), { items: ['a', 'b', 'c'], truncated: true })
    assert.equal(renderGlobText([], head, '.'), 'No files found')
  })
})

describe('spill contract', () => {
  it('accepts a backend spill reference and renders it beside a partial result', () => {
    const { ctx, tools } = registry()
    apply(ctx, { ...CONFIG, grepMaxMatches: 2 })
    for (const name of ['grep', 'glob']) {
      const spill = mustGet(tools, name).output.schema.properties?.spill
      assert.equal(spill?.type, 'object')
      assert.equal(spill.additionalProperties, true)
      assert.deepEqual(Object.keys(spill.properties ?? {}).sort(), ['locator', 'retrievalHint'])
    }
    const ref = { locator: 'spill://session/grep.txt', bytes: 12, retrievalHint: 'Read it with the read tool.' }
    assert.deepEqual(normalizeSpill(ref), ref)
    assert.deepEqual(normalizeSpill({ locator: 'spill://x' })?.retrievalHint, '')
    assert.equal(normalizeSpill({ bytes: 1 }), undefined)
    const matches = [
      { path: 'a.ts', lineNumber: 1, line: 'x' },
      { path: 'a.ts', lineNumber: 2, line: 'x' },
      { path: 'a.ts', lineNumber: 3, line: 'x' },
      { path: 'a.ts', lineNumber: 4, line: 'x' },
    ]
    const rendered = mustGet(tools, 'grep').output.render({ pattern: 'x' }, { matches, spill: ref })
      .map(part => part.type === 'text' ? part.text : '').join('\n')
    assert.equal(rendered.startsWith('Found 2 of 4 matches'), true)
    assert.equal(rendered.includes(`Full grep result stored at: ${ref.locator}. ${ref.retrievalHint}`), true)
  })
})

describe('mount and drive-workspace locks', () => {
  it('mounts with defaults when config and optional services are absent', () => {
    const { ctx, tools } = registry()
    assert.doesNotThrow(() => apply(ctx, undefined))
    assert.deepEqual([...tools.keys()], ['grep', 'glob'])
    assert.equal(mustGet(tools, 'grep').timeoutMs, CONFIG.timeoutMs)
    const parameters = mustGet(tools, 'grep').parameters as { required?: string[] }
    assert.deepEqual(parameters.required, ['pattern'])
    assert.doesNotThrow(() => apply(fakeContext({}), CONFIG))
  })

  // @risk S-SEARCH/drive-cwd rep=shape:drive role=assert
  it('does not refuse a registered drive workspace (#86)', async () => {
    await withStore({ 'f:\\techenergy\\code\\scanner': { distro: 'Ubuntu-24.04' } }, async () => {
      const { ctx, tools } = registry()
      apply(ctx, { ...CONFIG, wslPath: 'dsh-search-no-such-command' })
      const exec = { agent: { session: { header: { cwd: 'F:\\TechEnergy\\Code\\Scanner' } } } } as unknown as Parameters<ToolDefinition['execute']>[1]
      for (const name of ['grep', 'glob']) {
        await assert.rejects(mustGet(tools, name).execute({ pattern: 'x' }, exec), /dsh-search-no-such-command/)
      }
    })
  })
})
