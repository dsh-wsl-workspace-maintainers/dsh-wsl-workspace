// Batch diagnostic harness: one real WSL session, many "same Linux path, two observers" probes.
//
// The three-arm proved the C arm can tell "the host sees the WSL path" from "it echoes the header".
// This harness uses the same instrument at scale: every probe creates a real path inside a WSL repo,
// observes it through the world's file/search tools and through the distribution's own shell (the
// ground truth), and records a verdict. It does not fix anything and it is not a gate: it prints a
// findings table (and JSON), so a discovery pass is one run instead of one test per symptom.
//
//   node ci/diagnose.mjs                      # all groups
//   node ci/diagnose.mjs --group path,search  # one or more groups
//   node ci/diagnose.mjs --only trailing-space
//   node ci/diagnose.mjs --json D:/Temp/diagnose.json --strict
//
// Exit code is 0 unless the harness itself failed (WSL/closure missing is BLOCKED, exit 2), or
// `--strict` was passed and a probe FAILed. Findings are data, not a red gate: this is the tool that
// looks for them before anything is turned into a per-PR assertion.
//
// Needs: Windows + WSL2 + pinned closure + built lib/ (the same prerequisites as test:three-arm).
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { neutralBoundaryScenario } from '../tests/support/scenarios/neutral-boundary.mjs'
import { InProcessDriver } from '../tests/support/drivers/in-process.mjs'
import { createTelemetry } from '../tests/support/telemetry.mjs'
import { shellQuote as q } from '../tests/support/fixture-recipes.mjs'

/** Linux paths only: the probes speak the distribution's spelling, never a Windows join. */
const linuxJoin = (...parts) => parts.join('/').replace(/\/+/g, '/')

const T0 = Date.now()
const OBSERVE = 'OBSERVE'
const SCHEMA = new Set(['PASS', 'FAIL', 'OBSERVE', 'SKIP'])

function outcome (raw) {
  if (raw?.isError === true) {
    return { refused: true, code: raw.error?.info?.code ?? raw.error?.code ?? 'ERROR', message: raw.error?.message ?? 'error' }
  }
  return { refused: false, text: String(raw?.content?.[0]?.text ?? ''), value: raw?.value, meta: raw?.meta }
}

function createContext (driver, session, root) {
  let counter = 0
  const call = async (name, args) => {
    const raw = await driver.dispatchTool({
      sessionId: session.sessionId,
      calls: [{ id: `dx-${++counter}`, name, arguments: JSON.stringify(args) }],
    })
    return outcome(raw.results?.[0]?.result)
  }
  const bash = async command => {
    const result = await call('bash', { command, description: 'diagnose probe' })
    return result.refused ? { code: null, out: '', err: result.message, refused: true } : {
      code: result.value?.exitCode ?? null,
      out: String(result.value?.stdout?.text ?? ''),
      err: String(result.value?.stderr?.text ?? ''),
      refused: false,
    }
  }
  return {
    root,
    async scratch (id) {
      const dir = linuxJoin(root, `dx-${id}`)
      await bash(`mkdir -p ${q(dir)}`)
      return dir
    },
    bash,
    read: (file_path, extra = {}) => call('read', { file_path, ...extra }),
    write: (file_path, content) => call('write', { file_path, content }),
    edit: (file_path, old_string, new_string, replace_all = false) => call('edit', { file_path, old_string, new_string, replace_all }),
    glob: (pattern, path) => call('glob', { pattern, ...(path === undefined ? {} : { path }) }),
    grep: (pattern, path) => call('grep', { pattern, ...(path === undefined ? {} : { path }) }),
    service: async (method, args = []) => {
      try {
        const value = await driver.callService({ sessionId: session.sessionId, service: 'workingDirectory', method, args })
        return { refused: false, value }
      } catch (error) {
        return { refused: true, code: error?.code ?? 'ERROR', message: String(error?.message ?? error) }
      }
    },
  }
}

