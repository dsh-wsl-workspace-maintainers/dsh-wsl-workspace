/**
 * Tech-debt exposure: the product-side hazards from the 2026-10-01 review that still have
 * detection value — two call-site scanners (no argv through a shell, no discarded child reason)
 * and two decoder contracts (UTF-16LE registry answer, NUL-bearing UTF-8 stream).
 *
 * The two assertions that only measured Node / the OS themselves (spaced operands through
 * `mklink`, and `statSync` past MAX_PATH) were retired with the deliberate-red ledger: they could
 * not redden from a product regression, only from an environment change.
 *
 *   node --test --experimental-strip-types tests/tech-debt-exposure.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { decodeWslOutput } from '../src/shared/wsl.ts'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const nul = String.fromCharCode(0)

/**
 * Every source file these rules are about, with comments blanked rather than deleted.
 *
 * Blanking instead of deleting keeps the line numbers honest, and blanking at all is the point: a
 * rule that counts prose reports itself. A comment explaining *why* `shell: true` is banned mentions
 * `shell: true`, and a gate that reddens its own documentation teaches the next person to write the
 * rule less clearly. (`scripts/check-portable-spelling.mjs` still has that gap — this file cannot
 * call it yet.)
 * @param roots - repository-relative directories to walk.
 * @returns each file's path and its code, comments replaced by spaces.
 */
function sourceFiles(roots: readonly string[]): { rel: string; code: string }[] {
  const blank = (text: string): string => text.replace(/[^\n]/g, ' ')
  const files: { rel: string; code: string }[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'lib' || entry.name.startsWith('.')) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!/\.(ts|mjs|js)$/.test(entry.name)) continue
      const raw = readFileSync(full, 'utf8')
      files.push({
        rel: full.slice(repo.length + 1).replace(/\\/g, '/'),
        code: raw
          .replace(/\/\*[\s\S]*?\*\//g, blank)
          .split('\n')
          .map(line => (/^\s*(\/\/|\*)/.test(line) ? '' : line))
          .join('\n'),
      })
    }
  }
  for (const root of roots) walk(join(repo, root))
  return files
}

/**
 * Every `file:line` in `roots` whose code matches a shape.
 * @param roots - repository-relative directories to walk.
 * @param shape - the predicate, one line at a time.
 * @returns `file:line` for each hit, in walk order.
 */
function sitesMatching(roots: readonly string[], shape: (line: string) => boolean): string[] {
  const hits: string[] = []
  for (const file of sourceFiles(roots)) {
    file.code.split('\n').forEach((line, index) => {
      if (shape(line)) hits.push(`${file.rel}:${index + 1}`)
    })
  }
  return hits
}

