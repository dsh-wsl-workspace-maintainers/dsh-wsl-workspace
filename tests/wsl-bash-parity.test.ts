// Compare the live installed tool with our actual registration and docs/bash-parity.md.
// The installed package may be in either dependency tree or resolved by Node.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fakeContext, singleTool } from './support/fake-context.ts'
import { apply, PROBE_CONFIG } from '../src/host/wsl-bash-tool.ts'

function hostToolSource() {
  const entry = '@deepseek-ai/dsh-tool-bash/lib/index.js'
  for (const root of ['..', '../ci/deps']) {
    const path = join(import.meta.dirname, root, 'node_modules', entry)
    if (existsSync(path)) return readFileSync(path, 'utf8')
  }
  try { return readFileSync(createRequire(import.meta.url).resolve(entry), 'utf8') }
  catch { return null }
}

const host = hostToolSource()
const options = { skip: host === null && 'NOT VERIFIED: @deepseek-ai/dsh-tool-bash is not installed here' }
const ledger = readFileSync(new URL('../docs/bash-parity.md', import.meta.url), 'utf8')
const rows = ledger.split('\n').flatMap(line => {
  const row = /^\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|.*\|\s*([^|]+?)\s*\|\s*$/.exec(line)
  return row ? [{ id: row[1]!, kind: row[2]!, verdict: row[3]! }] : []
})
const api = rows.filter(row => row.kind === 'api')
const declared = new Set(api.map(row => row.id))

