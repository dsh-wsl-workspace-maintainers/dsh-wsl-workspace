// The workflow path rule is enforced outside src. All other hits form
// the portability worklist. Exclude lib so a generated copy never counts twice.
import { relative } from 'node:path'
import { around, files, flag, numbered, read, root as repo } from './gate-files.mjs'

const isProduct = (relPath) => relPath.startsWith('src/')
const isTooling = (relPath) => !isProduct(relPath)

/** A line-level shape plus the repair it asks for. `enforceable` gates the strict tier. */
export const RULES = [
  {
    id: 'child-output-decoded-as-utf8',
    shape: 'a child-process stream decoded by an explicit utf8 spelling at the call site',
    instead: 'decodeWslOutput(buffer) from src/shared/wsl.ts — wsl.exe writes UTF-16LE, and the '
      + 'NUL sniff belongs in one place',
    enforceable: 'none',
    match: (_rel, line, window = line) => {
      if (/decodeWslOutput/.test(line)) return false
      if (/\.toString\(\s*['"]utf8['"]\s*\)/.test(line)) {
        return /execFile|spawn|stdout|stderr|stream|buffer/i.test(line)
      }
      if (/encoding:\s*['"]utf8['"]/.test(line)) return /execFile|spawn/i.test(window)
      return false
    },
  },
  {
    id: 'execfilesync-outside-wsl-ts',
    shape: 'execFileSync called outside the one module allowed to own it',
    instead: 'the async execFileResult, or add the read to src/shared/wsl.ts so encoding and '
      + 'timeout policy stay in one file',
    // Not strict yet: the only non-src hits are the live-machine harness (tests/exec-shape.mjs),
    // whose job is to spawn for real.
    enforceable: 'none',
    match: (rel, line) => /execFileSync\s*\(/.test(line)
      && rel !== 'src/shared/wsl.ts' && !/portability-allow/.test(line),
  },
  {
    id: 'unc-rewrite-outside-paths-ts',
    shape: 'a backslash-to-slash path rewrite done ad hoc',
    instead: 'src/shared/paths.ts, which owns every spelling pair the plugin speaks',
    enforceable: 'none',
    match: (_rel, line) => /replace\(\/\\\\\/g,\s*'\/'\)/.test(line),
  },
  {
    id: 'wsl-distro-arg-unchecked',
    shape: "a '-d'/'-u' argument handed to wsl.exe",
    instead: 'a requireDistro/requireLinuxPath-guarded value, so an unvalidated name can never '
      + 'reach the 9P share through argv',
    enforceable: 'none',
    // Shape, not semantics: a '-d'/'-u' element whose value was not put through a named
    // validator on the same line. A file that validates upstream can carry
    // `// portability-allow: distro already required` and stop appearing.
    match: (_rel, line) => /['"]-[du]['"]/.test(line)
      && /execFile|spawn|wsl\.exe/.test(line)
      && !/require[A-Z]|assert[A-Z]|portability-allow/.test(line),
  },
  // The three shapes the 2026-10-01 tech-debt pass turned into red tests
  // (tests/tech-debt-exposure.test.ts). They belong here because a passing test wrapped around a
  // fragile spelling only moves the cost to whoever debugs it next; the spelling has to go.
  {
    id: 'spawn-through-a-shell-with-args',
    shape: 'a spawn that hands an argument list to a command interpreter (shell: true, or ' // portability-allow: the rule's own description of the shape; a rule that could not name it could not be tested
      + 'shell: process.platform === "win32")',
    instead: 'spawnSync(process.execPath, [entryScript, ...args]) with no shell at all. The '
      + 'interpreter RE-TOKENISES argv — Node says so itself (DEP0190: the arguments are not '
      + 'escaped, only concatenated) — so one space inside a path-derived argument becomes two '
      + 'arguments. Measured on this machine: the same argv through shell:true exits 1 with '
      + '"Cannot find module D:\\Temp\\dsh-spaced"; through shell:false the child receives exactly '
      + 'one intact argument',
    enforceable: 'none',
    match: (_rel, line) => /\bshell:\s*(true|process\.platform)/.test(line)
      && !/portability-allow/.test(line),
  },
  {
    id: 'cmd-exe-as-an-api',
    shape: 'spawning cmd.exe to do something Node\'s own API can already do',
    instead: 'the API. fs.symlinkSync(target, path, "junction") stands in for cmd /c mklink /J and '
      + 'throws an Error carrying EEXIST/EPERM/ENOENT instead of a bare exit status. Measured on '
      + 'spaced paths: both forms succeed, so the debt here is the interpreter and the lost errno, '
      + 'NOT a quoting crash — the report predicted a syntax failure and measurement refuted it',
    enforceable: 'none',
    match: (_rel, line) => /['"]cmd(\.exe)?['"]/.test(line)
      && /spawn|execFile/.test(line) && !/portability-allow/.test(line),
  },
  {
    id: 'stdio-ignore-discards-the-reason',
    shape: 'stdio: "ignore" on a child process whose exit status the caller checks', // portability-allow: as above — this is the rule's own description of the shape
    instead: 'capture stderr (encoding: "utf8") and print it in the failure message, so a red run '
      + 'names its cause — the rule the WSL gates already hold themselves to. Measured: the same '
      + 'failing mklink carries cmd\'s own sentence as soon as stdio is not ignored',
    enforceable: 'none',
    match: (_rel, line) => /stdio:\s*['"]ignore['"]/.test(line) && !/portability-allow/.test(line),
  },
  {
    id: 'abs-posix-path-in-windows-bash-step',
    shape: 'an absolute /tmp-style path assigned in a bash step that runs on a Windows runner',
    instead: 'a leaf name the driver prefixes itself, or MSYS_NO_PATHCONV=1 on the SAME line — '
      + 'Git Bash rewrites /tmp/x into C:\\tmp\\x before the program ever sees it',
    enforceable: 'outside-src',
    // Two shapes, both of them the mechanism rather than the look of a path: an `env:`
    // mapping value, and an assignment written INLINE before a native command (`VAR=/tmp/x
    // wsl.exe …`). A plain `VAR=/tmp/x` on its own bash line is not flagged — MSYS rewrites
    // argv handed to a native executable, not the shell's own variables, and verify-dsh-compat
    // .sh depends on that distinction today (all three matrix versions green).
    match: (rel, line) => {
      if (!/^\.github\/workflows\//.test(rel)) return false
      const text = line.trim()
      if (text.startsWith('#')) return false
      const inline = /(^|\s)[A-Z_]+=\/(tmp|var|usr)\b/.test(line) && /\bwsl\.exe\b/.test(line)
      const mapping = /^-[\s]+[A-Z_]+:\s*\|?\s*\/?\/(tmp|var|usr)\b/.test(text)
        || /^[A-Z_]+:\s+\/(tmp|var|usr)\b/.test(text)
      return (inline || mapping) && !/MSYS_NO_PATHCONV=1/.test(line)
    },
  },
]

// Allow .github, skip installed and hidden trees, follow directory links as before.
export function scan(root = repo) {
  const findings = []
  const skip = /^(?:node_modules$|\.(?!github$))/
  for (const file of files(root, { skip, follow: true })) {
    if (!/\.(ts|tsx|mjs|cjs|js|yml|yaml|sh)$/.test(file)) continue
    const rel = relative(root, file).replaceAll('\\', '/')
    if (rel.startsWith('lib/') || rel.startsWith('scripts/check-portable-spelling')) continue
    let lines
    try { lines = read(file).split('\n') }
    catch { continue } // Unreadable entries are outside this report.
    for (const { line, text } of numbered(lines)) {
      // A child-process option can be six lines below the call that owns it.
      const window = around(lines, line, 6, 0, '\n')
      for (const rule of RULES) {
        if (rule.match(rel, text, window)) {
          findings.push({ ruleId: rule.id, path: rel, line, text: text.trim().slice(0, 160) })
        }
      }
    }
  }
  return findings
}

/** The findings the strict tier is allowed to fail on. */
export function enforceable(findings) {
  const strictIds = new Set(RULES.filter((r) => r.enforceable === 'outside-src').map((r) => r.id))
  return findings.filter((f) => strictIds.has(f.ruleId) && isTooling(f.path))
}

/** The findings that are a worklist for the product round. */
export function productWorklist(findings) {
  return findings.filter((f) => isProduct(f.path))
}

if (import.meta.main) {
  const findings = scan()
  const blocking = enforceable(findings)
  const byRule = Map.groupBy(findings, finding => finding.ruleId)
  for (const rule of RULES) {
    const hits = byRule.get(rule.id) ?? []
    console.log(`[${rule.id}] ${hits.length} hit(s) — ${rule.enforceable === 'outside-src'
      ? 'strict outside src' : 'report only this round'}`)
    console.log(`    shape: ${rule.shape}`)
    console.log(`    instead: ${rule.instead}`)
    for (const hit of hits) console.log(`      ${hit.path}:${hit.line}  ${hit.text}`)
  }
  console.log(`check-portable-spelling: ${findings.length} finding(s), `
    + `${blocking.length} enforceable, ${productWorklist(findings).length} under src/`)
  if (flag('--strict') && blocking.length) {
    console.error(`check-portable-spelling: RED — ${blocking.length} enforceable finding(s)`)
    for (const hit of blocking) console.error(`  ${hit.path}:${hit.line} ${hit.text}`)
    process.exit(1)
  }
}