// ─────────────────────────────────────────────────────────────────────────────
// 技术债 A —《npm.cmd 的逃逸》
// `scripts/verify-install.mjs:43-50` and `scripts/verify-artifact-identity.mjs:45-52` fall back
// to   spawnSync(program, args, { shell: process.platform === 'win32' })   when `npm_execpath`
// is absent, i.e. whenever a human runs the gate by hand. `shell:true` hands the argv to a command
// interpreter that RE-TOKENISES it: Node's own deprecation says the arguments "are not escaped,
// only concatenated" (DEP0190).
//
// Measured on this machine, same call shape, node.exe standing in for npm.cmd (identical quoting
// contract, no install, no network):
//   shell:true  → status 1, stderr `Error: Cannot find module 'D:\Temp\dsh-spaced'`
//   shell:false → status 0, child received exactly ["…\dsh-spaced probe-X\my package.tgz"]
// So the split is real, and it bites a *path-derived argument*: verify-install.mjs:68 passes the
// tarball path itself (`npm install <tarball>`), so a workspace under `C:\Users\John Doe\…` breaks
// the publish gate. Note the report's stated trigger was the working directory; measured, cwd with
// a space is fine — it is argv that the interpreter eats. The debt is the same, the mechanism is
// narrower and therefore fixable.
//
// Why nothing in the suite sees it: the maintainer machine and every GitHub runner path is
// space-free, and inside a lifecycle run `npm_execpath` IS set, so the shell branch is only taken
// by hand — a risky branch no test walks. That is the false-green class this file is about.
//
// REPAIR DIRECTION: delete the interpreter from the picture. Resolve npm's own entry script and run
// it on the interpreter we already know — `spawnSync(process.execPath, [npmCliJs, ...args])`, which
// lines :45-47 already do when `npm_execpath` points at a `.js`. A shell is only ever needed to
// LOOK UP a program by PATH name; when the code already holds an absolute path, the shell adds a
// quoting black box and nothing else.
// ─────────────────────────────────────────────────────────────────────────────
test('A+E: no call site hands an argument list to a command interpreter', () => {
  // Two measurements, one shape. A used a path with a space, E used an argument carrying `%&><^`;
  // both were handed to `shell: true`, and both arrived as something else. There is no second shape
  // left to keep separate, so keeping two tests would keep two copies of one rule — and E's own
  // measurement stays above, because it is the reason the rule reads the way it does.
  //
  // Scoped to `src/`, `scripts/` and `ci/`: those ship, or run a gate. A **test** may still reproduce a
  // shape on purpose — reproducing it is how the measurement was taken — so `tests/` is out of scope,
  // and saying so is what keeps the next reader from taking the omission for an oversight.
  const hits = sitesMatching(['src', 'scripts', 'ci'],
    line => /\bshell:\s*(true|process\.platform)/.test(line)
      && /spawn|execFile|fork\(/.test(line)
      && !/portability-allow/.test(line))
  assert.deepEqual(hits, [],
    'argv through a shell is re-tokenised by the interpreter — spawn the entry script with no shell. '
      + `Sites found: ${hits.join(', ') || 'none'}`)
})

// 技术债 B — `{ stdio: 'ignore' }` throws away the only explanation the child can give, leaving
// an operator with an exit number and no cause (the same class as #44's "a red nobody can
// attribute").
test('B: no call site discards the reason a child process gave', () => {
  const hits = sitesMatching(['src', 'scripts', 'ci'], line =>
    /stdio:\s*['"]ignore['"]/.test(line) && !/portability-allow/.test(line))
  assert.deepEqual(hits, [],
    'with stdio ignored the child\'s own sentence is thrown away, so a red run can name only an exit '
      + `number. Capture stderr and print it. Sites found: ${hits.join(', ') || 'none'}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// 技术债 C —《UTF-16LE 幽灵注册表》, src/shared/wsl.ts:143-158 (`defaultDistro`).
// Both registry answers go through `textOf()` (`:66`), which is a hard `toString('utf8')`. This
// module OWNS an adaptive decoder (`decodeWslOutput`, `:97-102`) and does not use it here.
//
// Measured on this build, through the transport the product actually uses — a Node pipe,
// `encoding:'buffer'` — `reg.exe query …Lxss /v DefaultDistribution` answers **plain ASCII**
// (147 bytes, first 10 `0d 0a 48 4b 45 59 5f 43 55 52`, no NUL). So the UTF-16LE answer is NOT
// reachable here and this test is a conditional-transport reproduction, carrying the same tier
// label §6b in tests/search-run-fakes.mjs carries. It is still a defect and not a hypothesis:
// the encoding of a Windows console program's redirected output is a property of that program and
// that build, and on THIS machine `wsl.exe -l -q` answers UTF-16LE through the same kind of pipe
// (48 bytes, `55 00 62 00`). A build or locale where reg.exe does the same makes both regexes miss,
// no throw and no log happen, and `defaultDistro()` return `undefined` — which is how #44's empty
// distro picker presents.
//
// REPAIR DIRECTION: one decode policy for every captured stream in this module — pass
// `encoding:'buffer'` and call `decodeWslOutput(buffer)`. Read the D test below before doing it:
// the sniff needs a false-positive guard first, or adopting it here trades a silent `undefined`
// for a silent mojibake listing.
// ─────────────────────────────────────────────────────────────────────────────
test('C: a UTF-16LE registry answer still resolves the default distribution', () => {
  const work = mkdtempSync(join(tmpdir(), 'dsh-tde-registry-'))
  try {
    const guid = '{ce0fc2a6-29d7-467c-996a-eab37c96b876}'
    const distro = 'Ubuntu-24.04'
    const key = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'
    const first = `\r\n${key}\r\n    DefaultDistribution    REG_SZ    ${guid}\r\n\r\n`
    const second = `\r\n${key}\\${guid}\r\n    DistributionName    REG_SZ    ${distro}\r\n\r\n`
    // Two fixtures, one content: what this build really answers (plain ASCII through the pipe),
    // and the answer a different build or locale produces (UTF-16LE). The pair is what makes the
    // red below a transport finding rather than a broken-fixture finding.
    const utf8Path = join(work, 'script-ascii.json')
    const utf16Path = join(work, 'script-utf16.json')
    writeFileSync(utf8Path, JSON.stringify({
      calls: [
        { match: { file: 'reg.exe', argsContains: ['/v', 'DefaultDistribution'] }, code: 0,
          stdout: { text: first } },
        { match: { file: 'reg.exe', argsContains: ['/v', 'DistributionName'] }, code: 0,
          stdout: { text: second } },
      ],
      default: 'error',
    }), 'utf8')
    writeFileSync(utf16Path, JSON.stringify({
      calls: [
        { match: { file: 'reg.exe', argsContains: ['/v', 'DefaultDistribution'] }, code: 0,
          stdout: { utf16le: first } },
        { match: { file: 'reg.exe', argsContains: ['/v', 'DistributionName'] }, code: 0,
          stdout: { utf16le: second } },
      ],
      default: 'error',
    }), 'utf8')

    const probePath = join(work, 'probe.mjs')
    writeFileSync(probePath, `import { defaultDistro } from ${JSON.stringify(
      pathToFileURL(join(repo, 'src', 'shared', 'wsl.ts')).href)}
console.log('PROBE:' + JSON.stringify({ distro: (await defaultDistro()) ?? null }))
`, 'utf8')
    const fake = pathToFileURL(join(repo, 'tests', 'support', 'fake-child-process.mjs')).href
    const run = (scriptPath: string): { distro: string | null } => {
      const child = spawnSync(process.execPath,
        ['--experimental-strip-types', '--import', fake, probePath],
        { encoding: 'utf8', env: { ...process.env, DSH_FAKE_CHILD_PROCESS: scriptPath }, timeout: 60_000 })
      const line = String(child.stdout ?? '').split('\n').find((l) => l.startsWith('PROBE:'))
      if (line === undefined) {
        throw new Error(`probe produced no report (exit ${child.status}): `
          + `${String(child.stderr ?? '').slice(-500)}`)
      }
      return JSON.parse(line.slice('PROBE:'.length)) as { distro: string | null }
    }

    // The control: the transport this build really gives (plain ASCII through a pipe). It must
    // resolve, and it must keep resolving after any fix — that is what makes the red below a
    // transport finding rather than a broken fixture.
    const control = run(utf8Path)
    assert.equal(control.distro, distro,
      `the ASCII registry answer this build produces must resolve (got ${JSON.stringify(control.distro)})`)
    const utf16 = run(utf16Path)
    assert.equal(utf16.distro, distro,
      'a UTF-16LE registry answer must resolve the default distribution; today textOf() forces '
        + `utf8, both regexes miss, and the answer is ${JSON.stringify(utf16.distro)} with no throw `
        + 'and no log — an empty distro picker, indistinguishable from "WSL is not installed"')
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// 技术债 D —《带毒的 \0 UTF-8》, src/shared/wsl.ts:97-102.
// The entire adaptive decoder is one existential test: `buffer.includes(0) ? utf16le : utf8`.
// A NUL byte is not a UTF-16LE marker, it is a byte that is 0x00, and UTF-8 streams carry those
// legitimately — NUL-delimited listings are the NORMAL interface of `find -print0`, `grep -Z` and
// `git ls-files -z`, and this very plugin splits search stdout on '\0' at wsl-search.ts:320. Any
// such stream handed to this helper comes back as mojibake, silently and at double length.
//
// Reachability, stated honestly: no shipped route hands a NUL-bearing UTF-8 stream to
// decodeWslOutput today (the NUL-delimited paths read the buffer directly), so this is a latent
// defect in the helper — and it is load-bearing for the §6 repair, because the advice everywhere in
// this repo and in #44 is "route the call sites through decodeWslOutput". Doing that without
// fixing the sniff trades a garbled error message for a garbled listing.
//
// REPAIR DIRECTION: make the sniff structural instead of existential. A UTF-16LE console answer
// has its NULs at a regular parity and cadence (for ASCII text, every odd byte, and a `ff fe` BOM
// when the writer emits one), so test WHERE the NULs are and what proportion they are, not merely
// THAT they are; and give the helper an explicit-encoding path so a caller that knows its stream is
// NUL-delimited never goes through a heuristic at all.
// ─────────────────────────────────────────────────────────────────────────────
test('D: a NUL inside a UTF-8 stream does not flip the decode to UTF-16LE', () => {
  const message = `Error${nul}: invalid path`
  const utf8 = Buffer.from(message, 'utf8')
  // Fixture premise, asserted: these bytes are valid UTF-8 that merely contains a NUL.
  assert.equal(utf8.includes(0), true, 'the fixture contains a NUL byte')
  assert.equal(utf8.toString('utf8'), message, 'the fixture round-trips as UTF-8')

  const decoded = decodeWslOutput(utf8)
  assert.equal(decoded, message,
    'decodeWslOutput must not read a NUL-bearing UTF-8 stream as UTF-16LE — measured today: '
      + `${JSON.stringify(decoded)} (${decoded.length} characters from ${utf8.length} bytes), `
      + 'because the whole policy is `buffer.includes(0)`')

  // The same shape at the size a real answer arrives: a NUL-delimited listing.
  const listingText = `/home/me/a${nul}/home/me/b${nul}`
  const listing = Buffer.from(listingText, 'utf8')
  assert.equal(decodeWslOutput(listing), listingText,
    'a find -print0 / grep -Z style listing must survive the heuristic')

  // And the converse half of the same policy, so the repair cannot be "just always use utf8":
  // a genuine UTF-16LE answer must still decode. That is what today's heuristic gets right.
  const realUtf16 = Buffer.from(listingText, 'utf16le')
  assert.equal(decodeWslOutput(realUtf16), listingText,
    'a real UTF-16LE stream must decode — the guard must stay structural, not become a constant')
})

// ─────────────────────────────────────────────────────────────────────────────
// 技术债 E —《被吞掉的 &，被重定向的 >》: the same fallback as A, but the failure is SILENT.
// A measured a path with a space, which at least exits non-zero. These two do not:
//
//   `%DSH_PROBE_UNSET%literal&tail`  shell:false → received verbatim
//                                    shell:true  → the child gets `%DSH_PROBE_UNSET%literal`
//                                    with status 0: `&tail` vanished and cmd parsed the rest
//   `a^b>c`                          shell:false → verbatim
//                                    shell:true  → the child gets NOTHING (empty argv), status
//                                    0, and cmd used `>c` as a REDIRECTION, writing a file
//                                    named c into the working directory
//
// That is the review's third principle as a failing test: a value the caller treats as data can
// lose its tail without an error, or reach the interpreter as a control character and create
// files. No gate downstream would notice — `npm install <path>` resolving a different path, or a
// publish step writing into the tree, both look like success.
//
// REPAIR DIRECTION: as A — no shell on any argv path (`process.execPath` plus the CLI's own
// .js). Where a `.cmd` launcher genuinely must run, hand it one fixed string with no
// caller-derived content in it, and treat an argument containing & | > < ^ % as a defect report
// rather than as input. `spawn-through-a-shell-with-args` in the scanner lists the sites.
// ─────────────────────────────────────────────────────────────────────────────