// A regex over the whole block would stop at the first nested schema.
function keysAt(source: string, from: number, min = 3) {
  const start = source.indexOf('{', from)
  assert.notEqual(start, -1, 'no object literal follows the anchor')
  const keys = new Set<string>()
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const char = source[i]!
    if ('{[('.includes(char)) depth++
    else if ('}])'.includes(char)) {
      if (--depth === 0) break
    } else if (depth === 1 && /[{[,:(\s]/.test(source[i - 1] ?? ' ')) {
      const key = /^([A-Za-z_][\w$]*)\s*:/.exec(source.slice(i, i + 40))?.[1]
      if (key) keys.add(key)
    }
  }
  assert.ok(keys.size >= min, `parsed only ${JSON.stringify([...keys])}`)
  return [...keys]
}

function parameters(source: string) {
  for (const { index } of source.matchAll(/parameters: \{/g)) {
    const keys = new Set(keysAt(source, index + 'parameters:'.length))
    // Spread conditionals can add several keys, e.g. sandbox_permissions and justification.
    for (let at = source.indexOf('? {', index); at >= 0 && at < index + 4_000; at = source.indexOf('? {', at + 1)) {
      for (const key of keysAt(source, at + 2, 1)) keys.add(key)
    }
    if (keys.has('command') && keys.has('description')) return [...keys]
  }
  return assert.fail('no host parameters block naming command and description')
}

type OutputArm = { properties: Record<string, { const?: unknown }> }
interface BashRegistration {
  parameters: { properties?: object }
  output: { schema: OutputArm & { oneOf?: OutputArm[] }, render(args: unknown, value: unknown): { text: string }[] }
  execute(args: unknown, execution: unknown): Promise<unknown>
}
function surface() {
  const hooks = { effect: () => () => {} }
  const tool = singleTool<BashRegistration>(tools => apply(fakeContext({ tools }, hooks), { ...PROBE_CONFIG }))
  assert.ok(tool !== undefined, 'our tool did not register')
  const schema = tool.output.schema
  const foreground = (schema.oneOf ?? [schema]).find(arm =>
    Object.values(arm.properties ?? {}).some(p => p?.const === 'foreground'))
  assert.ok(foreground !== undefined, 'no foreground arm in our own output schema')
  return {
    parameters: Object.keys(tool.parameters.properties ?? tool.parameters), fields: Object.keys(foreground.properties),
    execute: tool.execute, render: tool.output.render,
  }
}

function compare(kind: string, theirs: string[], ours: string[]) {
  const onlyTheirs = theirs.filter(key => !ours.includes(key))
  const onlyOurs = ours.filter(key => !theirs.includes(key))
  const missing = [...onlyTheirs, ...onlyOurs].map(key => kind + key).filter(id => !declared.has(id))
  assert.deepEqual(missing, [], `undocumented ${kind} difference in docs/bash-parity.md: ${JSON.stringify({ onlyTheirs, onlyOurs })}`)
}

test('the parity ledger is machine-readable and has the rows the gates need', () => {
  assert.ok(rows.length >= 10, `only ${rows.length} rows parsed from docs/bash-parity.md`)
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length, 'each id must be unique')
  for (const { id, kind } of rows) assert.ok(['api', 'behaviour'].includes(kind), `${id} has kind ${kind}`)
})

test('our declared surface differs from the installed host tool only in ways the ledger names', options, () => {
  const theirs = parameters(host!), ours = surface().parameters
  compare('param-', theirs, ours)
  for (const { id, verdict } of api.filter(row => row.id.startsWith('param-'))) {
    const key = id.slice('param-'.length)
    const differs = ours.includes(key) !== theirs.includes(key)
    assert.equal(differs, !/^aligned/.test(verdict), `${id} says "${verdict}" but the tools ${differs ? 'differ' : 'agree'}`)
  }
})

test('the foreground result carries the same fields, plus only what the ledger declares', options, () => {
  const marker = host!.indexOf('const: "foreground"')
  assert.notEqual(marker, -1, 'host foreground output arm missing')
  const start = host!.lastIndexOf('properties: {', marker)
  assert.notEqual(start, -1, 'no properties block precedes the foreground const')
  const field = (key: string) => key !== 'kind'
  compare('field-', keysAt(host!, start + 'properties:'.length).filter(field), surface().fields.filter(field))
})

test('a persistent shell refuses a foreign UNC workdir before spawning', async () => {
  const { execute } = surface()
  const agent = { session: { header: { cwd: '//wsl.localhost/Debian/repo' } } }
  await assert.rejects(execute({ command: 'pwd', description: 'cross-distro workdir', workdir: '//wsl$/Alpine/repo' }, { agent }),
    /Alpine.*Debian/)
})

test('a foreground call rejects nonpositive deadlines before starting a shell', async () => {
  const { execute } = surface()
  const execution = { signal: new AbortController().signal }
  for (const timeoutMs of [0, -1]) {
    await assert.rejects(execute({ command: 'echo acceptance', description: 'invalid deadline', timeoutMs }, execution),
      { message: 'timeoutMs must be a positive finite number' })
  }
})

// The client parses the original status sentences. The adjacent host excerpt
// once held only 74,890/250,000 lines, so identify our full stream separately.
function rendered(stderrOnly: boolean, markers: string[]) {
  const text = surface().render({}, {
    kind: 'foreground', signal: null, aborted: false, timeoutMs: 5_000, exitCode: stderrOnly ? 0 : 3, timedOut: !stderrOnly,
    stdout: stderrOnly ? { text: '', truncated: false } : { text: 'body', truncated: true, spillPath: '/tmp/dsh-spill.log' },
    stderr: stderrOnly ? { text: 'progress', truncated: true, spillPath: '/tmp/dsh-spill-stderr.log' } : { text: 'noise', truncated: false },
    notes: stderrOnly ? [] : ['[the shell was restarted]'],
  }).map(part => part.text).join('')
  for (const marker of [...markers, '[the path above holds the whole stream']) {
    assert.ok(text.includes(marker), `missing ${marker} in ${text}`)
  }
  return text
}

test('the markers the client parses are the ones we emit, in the host’s sentences', () => {
  rendered(false, ['[exit code: 3]', '[timed out after 5000ms]', '[output truncated; full output: /tmp/dsh-spill.log]',
    '[stderr]\nnoise', '[the shell was restarted]'])
})

test('a spilled stderr names its own path and says that path holds the whole stream', () => {
  const text = rendered(true, ['[stderr truncated; full output: /tmp/dsh-spill-stderr.log]'])
  assert.doesNotMatch(text, /\[output truncated; full output:/, text)
})