const PROBES = [
  // ── path names: what the shell and the tools consider "the same file" ────────────────────────────
  {
    id: 'plain-file', group: 'path', why: 'control: a plain name must read through both observers',
    async run (ctx) {
      const dir = await ctx.scratch('plain')
      await ctx.bash(`printf 'PLAIN\\n' > ${q(`${dir}/a.txt`)}`)
      const tool = await ctx.read(`${dir}/a.txt`)
      const shell = await ctx.bash(`cat ${q(`${dir}/a.txt`)}`)
      return tool.refused ? { verdict: 'FAIL', expected: 'PLAIN', observed: tool.message }
        : { verdict: tool.text.includes('PLAIN') && shell.out === 'PLAIN\n' ? 'PASS' : 'FAIL', expected: 'PLAIN', observed: tool.text.slice(0, 80) }
    },
  },
  {
    id: 'case-mismatch', group: 'path', why: 'Linux is case-sensitive; the share must not resolve another casing',
    async run (ctx) {
      const dir = await ctx.scratch('case')
      await ctx.bash(`printf 'CASE\\n' > ${q(`${dir}/case.txt`)}`)
      const tool = await ctx.read(`${dir}/CASE.TXT`)
      const shell = await ctx.bash(`cat ${q(`${dir}/CASE.TXT`)}`)
      const correct = tool.refused && shell.code !== 0
      return { verdict: correct ? 'PASS' : 'FAIL', expected: 'both refuse', observed: `tool=${tool.refused ? tool.code : 'read'} shell=${shell.code}` }
    },
  },
  {
    id: 'trailing-dot', group: 'path', why: 'a trailing dot is a distinct Linux name; Win32 usually strips it',
    async run (ctx) {
      const dir = await ctx.scratch('dot')
      await ctx.bash(`printf 'PLAIN\\n' > ${q(`${dir}/t.txt`)}; printf 'DOT\\n' > ${q(`${dir}/t.txt.`)}`)
      const tool = await ctx.read(`${dir}/t.txt.`)
      return tool.refused ? { verdict: 'FAIL', expected: 'DOT', observed: tool.message }
        : { verdict: tool.text.includes('DOT') ? 'PASS' : 'FAIL', expected: 'DOT', observed: tool.text.slice(0, 60) }
    },
  },
  {
    id: 'trailing-space', group: 'path', why: 'a trailing space is a distinct Linux name; Win32 path parsing drops it',
    async run (ctx) {
      const dir = await ctx.scratch('space')
      await ctx.bash(`printf 'SPACE\\n' > ${q(`${dir}/s `)}`)
      const shell = await ctx.bash(`cat ${q(`${dir}/s `)}`)
      const tool = await ctx.read(`${dir}/s `)
      // Contract: the content, or a refusal that names the share's spelling limit. A plain "not found"
      // for a file the shell reads is the defect this probe exists to catch.
      const named = tool.refused && /share|spell|space/i.test(tool.message)
      return {
        verdict: named || (!tool.refused && tool.text.includes('SPACE')) ? 'PASS' : 'FAIL',
        expected: 'SPACE through both, or a refusal naming the share',
        observed: tool.refused ? `${tool.code}: ${tool.message.slice(0, 90)}` : tool.text.slice(0, 60),
        note: shell.out === 'SPACE\n' ? 'shell reads it' : `shell=${JSON.stringify(shell.out)}`,
      }
    },
  },
  {
    id: 'backslash-name', group: 'path', why: 'a backslash is a Linux name character and a Win32 separator: it must never re-address another file',
    async run (ctx) {
      const dir = await ctx.scratch('backslash')
      await ctx.bash(`mkdir -p ${q(`${dir}/back`)}; printf 'WRONG\\n' > ${q(`${dir}/back/slash.txt`)}; printf 'NAMED\\n' > ${q(`${dir}/back\\slash.txt`)}`)
      const read = await ctx.read(`${dir}/back\\slash.txt`)
      const shell = await ctx.bash(`cat ${q(`${dir}/back\\slash.txt`)}`)
      const correct = read.refused ? /backslash/.test(read.message) : !read.text.includes('WRONG')
      return {
        verdict: correct ? 'PASS' : 'FAIL',
        expected: 'NAMED (or a named refusal), never the sibling WRONG',
        observed: read.refused ? `${read.code}: ${read.message.slice(0, 90)}` : read.text.slice(0, 80),
        note: shell.out === 'NAMED\n' ? 'shell reads the named file' : `shell=${JSON.stringify(shell.out)}`,
      }
    },
  },
  {
    id: 'quote-name', group: 'path', why: 'a double quote is legal in Linux names and illegal in Win32 ones',
    async run (ctx) {
      const dir = await ctx.scratch('quote')
      await ctx.bash(`printf 'QUOTE\\n' > ${q(`${dir}/q"x.txt`)}`)
      const tool = await ctx.read(`${dir}/q"x.txt`)
      const named = tool.refused && /share|spell|bash/.test(tool.message)
      return {
        verdict: named || (!tool.refused && tool.text.includes('QUOTE')) ? 'PASS' : 'FAIL',
        expected: 'QUOTE, or a refusal naming the share',
        observed: tool.refused ? `${tool.code}: ${tool.message.slice(0, 90)}` : tool.text.slice(0, 60),
      }
    },
  },
  {
    id: 'asterisk-name', group: 'path', why: 'a literal * is legal in Linux names; Win32 must not treat it as a wildcard',
    async run (ctx) {
      const dir = await ctx.scratch('star')
      await ctx.bash(`printf 'STAR\\n' > ${q(`${dir}/a*x.txt`)}`)
      const tool = await ctx.read(`${dir}/a*x.txt`)
      const named = tool.refused && /share|spell|bash/.test(tool.message)
      return {
        verdict: named || (!tool.refused && tool.text.includes('STAR')) ? 'PASS' : 'FAIL',
        expected: 'STAR, or a refusal naming the share',
        observed: tool.refused ? `${tool.code}: ${tool.message.slice(0, 90)}` : tool.text.slice(0, 60),
      }
    },
  },
  {
    id: 'colon-name', group: 'path', why: 'a colon is legal in Linux names (already seen to work; kept as a shape control)',
    async run (ctx) {
      const dir = await ctx.scratch('colon')
      await ctx.bash(`printf 'COLON\\n' > ${q(`${dir}/c:name.txt`)}`)
      const tool = await ctx.read(`${dir}/c:name.txt`)
      return tool.refused ? { verdict: 'FAIL', expected: 'COLON', observed: tool.message }
        : { verdict: tool.text.includes('COLON') ? 'PASS' : 'FAIL', expected: 'COLON', observed: tool.text.slice(0, 60) }
    },
  },
  {
    id: 'newline-name', group: 'path', why: 'a newline is a legal Linux name character; the tool body is line-shaped',
    async run (ctx) {
      const dir = await ctx.scratch('newline')
      await ctx.bash(`printf 'NL\\n' > ${q(`${dir}/x\nline.txt`)}`)
      const tool = await ctx.read(`${dir}/x\nline.txt`)
      if (tool.refused) return { verdict: 'FAIL', expected: 'NL', observed: tool.message }
      // The content is the assertion; a path carrying a newline inside a line-shaped body is the note.
      return {
        verdict: tool.text.includes('NL') ? 'PASS' : 'FAIL',
        expected: 'NL',
        observed: tool.text.slice(0, 80).replaceAll('\n', '⏎'),
        note: /<path>[^<\n]*\n/.test(tool.text) ? 'the <path> tag itself spans a line break (rendering hint, host-side)' : undefined,
      }
    },
  },
  {
    id: 'unicode-name', group: 'path', why: 'control: multibyte names must round-trip unchanged',
    async run (ctx) {
      const dir = await ctx.scratch('unicode')
      await ctx.bash(`printf 'UNI\\n' > ${q(`${dir}/中文.txt`)}`)
      const tool = await ctx.read(`${dir}/中文.txt`)
      const shell = await ctx.bash(`cat ${q(`${dir}/中文.txt`)}`)
      return tool.refused ? { verdict: 'FAIL', expected: 'UNI', observed: tool.message }
        : { verdict: tool.text.includes('UNI') && shell.out === 'UNI\n' ? 'PASS' : 'FAIL', expected: 'UNI', observed: tool.text.slice(0, 50) }
    },
  },
  {
    id: 'long-name', group: 'path', why: 'a 200-character Latin name must survive the share',
    async run (ctx) {
      const dir = await ctx.scratch('longname')
      const name = `${'n'.repeat(200)}.txt`
      await ctx.bash(`printf 'LONG\\n' > ${q(`${dir}/${name}`)}`)
      const tool = await ctx.read(`${dir}/${name}`)
      return tool.refused ? { verdict: 'FAIL', expected: 'LONG', observed: tool.message }
        : { verdict: tool.text.includes('LONG') ? 'PASS' : 'FAIL', expected: 'LONG', observed: tool.text.slice(0, 40) }
    },
  },
  {
    id: 'deep-path', group: 'path', why: 'a Linux path past MAX_PATH (260) must not be truncated',
    async run (ctx) {
      const dir = await ctx.scratch('deep')
      const segments = Array.from({ length: 24 }, (_, i) => `level-${String(i).padStart(2, '0')}-segment`)
      const deep = linuxJoin(dir, ...segments)
      const created = await ctx.bash(`mkdir -p ${q(deep)} && printf 'DEEP\\n' > ${q(`${deep}/a.txt`)}`)
      const tool = await ctx.read(`${deep}/a.txt`)
      if (created.code !== 0) return { verdict: 'SKIP', expected: 'DEEP', observed: `setup failed: ${created.err.slice(0, 60)}` }
      return tool.refused ? { verdict: 'FAIL', expected: 'DEEP', observed: tool.message }
        : { verdict: tool.text.includes('DEEP') ? 'PASS' : 'FAIL', expected: 'DEEP', observed: `length=${deep.length}` }
    },
  },

  // ── fs semantics against the shell's own answers ─────────────────────────────────────────────────
  {
    id: 'symlink-internal', group: 'fs', why: 'a relative symlink must read as its target in both observers',
    async run (ctx) {
      const dir = await ctx.scratch('linkin')
      await ctx.bash(`printf 'TARGET\\n' > ${q(`${dir}/target.txt`)}; ln -s target.txt ${q(`${dir}/link.txt`)}`)
      const tool = await ctx.read(`${dir}/link.txt`)
      const shell = await ctx.bash(`cat ${q(`${dir}/link.txt`)}`)
      return tool.refused ? { verdict: 'FAIL', expected: 'TARGET', observed: tool.message }
        : { verdict: tool.text.includes('TARGET') && shell.out === 'TARGET\n' ? 'PASS' : 'FAIL', expected: 'TARGET', observed: tool.text.slice(0, 60) }
    },
  },
  {
    id: 'symlink-absolute', group: 'fs', why: 'an absolute symlink must follow inside the distribution (already seen working)',
    async run (ctx) {
      const dir = await ctx.scratch('linkabs')
      await ctx.bash(`ln -s /etc/hostname ${q(`${dir}/host`)}`)
      const tool = await ctx.read(`${dir}/host`)
      const shell = await ctx.bash('cat /etc/hostname')
      return tool.refused ? { verdict: 'FAIL', expected: shell.out.trim(), observed: tool.message }
        : { verdict: tool.text.includes(shell.out.trim()) ? 'PASS' : 'FAIL', expected: shell.out.trim(), observed: tool.text.slice(0, 60) }
    },
  },
  {
    id: 'broken-symlink', group: 'fs', why: 'a broken link must refuse promptly, not crash or read something else',
    async run (ctx) {
      const dir = await ctx.scratch('linkbroken')
      await ctx.bash(`ln -s /nonexistent/dx-target ${q(`${dir}/dangling`)}`)
      const started = Date.now()
      const tool = await ctx.read(`${dir}/dangling`)
      return {
        verdict: tool.refused && Date.now() - started < 10_000 ? 'PASS' : 'FAIL',
        expected: 'refused under 10s',
        observed: tool.refused ? tool.code : `read: ${tool.text.slice(0, 50)}`,
      }
    },
  },
  {
    id: 'symlink-loop', group: 'fs', why: 'a link cycle must refuse promptly instead of walking forever',
    async run (ctx) {
      const dir = await ctx.scratch('linkloop')
      await ctx.bash(`ln -s loop-b ${q(`${dir}/loop-a`)}; ln -s loop-a ${q(`${dir}/loop-b`)}`)
      const started = Date.now()
      const tool = await ctx.read(`${dir}/loop-a`)
      const elapsed = Date.now() - started
      return {
        verdict: elapsed < 10_000 ? (tool.refused ? 'PASS' : OBSERVE) : 'FAIL',
        expected: 'refused or answered under 10s',
        observed: `${tool.refused ? tool.code : 'read'} in ${elapsed}ms`,
      }
    },
  },
  {
    id: 'read-directory', group: 'fs', why: 'reading a directory must say "not a regular file", not return nothing',
    async run (ctx) {
      const dir = await ctx.scratch('readdir')
      const tool = await ctx.read(dir)
      return {
        verdict: tool.refused && /regular file|EISDIR/i.test(tool.message) ? 'PASS' : 'FAIL',
        expected: 'FS_NOT_REGULAR_FILE',
        observed: tool.refused ? `${tool.code}: ${tool.message.slice(0, 60)}` : tool.text.slice(0, 60),
      }
    },
  },
  {
    id: 'edit-roundtrip', group: 'fs', why: 'write then edit must be visible to the distribution unchanged',
    async run (ctx) {
      const dir = await ctx.scratch('edit')
      const wrote = await ctx.write(`${dir}/e.txt`, 'alpha\n')
      if (wrote.refused) return { verdict: 'FAIL', expected: 'alpha→omega', observed: wrote.message }
      const read = await ctx.read(`${dir}/e.txt`)
      if (read.refused) return { verdict: 'FAIL', expected: 'alpha→omega', observed: read.message }
      const edited = await ctx.edit(`${dir}/e.txt`, 'alpha', 'omega')
      const shell = await ctx.bash(`cat ${q(`${dir}/e.txt`)}`)
      return {
        verdict: !edited.refused && shell.out === 'omega\n' ? 'PASS' : 'FAIL',
        expected: 'omega',
        observed: edited.refused ? edited.message : shell.out.trim(),
      }
    },
  },
  {
    id: 'write-replaces', group: 'fs', why: 'write is documented as create-or-fully-replace; it must replace without a prior read',
    async run (ctx) {
      const dir = await ctx.scratch('no-read')
      await ctx.bash(`printf 'OLD\\n' > ${q(`${dir}/n.txt`)}`)
      const wrote = await ctx.write(`${dir}/n.txt`, 'NEW\n')
      const shell = await ctx.bash(`cat ${q(`${dir}/n.txt`)}`)
      return {
        verdict: !wrote.refused && shell.out === 'NEW\n' ? 'PASS' : 'FAIL',
        expected: 'replaced with NEW',
        observed: wrote.refused ? `${wrote.code}: ${wrote.message.slice(0, 60)}` : `file=${JSON.stringify(shell.out)}`,
      }
    },
  },

  // ── search: the same names through grep/glob ─────────────────────────────────────────────────────
  {
    id: 'glob-trailing-space', group: 'search', why: 'glob must list a trailing-space name with the space intact',
    async run (ctx) {
      const dir = await ctx.scratch('glob-space')
      await ctx.bash(`printf 'X\\n' > ${q(`${dir}/g `)}; printf 'Y\\n' > ${q(`${dir}/g.txt`)}`)
      const glob = await ctx.glob('g*', dir)
      const paths = glob.refused ? [] : (glob.value?.paths ?? [])
      return {
        verdict: paths.some(path => path.endsWith('g ')) ? 'PASS' : 'FAIL',
        expected: 'a path ending in "g "',
        observed: JSON.stringify(paths),
      }
    },
  },
  {
    id: 'grep-newline-name', group: 'search', why: 'grep must find a match in a newline-named file without breaking its own line protocol',
    async run (ctx) {
      const dir = await ctx.scratch('grep-nl')
      await ctx.bash(`printf 'NEEDLE-NL\\n' > ${q(`${dir}/x\nline.txt`)}`)
      const grep = await ctx.grep('NEEDLE-NL', dir)
      if (grep.refused) return { verdict: 'FAIL', expected: 'one match', observed: grep.message }
      const matches = grep.value?.matches ?? []
      const hit = matches.some(match => String(match.line ?? '').includes('NEEDLE-NL'))
      return {
        verdict: hit ? 'PASS' : 'FAIL',
        expected: 'one match with the needle',
        observed: `${matches.length} match(es); path=${JSON.stringify(matches[0]?.path ?? null)}`,
      }
    },
  },
  {
    id: 'grep-option-like-pattern', group: 'search', why: 'a pattern that looks like a grep option must be a pattern',
    async run (ctx) {
      const dir = await ctx.scratch('grep-opt')
      await ctx.bash(`printf '%s\\n' '--help' > ${q(`${dir}/opts.txt`)}`)
      const grep = await ctx.grep('--help', dir)
      if (grep.refused) return { verdict: 'FAIL', expected: 'one match', observed: grep.message }
      const matches = grep.value?.matches ?? []
      return {
        verdict: matches.length === 1 ? 'PASS' : 'FAIL',
        expected: 'one match',
        observed: `${matches.length} match(es)`,
      }
    },
  },
  {
    id: 'glob-unicode', group: 'search', why: 'glob must return a multibyte name unchanged',
    async run (ctx) {
      const dir = await ctx.scratch('glob-uni')
      await ctx.bash(`printf 'U\\n' > ${q(`${dir}/中文.txt`)}`)
      const glob = await ctx.glob('*.txt', dir)
      const paths = glob.refused ? [] : (glob.value?.paths ?? [])
      return { verdict: paths.some(path => path.endsWith('中文.txt')) ? 'PASS' : 'FAIL', expected: 'a path ending in 中文.txt', observed: JSON.stringify(paths) }
    },
  },

  // ── the host workingDirectory service on the same session (mutates, so it runs last) ─────────────
  {
    id: 'working-directory-absolute', group: 'wd', why: 'the model names an absolute Linux path; the service must resolve it in the world, not on the drive',
    async run (ctx) {
      const dir = await ctx.scratch('wd-abs')
      const set = await ctx.service('set', [dir])
      const tail = dir.slice(dir.lastIndexOf('/'))
      return {
        verdict: !set.refused && String(set.value).replaceAll('\\', '/').endsWith(tail) ? 'PASS' : 'FAIL',
        expected: `a host path ending in ${tail}`,
        observed: set.refused ? `${set.code}: ${set.message.slice(0, 100)}` : String(set.value),
      }
    },
  },
  {
    id: 'working-directory-relative', group: 'wd', why: 'a relative Linux path must resolve against the session, not the drive',
    async run (ctx) {
      const dir = await ctx.scratch('wd-rel')
      await ctx.bash(`mkdir -p ${q(`${dir}/sub`)}`)
      // The previous probe moved the session directory; a relative path is about *this* cwd.
      const restored = await ctx.service('set', [ctx.root])
      if (restored.refused) return { verdict: 'SKIP', expected: 'a host path ending in /dx-wd-rel/sub', observed: restored.message }
      const set = await ctx.service('set', ['dx-wd-rel/sub'])
      return {
        verdict: !set.refused && String(set.value).replaceAll('\\', '/').endsWith('/dx-wd-rel/sub') ? 'PASS' : 'FAIL',
        expected: 'a host path ending in /dx-wd-rel/sub',
        observed: set.refused ? `${set.code}: ${set.message.slice(0, 100)}` : String(set.value),
      }
    },
  },
  {
    id: 'working-directory-backslash', group: 'wd', why: 'a Linux path with a backslash must be refused by name, never treated as a separator',
    async run (ctx) {
      const set = await ctx.service('set', [`${ctx.root}/wd-x/back\\slash`])
      return {
        verdict: set.refused && /backslash/.test(set.message) ? 'PASS' : 'FAIL',
        expected: 'refused with the backslash cause',
        observed: set.refused ? set.message.slice(0, 100) : String(set.value),
      }
    },
  },
  {
    id: 'working-directory-ensure', group: 'wd', why: 'ensure must resolve+stat the committed directory (the C arm, again)',
    async run (ctx) {
      const dir = await ctx.scratch('wd-ensure')
      const set = await ctx.service('set', [dir])
      if (set.refused) return { verdict: 'SKIP', expected: dir, observed: set.message }
      const ensured = await ctx.service('ensure')
      const tail = dir.slice(dir.lastIndexOf('/'))
      return {
        verdict: !ensured.refused && String(ensured.value).replaceAll('\\', '/').endsWith(tail) ? 'PASS' : 'FAIL',
        expected: `a host path ending in ${tail}`,
        observed: ensured.refused ? ensured.message.slice(0, 100) : String(ensured.value),
      }
    },
  },
  {
    id: 'working-directory-host-path-shape', group: 'wd', why: 'the service answers in host paths; if the model-facing tool were mounted it would show a Windows path in a WSL session',
    async run (ctx) {
      const ensured = await ctx.service('ensure')
      if (ensured.refused) return { verdict: 'SKIP', expected: 'a path', observed: ensured.message }
      const value = String(ensured.value)
      return {
        verdict: value.startsWith('\\\\wsl.localhost\\') ? OBSERVE : 'PASS',
        expected: 'a Linux path for a WSL session (the model reads Linux paths)',
        observed: value,
        note: 'workingDirectory is mounted on the root realm, so its answers are UNC; the shipped presets mount no working_directory tool',
      }
    },
  },
]

const GROUPS = [...new Set(PROBES.map(probe => probe.group))]

function parseArgs (argv) {
  const options = { groups: undefined, only: undefined, json: undefined, strict: false }
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--strict') options.strict = true
    else if (value === '--group') options.groups = (argv[++index] ?? '').split(',').filter(Boolean)
    else if (value.startsWith('--group=')) options.groups = value.slice('--group='.length).split(',').filter(Boolean)
    else if (value === '--only') options.only = argv[++index]
    else if (value.startsWith('--only=')) options.only = value.slice('--only='.length)
    else if (value === '--json') options.json = argv[++index]
    else if (value.startsWith('--json=')) options.json = value.slice('--json='.length)
    else throw new Error(`diagnose: unknown argument ${JSON.stringify(value)}`)
  }
  const unknown = (options.groups ?? []).filter(group => !GROUPS.includes(group))
  if (unknown.length > 0) throw new Error(`diagnose: unknown group(s) ${unknown.join(', ')}; expected ${GROUPS.join(', ')}`)
  return options
}

async function main () {
  const options = parseArgs(process.argv.slice(2))
  const selected = PROBES.filter(probe =>
    (options.groups === undefined || options.groups.includes(probe.group))
    && (options.only === undefined || probe.id === options.only))
  if (selected.length === 0) throw new Error('diagnose: the filters selected no probes')

  const scenario = neutralBoundaryScenario()
  let prepared
  try {
    prepared = await scenario.prepare({ arm: 'C', argv: [] })
  } catch (error) {
    console.error(JSON.stringify({ verdict: 'BLOCKED', detail: String(error?.message ?? error), code: error?.code ?? null }))
    process.exitCode = 2
    return
  }

  const driver = new InProcessDriver({ ...prepared.driverOptions, arm: 'C', telemetry: createTelemetry({ arm: 'C' }), timeoutMs: 20_000 })
  let session
  const rows = []
  try {
    session = await driver.createSession({ cwd: prepared.cwd, preset: prepared.preset ?? 'three-arm' })
    const ctx = createContext(driver, session, prepared.linuxCwd)
    for (const probe of selected) {
      const started = Date.now()
      let row
      try {
        row = await probe.run(ctx)
      } catch (error) {
        row = { verdict: 'FAIL', expected: '(probe completed)', observed: `threw: ${String(error?.message ?? error)}` }
      }
      const verdict = SCHEMA.has(row.verdict) ? row.verdict : 'FAIL'
      rows.push({ group: probe.group, id: probe.id, why: probe.why, verdict, expected: row.expected, observed: row.observed, note: row.note, ms: Date.now() - started })
    }
  } finally {
    if (session !== undefined) {
      try { await driver.closeSession({ sessionId: session.sessionId }) } catch { /* the table is the deliverable */ }
    }
    await prepared.cleanup?.()
  }

  const width = rows.reduce((max, row) => Math.max(max, row.id.length), 10)
  console.log(`${'GROUP'.padEnd(7)} ${'PROBE'.padEnd(width)} VERDICT  OBSERVED`)
  for (const row of rows) {
    console.log(`${row.group.padEnd(7)} ${row.id.padEnd(width)} ${row.verdict.padEnd(8)} ${row.observed}${row.note === undefined ? '' : `  [${row.note}]`}`)
  }
  const counts = ['PASS', 'FAIL', 'OBSERVE', 'SKIP'].map(name => `${name}=${rows.filter(row => row.verdict === name).length}`).join(' ')
  const failed = rows.filter(row => row.verdict === 'FAIL')
  console.log(`\ndiagnose: ${rows.length} probe(s) in ${Math.round((Date.now() - T0) / 1000)}s — ${counts}`)
  if (failed.length > 0) {
    console.log('diagnose: FAIL — ' + failed.map(row => `${row.group}/${row.id}`).join(', '))
  }
  if (options.json !== undefined) {
    const target = resolve(options.json)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, `${JSON.stringify({ scenario: 'diagnose', root: prepared.linuxCwd, rows }, null, 2)}\n`, 'utf8')
    console.log(`diagnose: wrote ${target}`)
  }
  if (options.strict && failed.length > 0) process.exitCode = 1
}

main().catch(error => {
  console.error(JSON.stringify({ verdict: 'FAILED', detail: String(error?.message ?? error) }))
  process.exitCode = 1
})