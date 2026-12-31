// The replay table: one unit per real experience-class defect, each with the smallest edit that puts
// that defect back into this working tree.
//
// Where the numbers come from. Issue #101 read every issue in this repository and kept the 20 that are
// user-visible degradations whose repair lives here, then asked whether the suite of the time could
// have found each one: **0 of 20**. It grouped them by how they escaped — A the fake was kinder than
// the real host, B an assertion that cannot fail, C no apparatus on that surface, D only reproduces on
// a real machine. Seven more entries post-date that audit: #95, #96, #105, #129, #132, #142 and #150
// (#95 was closed as a duplicate of #87 and survives here only as the packaging facet — a shipped
// bundle that does not match `src/`). Since 2026-12-28 this file is the single defect catalog for BOTH
// observation channels (offline replay and disposable-copy probe calibration); there is no frozen
// denominator. Release readings count actual entries and actual variants (see `catalogStats`).
//
// What a plant is meant to be. Not "the one line that commit changed" — the smallest edit that makes
// the defect's **class** live again, so that a gate which reddens on it is a gate that would also
// redden on the next instance. Each plant's `note` says which class property it is testing.
//
// `MEASURED` lines are readings, written by `node tests/replay/run.mjs` runs, not expectations. When a
// reading goes stale the row below it is what needs re-running.
//
// MEASURED 2026-10-21, head ff342c8, Windows + pinned closure + jsdom/react reified, 301 s:
//
//   replay: 20 of 20 caught - 17 by a check whose own name does not cite the issue
//
// The three the name rule calls case-specific: #47 (install shapes), #56 (the jobs pull-source), #78
// (the mount cell in `host-materialize`, whose label says "(#78)"). Seventeen is NOT the same
// measurement as the "strict 5" printed on the first run: that judged a catch by whether the *file*
// mentioned the issue, which punished a class-wide device for documenting its origin. The rule now
// reads the failing check's name - a weaker claim than "class-wide", stated at that strength on
// purpose. Both readings of the same idea: 5 under the old rule, 17 under this one.
//
// The caught rate, in order, all on this table:
//   0 of 20  - what #101 measured, against the suite as it stood before G1-G5 existed.
//   18 of 20 - this ruler's first run (head 89e3162). The two half-misses: #78, whose guard mount had
//              no lock, and #99, whose second plant turned out to have no observable effect at all.
//   20 of 20 - after stage 2's contract gate (#105's class) and stage 4's rendered-text cases (#96's
//              rail shape), plus the #99 plant rewritten as the defect actually shipped.
// Historical note: `canonical` flags below record membership in #101's original 20 and nothing more.
// `run.mjs` also reports `invariantStrict`, which counts only checks whose name carries `[invariant]`,
// not merely an untagged name.
//
// ADJUDICATION (same table, gates removed rather than first-red counted): running with
// `DSH_REPLAY_SKIP_GATES=artifacts,docs` still read 20 of 20 — neither G3 (`artifact-semantics`) nor
// the docs gate was load-bearing for these 20 defects; their plants were caught upstream by unit /
// world / install / client / contract. On 2026-10-21 the user decided to retire both, so `FAST` is
// now four gates and this table's readings are taken against those four. What left with them, stated
// so it is not rediscovered the day something breaks: G3 also asserted that every path a generated
// world mounts exists in the package, and the docs gate held declared README section names, the
// CHANGELOG pair, the link graph and ten-locale parity. Nothing in this ruler covers those two.
//
// What the number is not: it does not say the suite catches the next defect. It says every defect this
// repository has suffered can be re-planted and is noticed. The residual risk is the classes with no
// row here at all - which is why the table only grows from a real report.

// Each plant can put its nearest gate first. Evidence describes the broken behavior in a
// failed check. A non-assertion exception also needs the expected product error and stack.
const FAST = ['unit', 'world', 'install', 'client']

/** @returns a multi-line find-string from its lines (keeps the table free of backslash soup). */
const span = (...lines) => lines.join('\n')

// Recreate both halves of #99 together. Either missing or ambiguous edit
// invalidates this plant, including during --dry.
function emptyStrip(fold) {
  const set = '      setPresetError(presetIssue || null)'
  const render = '          {presetError || error ? ('
  return before => {
    if (before.split(set).length !== 2 || before.split(render).length !== 2) return before
    return before.replace(set, '      setPresetError(' + fold + ')')
      .replace(render, '          {presetError !== null || error ? (')
  }
}

const BASE_UNITS = [
  // ---------------------------------------------------------------- A: the fake is kinder than the host
  {
    id: 'presets-namespace',
    evidence: /preset failure|healthy install opens the dialog/i,
    issue: 20,
    escape: 'A',
    klass: 'host-drift',
    canonical: true,
    symptom: 'plugin load dies on 0.1.2-rc.1: `Cannot read properties of undefined (reading agentPresets)`',
    trigger: 'a host that publishes the roster only as the `remote.agentPresets` namespace service',
    // Class property: reading a host service by a bare name instead of its namespace key.
    plants: [{
      file: 'src/client/index.ts',
      find: "    ctx.get('remote.agentPresets') as unknown as WslAgentPresetsNamespace | undefined",
      replace: "    ctx.get('agentPresets') as unknown as WslAgentPresetsNamespace | undefined",
      gates: ['client', ...FAST, 'node', 'contract'],
      note: 'the service key drifts back to the pre-0.1.2 spelling',
    }],
  },
  {
    id: 'persona-target-fields',
    evidence: /persona shape|persona suffix|prefix-only persona/i,
    issue: 22,
    escape: 'A',
    klass: 'host-drift',
    canonical: true,
    symptom: 'the WSL persona note is silently not appended, so the model loses its environment',
    trigger: 'a persona config whose model-facing text sits in `suffix:`/`prefix:` rather than `text:`',
    // Class property: the transform only knows one persona field shape.
    plants: [{
      file: 'src/host/variants.ts',
      find: "const PERSONA_TARGET_FIELDS = ['suffix', 'text', 'prefix'] as const",
      replace: "const PERSONA_TARGET_FIELDS = ['text'] as const",
      note: 'the append target list shrinks back to the single field the 0.1.2 presets used',
    }],
  },
  {
    id: 'execfile-result-shape',
    evidence: /default-distro readers|listDistros|promisify metadata|listing decodes/i,
    issue: 35,
    escape: 'A',
    klass: 'host-drift',
    canonical: true,
    symptom: 'the distribution picker reports "cannot list WSL distributions" although `wsl.exe -l` works',
    trigger: "a host that patches `child_process.execFile` with a wrapper lacking `util.promisify.custom`",
    // Class property: trusting a captured result to be `{ stdout, stderr }`.
    plants: [{
      file: 'src/shared/wsl.ts',
      find: '      settle({ stdout, stderr })',
      replace: '      settle(stdout as unknown as ExecFileResult)',
      note: 'the promise resolves the raw stream instead of the pair every caller destructures',
    }],
  },
  {
    id: 'js-yaml-unpinned',
    evidence: /runtime dependencies|js-yaml/i,
    issue: 47,
    escape: 'A',
    klass: 'packaging',
    canonical: true,
    symptom: '`未找到健康的 wsl preset`: zero `wsl-*` variants generated on Desktop',
    trigger: 'a sibling plugin hoists an incompatible major over this package’s `*` range for js-yaml',
    // Class property: a parse-critical dependency left to whatever the install tree hoists.
    plants: [
      {
        file: 'package.json',
        gates: ['install', ...FAST],
        find: '    "js-yaml": "^4.3.2"',
        replace: '    "js-yaml": "*"  ',
        note: 'the pinned 4.x range becomes whatever the hoisted tree happens to carry',
      },
      {
        // Ported from `scripts/mutation-sweep.mjs:manifest-drop-dep`, which carried no issue number;
        // #47 is the report that made the range load-bearing (a hoisted 5.x `load()` against a 4.x
        // schema is the second half of that issue).
        file: 'package.json',
        gates: ['install', ...FAST],
        find: '    "js-yaml": "^4.3.2"',
        replace: '    "js-yaml": "^5.0.0"',
        note: 'the range drifts to the major whose API does not take the 4.x schema',
      },
    ],
  },
  {
    id: 'jobs-pull-sources',
    evidence: /job_output|pull-source/i,
    issue: 56,
    escape: 'A',
    klass: 'host-drift',
    canonical: true,
    symptom: '`job_output` always answers `(no new output)` for a running background bash job',
    trigger: 'a 0.2.x jobs registry that pumps its ring only from `spec.output` pull-sources',
    // Class property: handing the producer only, and nothing for the registry to pull.
    plants: [{
      file: 'src/host/wsl-jobs.ts',
      find: span(
        "    output: [",
        "      { read: readStream('stdout') },",
        "      { channel: 'stderr', read: readStream('stderr') },",
        '    ],',
        '',
      ),
      replace: '',
      gates: ['node', ...FAST],
      note: "the spec stops declaring pull-sources, so the registry sees a silent job",
    }],
  },
  {
    id: 'undeclared-bare-import',
    evidence: /specifier.*declared/i,
    issue: 89,
    escape: 'A',
    klass: 'packaging',
    canonical: true,
    symptom: 'every `wsl-*` variant shows 加载失败; five `file:` rows "never started"',
    trigger: 'a mounted provider file whose bare import resolves in no closure the profile carries',
    // Class property: a mounted file importing something no tree in the profile provides. #89 itself
    // was a resolution shape (`link:` installs), which no line of `src/` answers — this is the
    // package-level signal `artifact-semantics` was written to read.
    plants: [{
      file: 'src/host/wsl-image-tool.ts',
      find: "import { extname } from 'node:path'",
      replace: span("import { extname } from 'node:path'", "import { safeLoad } from 'js-yaml-safe'", ''),
      gates: ['install', ...FAST],
      note: 'a bare specifier that is in no closure enters a mounted file',
    }],
  },

  // ---------------------------------------------------------------- B: an assertion that cannot fail
  {
    id: 'jobs-producer-without-tools',
    evidence: /producer.*job tools|background-job producer/i,
    issue: 5,
    escape: 'B',
    klass: 'host-drift',
    canonical: true,
    symptom: 'a minimal mode whose roster the transform changed anyway (the reported chain-of-thought loss was never a plugin fix)',
    trigger: 'a source preset that carries the job tools, detected by a rule that stopped matching',
    // Class property: deriving "does this preset already have the job tools" from its roster text.
    plants: [{
      file: 'src/host/variants.ts',
      find: "  if (source.includes('tool-jobs')) sawJobs = true",
      replace: "  if (source.includes('tool-jobs-none')) sawJobs = true",
      note: 'the roster probe stops matching, so the world mounts a producer beside no job tools',
    }],
  },
  {
    id: 'frontmatter-block-scalar',
    evidence: /frontmatter|block scalar/i,
    issue: 12,
    escape: 'B',
    klass: 'input-shape',
    canonical: true,
    symptom: 'a skill whose `description:` is a YAML block scalar is dropped from the catalog in silence',
    trigger: '`description: |` (literal) or `description: >` (folded) in a SKILL.md frontmatter block',
    // Class property: the frontmatter parser handling only single-line scalars. #12 item 5.
    plants: [{
      file: 'src/host/wsl-skills.ts',
      find: "      if (value.text !== '') fields.set(block[1] ?? '', value.text)",
      replace: "      if (value.text !== '' && block[2] === '>') fields.set(block[1] ?? '', value.text)",
      gates: ['win32', ...FAST],
      note: 'one of the two block-scalar spellings stops being stored',
    }],
  },
  {
    id: 'persona-placeholder',
    evidence: /prompt variable|reference occurrence/i,
    issue: 87,
    escape: 'B',
    klass: 'host-drift',
    canonical: true,
    symptom: 'every `wsl-*` session fails at turn 1 step 1: `unknown prompt variable "{{cwd}}"`',
    trigger: 'the appended persona sentence carries a `{{…}}` group the host no longer registers',
    // Class property: introducing a prompt variable into text this plugin appends. The lock is the
    // shape scan (no `{{` in what we add, on four persona shapes), not the byte string `{{cwd}}`.
    plants: [{
      file: 'src/host/variants.ts',
      find: "const PERSONA_APPEND = ' Your working directory is inside a WSL (Windows Subsystem for Linux) distribution: the bash tool and the file read/write/edit tools use Linux paths, and the Windows filesystem is reachable as /mnt/<drive> for file migration.'",
      replace: "const PERSONA_APPEND = ' Your working directory is inside a WSL (Windows Subsystem for Linux) distribution: the bash tool and the file read/write/edit tools use Linux paths, and the Windows filesystem is reachable as /mnt/<drive> for file migration. The session directory is {{cwd}}.'",
      note: 'a template group re-enters the sentence this plugin appends',
    }],
  },

  // ---------------------------------------------------------------- C: no apparatus on that surface
  {
    id: 'skill-scan-root',
    evidence: /project root|ancestor|enclosing project/i,
    issue: 10,
    escape: 'C',
    klass: 'input-shape',
    canonical: true,
    symptom: 'the session sees an empty skill catalog although the workspace has nested projects with skills',
    trigger: 'a `\\\\wsl.localhost\\<distro>\\<root>` workspace with no `.git` at the root and skills below it',
    // Class property: scanning only the session cwd instead of the enclosing project.
    plants: [{
      file: 'src/host/wsl-skills.ts',
      find: '    const scanRoot = (await nearestGitAncestor(unc.distro, unc.linuxPath, this.io)) ?? unc.linuxPath',
      replace: '    const scanRoot = unc.linuxPath',
      gates: ['win32', ...FAST],
      note: 'the scan root stops walking up to the enclosing project',
    }],
  },
  {
    id: 'skill-cache-serve',
    evidence: /lookup from cache|watcher invalidates/i,
    issue: 25,
    escape: 'C',
    klass: 'lifecycle',
    canonical: true,
    symptom: 'every request in a UNC workspace takes ~30 s before it answers',
    trigger: 'a catalog already collected, on a tree big enough that re-walking the share costs seconds',
    // Class property: re-deriving published state on the request path instead of serving it.
    plants: [{
      file: 'src/host/wsl-skills.ts',
      find: span(
        '      this.cache.delete(cacheKey)',
        '      this.cache.set(cacheKey, cached)',
        '      return [...cached]',
        '',
      ),
      replace: '      this.cache.delete(cacheKey)\n',
      gates: ['win32', ...FAST],
      note: 'the published catalog is dropped instead of served, so the walk runs again per request',
    }],
  },
  {
    id: 'reference-translation',
    evidence: /rewriteReferenceAddress|drvfs path|internal translation/i,
    issue: 49,
    escape: 'C',
    klass: 'input-shape',
    canonical: true,
    symptom: 'a file reference in a WSL session opens as `error.notFound`',
    trigger: 'a reference address carrying an absolute Linux path (`/mnt/d/…`, `/etc/hosts`) in a WSL session',
    // Class property: the client half not translating Linux paths into the host’s address space.
    plants: [{
      file: 'src/client/references.ts',
      find: '  const translated = hostPathForLinuxReference(parsed.path, session.distro)',
      replace: '  const translated: string | null = null',
      gates: [...FAST, 'node'],
      note: 'the client stops translating, so the reference addresses a file that is not there',
    }],
  },
  {
    id: 'roster-failure-anonymous',
    evidence: /broken variant|roster|own reason/i,
    issue: 52,
    escape: 'C',
    klass: 'frontend-state',
    canonical: true,
    symptom: 'generation fails and the dialog shows one generic "plugin missing" sentence; the reason goes only to host stdout',
    trigger: 'a roster whose `wsl-*` entries carry a `broken` reason',
    // Class property: dropping the attributed reason on the way to the user.
    plants: [{
      file: 'src/client/index.ts',
      find: '    if (failures.length) return brokenMessage(failures, 0)',
      replace: "    if (failures.length) return t('error.presetMissing')",
      gates: ['node', ...FAST],
      note: 'the named variant list collapses back into the generic sentence',
    }],
  },
  {
    id: 'image-row-unmounted',
    evidence: /image read|read.image/i,
    issue: 54,
    escape: 'C',
    klass: 'packaging',
    canonical: true,
    symptom: '`read_image` always fails `cannot get property "fs" without inject` in a WSL session',
    trigger: "a world that isolates `fs`, where the host's injected-proxy lookup cannot cross the realm",
    // Class property: the world having no realm-safe answer for a tool name the model calls.
    plants: [{
      file: 'src/index.ts',
      find: String.raw`  const imagePath = join(packageRoot, 'lib', 'wsl-image-tool.js').replace(/\\/g, '/')`,
      replace: '  const imagePath: string | undefined = undefined',
      gates: ['node', ...FAST, 'contract'],
      note: 'the plugin stops mounting its own answer for `read_image`',
    }],
  },
  {
    id: 'run-code-guard-shape',
    evidence: /run_code|isWsl9pRoot/i,
    issue: 78,
    escape: 'C',
    klass: 'input-shape',
    canonical: true,
    symptom: '`run_code` dies at worker start on a UNC workspace root: `GetNamedSecurityInfoW failed (Win32 1)`',
    trigger: 'a `wsl-*` session, `workspace-write`, root `\\\\wsl.localhost\\…`',
    // Two plants, because #78 has two surfaces: the predicate that names the shape, and the mount that
    // installs it. A unit is only "caught" when both reddened.
    plants: [
      {
        file: 'src/host/wsl-run-code-guard.ts',
        find: String.raw`  return lowered.startsWith('\\\\wsl.localhost\\') || lowered.startsWith('\\\\wsl$\\')`,
        replace: String.raw`  return lowered.startsWith('\\\\wsl$\\')`,
        note: 'one of the two 9P root spellings stops being recognised',
      },
      {
        file: 'src/index.ts',
        find: '  applyRunCodeGuard(ctx)',
        replace: '  // planted: the guard is no longer mounted',
        gates: ['node', ...FAST],
        note: 'the guard exists but nothing installs it — the whole surface, not one branch',
      },
    ],
  },
  {
    id: 'drive-cwd-refused',
    evidence: /shell workdir|same world for the same cwd|drive spelling|windowsToMntPath|canonical \/mnt form/i,
    failure: /wsl-shell: workdir .* is not in the WSL execution world/,
    issue: 86,
    escape: 'C',
    klass: 'input-shape',
    canonical: true,
    symptom: '`grep`/`glob` always answer "only available in a WSL workspace session" in a `/mnt/<drive>` workspace',
    trigger: 'a session cwd that is a registered Windows drive path (`F:\\TechEnergy\\Code\\Scanner`)',
    // Class property: a provider that knows only the UNC and absolute-Linux cwd shapes, refusing the
    // drive shape instead of reading the distribution from the registration.
    plants: [
      {
        file: 'src/host/wsl-search.ts',
        find: '  const mnt = windowsToMntPath(cwd)',
        replace: '  const mnt = null as unknown as ReturnType<typeof windowsToMntPath>',
        gates: ['world', ...FAST, 'node'],
        note: 'the drive branch disappears, so a drive cwd names no world',
      },
      {
        // Ported from `scripts/mutation-sweep.mjs:paths-drive-case` (2026-10-20), where it was planted
        // without a defect number attached to it. #86 is that number: the same `/mnt/<drive>` key,
        // reached through the case-fold instead of the branch.
        file: 'src/shared/paths.ts',
        find: "return `/mnt/${(match[1] ?? '').toLowerCase()}",
        replace: "return `/mnt/${(match[1] ?? '')}",
        gates: [...FAST, 'node'],
        note: 'a drive letter stops being case-folded, so the same directory carries two keys',
      },
      {
        // Ported from `scripts/mutation-sweep.mjs:skills-read-share`. #86's mirror, never reported:
        // a drive workspace reads its skills through the 9P share again, which cannot serve drvfs.
        file: 'src/host/wsl-skills.ts',
        find: 'return mntToWindowsPath(linuxPath) ?? joinUnc(distro, linuxPath)',
        replace: 'return joinUnc(distro, linuxPath)',
        gates: ['world', ...FAST, 'win32'],
        note: 'a drive workspace reads its skill catalog through a share that cannot serve it',
      },
    ],
  },
  {
    id: 'empty-error-strip',
    evidence: /error row|blank message|empty error/i,
    issue: 99,
    escape: 'C',
    klass: 'frontend-state',
    canonical: true,
    symptom: 'a healthy install draws a red-bordered error strip containing no text at all',
    trigger: '`checkPreset()` answers `undefined` (healthy, or a stale generation) and the strip keys off `!== null`',
    // Check both a missing reply and an empty sentence. The preset state now
    // normalizes both before rendering, independently of directory errors.
    plants: [
      {
        // Both halves at once, because that is what #99 shipped as: the fold removed *and* the strip
        // keyed on non-null. Planting only the fold turned out to be no defect at all — the truthiness
        // check holds it, so the mutation has no observable effect, and an unobservable mutation is not
        // a measurement. Stage 4's tri-state case is what showed this; the row says why.
        file: 'src/client/AddWslWorkspace.tsx',
        patch: emptyStrip('presetIssue'),
        gates: ['client', ...FAST, 'node'],
        note: 'the pre-#99 pair: undefined reaches the state and the strip renders on non-null',
      },
      {
        file: 'src/client/AddWslWorkspace.tsx',
        patch: emptyStrip('presetIssue ?? null'),
        gates: ['client', ...FAST, 'node'],
        note: 'a blank string survives nullish folding and renders an empty strip',
      },
    ],
  },

  // ---------------------------------------------------------------- D: only reproduces on a real machine
  {
    id: 'wsl-exe-path-fallback',
    evidence: /PATH executable|UTF-?16LE (capture|listing)|odd-length UTF-8/i,
    issue: 36,
    escape: 'D',
    klass: 'host-drift',
    canonical: true,
    symptom: 'the distribution picker is empty / reports WSL2 missing while `wsl.exe -l -q` works in a terminal',
    trigger: "a host `PATH` that omits `System32`, so the bare `wsl.exe` name is unstartable",
    // Class property: spawning a PATH name with no absolute fallback.
    plants: [
      {
        file: 'src/shared/wsl.ts',
        find: '  return [wslPath, absolute]',
        replace: '  return [wslPath]',
        note: 'the absolute candidate is dropped from the list',
      },
      {
        // Ported from `scripts/mutation-sweep.mjs:decode-utf8-always`. Reported as #36 by its symptom —
        // an empty picker with nothing thrown — which is exactly what a mis-decoded UTF-16LE answer
        // produces: the names arrive as mojibake and every comparison misses.
        file: 'src/shared/wsl.ts',
        find: "return looksUtf16Le(buffer) ? buffer.toString('utf16le') : buffer.toString('utf8')",
        replace: "return buffer.toString('utf8')",
        note: 'the UTF-16LE sniff is dropped, so every distribution name arrives as mojibake',
      },
    ],
  },
  {
    id: 'fallback-interpreter-demotes',
    evidence: /interpreter|persistent shell/i,
    issue: 40,
    escape: 'D',
    klass: 'host-drift',
    canonical: true,
    symptom: 'every `bash` call in a WSL workspace returns `PTY shell exited during startup`',
    trigger: 'the relay interpreter resolves to the Electron executable while the substrate probe says PTY works',
    // Class property: trusting the substrate probe alone about whether a persistent shell can start.
    plants: [{
      file: 'src/shared/relay-node.ts',
      find: '  return probeSaysYes && relay !== undefined && relay.fallback !== true',
      replace: '  return probeSaysYes && relay !== undefined',
      gates: ['win32', ...FAST],
      note: 'a fallback interpreter no longer demotes the persistent shell',
    }],
  },
  {
    id: 'shell-seam-and-tier',
    evidence: /execute. seam|source PTY group|session tier mounts/i,
    issue: 50,
    escape: 'D',
    klass: 'host-drift',
    canonical: true,
    symptom: 'WSL bash is entirely unusable on 0.2.0-rc.2 while the file tools work (four independent points)',
    trigger: "the 0.2.x seam `ctx.shell.execute(resolve(spec)) → result()`, and a PTY assumed where the pipe session is the tier that works",
    // Two plants: the seam the host calls, and the tier decision that selects which world is generated.
    plants: [
      {
        file: 'src/shell.ts',
        find: '  async execute(spec: ShellExecSpec): Promise<ShellExecution> {',
        replace: '  async executeRenamed(spec: ShellExecSpec): Promise<ShellExecution> {',
        gates: ['node', ...FAST],
        note: 'the plugin stops answering the seam the 0.2.x host calls',
      },
      {
        file: 'src/index.ts',
        find: "        const shellMode: 'session' | 'pty' = process.env.DSH_WSL_PTY_SHELL === '1' ? 'pty' : 'session'",
        replace: "        const shellMode: 'session' | 'pty' = 'pty'",
        gates: ['node', ...FAST],
        note: 'the PTY tier is assumed rather than chosen, so the pipe session is never generated',
      },
    ],
  },

  // ---------------------------------------------------------------- extras (post-audit / duplicate reports)
  {
    id: 'stale-bundle-ships',
    evidence: /lib\//,
    issue: 95,
    escape: 'A',
    klass: 'packaging',
    canonical: false,
    symptom: 'the same `{{cwd}}` failure as #87, but against the published tarball',
    trigger: 'an artifact built before the fix landed, published anyway, so `lib/` carries text `src/` no longer does',
    // #95 was closed as a duplicate of #87; what is separately replayable is the pipeline facet — the
    // shipped bytes diverging from the source. This plant edits `lib/` on purpose and reverts it.
    plants: [{
      file: 'lib/index.js',
      find: 'const PERSONA_APPEND = " Your working directory is inside a WSL (Windows Subsystem for Linux) distribution: the bash tool and the file read/write/edit tools use Linux paths, and the Windows filesystem is reachable as /mnt/<drive> for file migration.";',
      replace: 'const PERSONA_APPEND = " Your working directory is inside a WSL (Windows Subsystem for Linux) distribution: the bash tool and the file read/write/edit tools use Linux paths, and the Windows filesystem is reachable as /mnt/<drive> for file migration. The session directory is {{cwd}}.";',
      gates: ['libsync', ...FAST],
      note: 'the committed bundle carries a placeholder the source does not',
    }],
  },
  {
    id: 'rail-letter-blank',
    evidence: /rail form|rail draws/i,
    issue: 96,
    escape: 'C',
    klass: 'frontend-state',
    canonical: false,
    symptom: 'a lone "W" sits in the bottom-left corner of the collapsed sidebar',
    trigger: 'the rail form of the trigger (`wide === false`) renders only the letter glyph',
    // Class property: a rendered surface no test opens. The rail shape has never been mounted by the
    // suite; this plant is here to keep that statement measured rather than asserted.
    plants: [{
      file: 'src/client/AddWslWorkspace.tsx',
      find: '      <span className="dww-letter" aria-hidden="true">W</span>',
      replace: '      <span className="dww-letter" aria-hidden="true"> </span>',
      gates: ['client', ...FAST],
      note: 'the glyph the user complains about changes; nothing compares what the rail renders',
    }],
  },
  {
    id: 'duplicate-tool-name',
    evidence: /world group|repeated top-level row|registered twice|tool-name collision/i,
    issue: 105,
    escape: 'A',
    klass: 'host-drift',
    canonical: false,
    symptom: '`wsl-standard` never mounts: `tool "read_image" is already registered in this scope`',
    trigger: 'a generated world in which two rows register the same model-facing tool name',
    // Class property: two rows claiming one tool name. Offline gates compare row **ids** and the row
    // count, never the name set the host will reject — so this plant is the measurement of that gap.
    plants: [{
      file: 'src/host/variants.ts',
      patch: before => {
        const lines = before.split('\n')
        const hits = lines.reduce((count, line) => (line.includes('- id: ${IMAGE_ROW_ID}') ? count + 1 : count), 0)
        if (hits !== 1) return before
        const index = lines.findIndex(line => line.includes('- id: ${IMAGE_ROW_ID}'))
        const pair = [lines[index], lines[index + 1]]
        const twin = [pair[0].replace('- id: ${IMAGE_ROW_ID}', '- id: ${IMAGE_ROW_ID}-twin'), pair[1]]
        return [...lines.slice(0, index + 2), ...twin, ...lines.slice(index + 2)].join('\n')
      },
        gates: ['contract', ...FAST, 'node'],
        note: 'a second row mounts the same tool name under a different id',
      },
      {
        // Ported from `scripts/mutation-sweep.mjs:variants-world-twice`. The sweep planted it as a
        // copy/paste with no defect behind it; #105 is the report that says what the loader does when
        // the world declares one thing twice — it refuses the whole variant.
        file: 'src/host/variants.ts',
        find: '  result.push(wslWorldGroup(shellPath, fsPath, sawEditor, persistent, sawSearch ? searchPath : undefined, jobsPath, sawJobs, imagePath, options?.subprocessPath))',
        replace: '  result.push(wslWorldGroup(shellPath, fsPath, sawEditor, persistent, sawSearch ? searchPath : undefined, jobsPath, sawJobs, imagePath, options?.subprocessPath))\n  result.push(wslWorldGroup(shellPath, fsPath, sawEditor, persistent, sawSearch ? searchPath : undefined, jobsPath, sawJobs, imagePath, options?.subprocessPath))',
        gates: [...FAST, 'node', 'contract'],
        note: 'the world group is pushed twice, so every row id it carries appears twice',
      },
    ],
  },

  // ------------------------------------------- post-#101 extras (targeted regression vs. device)
  {
    id: 'drive-workspace-no-exit',
    evidence: /registered key|drive key|workspace removal/i,
    issue: 129,
    escape: 'C',
    klass: 'lifecycle',
    canonical: false,
    symptom: 'a `/mnt/<drive>` workspace can never be un-registered: deleting the session, workspace or directory does not release the WSL binding',
    trigger: 'a registration written under a Windows drive key whose only delete resolves the key as a WSL UNC path',
    // Class property: an entry point with no matching exit for one of the two key spellings the store carries.
    plants: [{
      file: 'src/shared/wsl-credentials.ts',
      find: '  const key = canonicalWslUnc(path) ?? canonicalWindowsPath(path)',
      replace: '  const key = canonicalWslUnc(path)',
      gates: [...FAST, 'node'],
      note: "the store's only exit resolves drive-keyed registrations as a UNC path, so they throw and survive",
    }],
  },
  {
    id: 'nested-delegation-group',
    evidence: /delegation|nested group/i,
    issue: 132,
    escape: 'A',
    klass: 'host-drift',
    canonical: false,
    symptom: '0.2.x copies a live `dsh-tool-subagent` into every WSL variant: `tool "subagent" is already registered in this scope`',
    trigger: "a host whose shipped preset nests the delegation package inside a `cordis:group` at six-space indent",
    // Class property: the delegation detector recognises only one indent / entry shape, so a nested
    // mount survives whole — or, if rows alone are filtered, leaves an inactive group (#132's second finding).
    plants: [{
      file: 'src/host/variants.ts',
      find: "    const group = entry.group === true || entry.name === 'cordis:group'",
      replace: '    const group = false',
      gates: [...FAST, 'node', 'contract'],
      note: 'the parsed-declaration filter stops descending into cordis:group, so nested delegation is missed',
    }],
  },
  {
    id: 'source-session-world',
    evidence: /source execution world|translates a file reference|translated from the registered distribution|keep the source session/i,
    issue: 142,
    escape: 'C',
    klass: 'input-shape',
    canonical: false,
    symptom: 'a Linux file link from a WSL session in an ordinary Windows workspace opens as not found',
    trigger: 'a session with a Windows drive cwd whose execution world is WSL, without a WSL workspace registration',
    // Class property: deciding a link's execution world from workspace registration instead of the source session.
    plants: [{
      file: 'src/client/index.ts',
      find: '        if (!isWslUnc(cwd) && canonicalWindowsPath(cwd) === null) return undefined',
      replace: '        if (!isWslWorkspace(cwd, wslWindowsPaths)) return undefined',
      gates: ['node', ...FAST, 'contract'],
      note: 'reference lookup demands a registered WSL workspace before consulting the source session world',
    }],
  },
  {
    id: 'watch-poll-disabled',
    evidence: /file change feed|watchPollMs/i,
    failure: /wsl-fs: change observation is disabled/,
    issue: 150,
    escape: 'D',
    klass: 'lifecycle',
    canonical: false,
    symptom: 'a WSL document preview never auto-refreshes: `fs.watch` on a 9P share fails `EISDIR`',
    trigger: 'a file changed from inside the distribution while the host watches the `\\\\wsl.localhost\\…` share',
    // Class property: inheriting a local OS watcher on a share that cannot watch, instead of observing by polling.
    plants: [{
      file: 'src/fs.ts',
      find: '    watchPollMs: z.number().min(0).default(5_000),',
      replace: '    watchPollMs: z.number().min(0).default(0),',
      gates: ['node', ...FAST, 'win32'],
      note: 'the 9P change feed falls back to reject-by-default instead of polling while a watch is held',
    }],
  },
]

// ---------------------------------------------------------------------------
// Unified defect catalog.
//
// One unit per defect class. Each variant in `variants` is one distinct way the defect comes back, and
// may carry up to two observation arms:
//   · `replay` — edit a working-tree `src/` file and redden offline gates (`tests/replay/run.mjs`);
//   · `drill`  — edit a disposable copy and redden an independent-oracle probe (`acceptance/drills.mjs`
//                for `bucket: 'acceptance'`, `acceptance/corpus-drills.mjs` for `bucket: 'corpus'`).
// Merging rule used here: two definitions that inject the same logical fault are ONE variant with two
// observation arms (e.g. #50's renamed `execute` and drill D7). Duplicates are never listed twice.
// `lib/@utf16-decoder` is a logical filename resolved by content in `lib/` by the drill executor.

const D1_GUARD = 'if (sample < 2 || sample % 2 !== 0) return false;'
const D6_GUARD = 'if (webServer === void 0) {\n\t\tconsole.warn("dsh-wsl-workspace: this host exposes no webServer service; the dialog data route is not registered");\n\t\treturn;\n\t}'
const DECODER_FILE = 'lib/@utf16-decoder'

const acceptanceDrill = (drillId, mechanism, name, mode, probe, patches, defectPatches) => ({
  bucket: 'acceptance', drillId, mechanism, name, mode, probe, patches,
  ...(defectPatches === undefined ? {} : { defectPatches }),
})

const D1_DRILL = acceptanceDrill(
  'D1', 'F2/I1', 'odd-length UTF-8 NUL silently decoded as UTF-16LE', 'control-first', 'p2-encoding.mjs',
  [{ file: DECODER_FILE, find: 'function looksUtf16Le(buffer) {', replace: `function looksUtf16Le(buffer) {\n\t${D1_GUARD}` }],
  [{ file: DECODER_FILE, find: `\t${D1_GUARD}\n`, replace: '' }],
)
const D2_DRILL = acceptanceDrill(
  'D2', 'F3/I3', 'caller cancellation misclassified as timedOut', 'inject', 'p6-termination.mjs',
  [{ file: 'lib/shell.js',
    find: 'const timedOut = armed !== void 0 && timeoutOf(armed.signal, "WSL_BASH_TIMEOUT") !== void 0;',
    replace: 'const timedOut = armed !== void 0 && armed.signal.aborted === true;' }],
)
const D3_DRILL = acceptanceDrill(
  'D3', 'F2/I1', 'truncation flag hidden while output is spilled', 'inject', 'p3-truncation.mjs',
  [{ file: 'lib/shell.js', find: 'truncated: read.lossy,', replace: 'truncated: false,' }],
)
const D4_DRILL = acceptanceDrill(
  'D4', 'F3/I5', 'cancel/stop does not propagate to the Linux child', 'inject', 'p7-cleanup.mjs',
  [{ file: 'lib/shell.js',
    find: 'this.spawnSpec(plan, spec, spec.stdoutMaxBytes, armed?.signal ?? spec.signal)',
    replace: 'this.spawnSpec(plan, spec, spec.stdoutMaxBytes, void 0)' },
  { file: 'lib/shell.js', find: 'running.terminate();', replace: 'void 0;' }],
)
const D5_DRILL = acceptanceDrill(
  'D5', 'F1/I2', 'drive-letter cwd refused by the WSL executor', 'inject', 'p9-drive-cwd.mjs',
  [{ file: 'lib/shell.js', find: 'const mnt = windowsToMntPath(workdir);', replace: 'const mnt = null;' }],
)
const D6_DRILL = acceptanceDrill(
  'D6', 'F4/I7', 'plugin crashes when webServer service is absent', 'control-first', 'p11a-host-absence.mjs',
  [{ file: 'lib/index.js', find: 'const webServer = ctx.get("webServer");',
    replace: `const webServer = ctx.get("webServer");\n\t${D6_GUARD}` }],
  [{ file: 'lib/index.js', find: `\t${D6_GUARD}\n`, replace: '' }],
)
const D7_DRILL = acceptanceDrill(
  'D7', 'F4/I7', '0.2.x host shell seam execute() removed / artifact drift', 'inject', 'p11b-seam.mjs',
  [{ file: 'lib/shell.js', find: 'async execute(spec) {', replace: 'async exec(spec) {' }],
)
const D8_DRILL = {
  ...acceptanceDrill('D8', 'F6/I6', 'healthy client renders an error strip / false-green UI', 'host', 'p16-client-e2e.mjs', []),
}

const CATALOG_UNITS = BASE_UNITS.map(unit => ({
  id: unit.id,
  evidence: unit.evidence,
  failure: unit.failure,
  issue: unit.issue,
  origin: unit.canonical ? 'audit-101' : 'post-101',
  escape: unit.escape,
  klass: unit.klass,
  symptom: unit.symptom,
  trigger: unit.trigger,
  variants: unit.plants.map((plant, index) => ({
    id: `${unit.id}-${index + 1}`,
    note: plant.note,
    replay: { ...plant },
  })),
}))
const byUnitId = new Map(CATALOG_UNITS.map(unit => [unit.id, unit]))
const addVariant = (unitId, variant) => byUnitId.get(unitId).variants.push(variant)

// Cross-channel merges: one variant, both an offline-gate observation and an independent-probe observation.
byUnitId.get('shell-seam-and-tier').variants[0].id = 'shell-execute-method-renamed'
byUnitId.get('shell-seam-and-tier').variants[0].drill = D7_DRILL

addVariant('wsl-exe-path-fallback', {
  id: 'utf16le-odd-length-guard',
  note: 'the even-length guard in looksUtf16Le is dropped, so a 3-byte NUL capture decodes as UTF-16LE',
  replay: {
    file: 'src/shared/wsl.ts',
    find: '  if (sample < 2 || sample % 2 !== 0) return false',
    replace: '  if (sample < 2) return false',
    gates: ['unit'],
    note: 'the even-length guard in looksUtf16Le is dropped, so a 3-byte NUL capture decodes as UTF-16LE',
  },
  drill: D1_DRILL,
})

addVariant('drive-cwd-refused', {
  id: 'shell-drive-workdir-unmapped',
  note: 'the shell executor itself refuses a drive-letter workdir instead of mapping it to /mnt/<drive>',
  replay: {
    file: 'src/shell.ts',
    find: '      const mnt = windowsToMntPath(workdir)',
    replace: '      const mnt = null as unknown as ReturnType<typeof windowsToMntPath>',
    gates: ['node', ...FAST],
    note: 'the shell executor itself refuses a drive-letter workdir instead of mapping it to /mnt/<drive>',
  },
  drill: D5_DRILL,
})

// D8's calibration observation rides under #99 without a low-quality duplicate `true ?` replay plant.
addVariant('empty-error-strip', {
  id: 'error-strip-unconditional-host',
  note: 'the error strip renders unconditionally on a healthy preset (observed on the real host by P16/CDP)',
  drill: D8_DRILL,
})

// High-value orthogonal variants on existing classes (spelling symmetry, partial-group survival,
// explicit opt-out vs default, path-spelling veto). Every one was verified to redden a gate on its own.
addVariant('drive-workspace-no-exit', {
  id: 'drive-letter-case-asymmetric-key',
  note: 'drive-letter case is not folded in canonicalWindowsPath, so removal misses keys written via another case',
  replay: {
    file: 'src/shared/paths.ts',
    find: '  return `${(match[1] ?? \'\').toLowerCase()}:\\\\${rest}`',
    replace: '  return `${match[1] ?? \'\'}:\\\\${rest}`',
    gates: ['unit'],
    note: 'drive-letter case is not folded in canonicalWindowsPath, so removal misses keys written via another case',
  },
})
addVariant('nested-delegation-group', {
  id: 'delegation-children-stripped-in-group',
  note: 'the filter strips delegation rows inside a group but keeps the group and its bystanders alive',
  replay: {
    file: 'src/host/variants.ts',
    find: '  return rows.filter(row => !mounts(row, new Set()))',
    replace: "  return rows.filter(row => { const r = row as { config?: unknown } | null; if (r !== null && typeof r === 'object' && Array.isArray(r.config) && mounts(row, new Set())) { r.config = r.config.filter(c => !mounts(c, new Set())); return true } return !mounts(row, new Set()) })",
    gates: ['unit'],
    note: 'the filter strips delegation rows inside a group but keeps the group and its bystanders alive',
  },
})
addVariant('watch-poll-disabled', {
  id: 'explicit-watch-optout-ignored',
  note: 'explicit watchPollMs: 0 opt-out is overridden back to polling — default and opt-out contract broken from the other side',
  replay: {
    file: 'src/fs.ts',
    find: '    this.watchPollMs = config.watchPollMs',
    replace: '    this.watchPollMs = config.watchPollMs === 0 ? 5_000 : config.watchPollMs',
    gates: ['node', ...FAST],
    note: 'explicit watchPollMs: 0 opt-out is overridden back to polling — default and opt-out contract broken from the other side',
  },
})
addVariant('source-session-world', {
  id: 'unc-only-veto-refuses-drive',
  note: 'link translation only accepts UNC cwds and refuses Windows drive cwds outright',
  replay: {
    file: 'src/client/index.ts',
    find: '        if (!isWslUnc(cwd) && canonicalWindowsPath(cwd) === null) return undefined',
    replace: '        if (!isWslUnc(cwd)) return undefined',
    gates: ['node', ...FAST],
    note: 'link translation only accepts UNC cwds and refuses Windows drive cwds outright',
  },
})

CATALOG_UNITS.push(
  {
    id: 'cancel-misclassified-as-timeout',
    issue: null,
    code: 'D2',
    origin: 'drill-calibration',
    escape: 'probe',
    klass: 'independent-oracle',
    symptom: 'caller abort is reported to the model as a timeout',
    trigger: 'timedOut keys off signal.aborted instead of the executor timeout reason',
    variants: [{
      id: 'caller-abort-reported-as-timeout',
      note: 'offline shell/session unit tests do not redden on this mutation; the P6 terminal-state oracle is its verified detector',
      drill: D2_DRILL,
    }],
  },
  {
    id: 'spill-hides-truncation',
    issue: null,
    code: 'D3',
    origin: 'drill-calibration',
    escape: 'probe',
    klass: 'independent-oracle',
    symptom: 'truncated output is reported with truncated=false while the rest spills to disk',
    trigger: 'finalOutput hardcodes truncated: false',
    variants: [{
      id: 'truncated-hardcoded-false',
      note: 'spill/session unit tests do not redden on this mutation; the P3 hash/spill oracle is its verified detector',
      drill: D3_DRILL,
    }],
  },
  {
    id: 'cancel-not-propagated-to-child',
    issue: null,
    code: 'D4',
    origin: 'drill-calibration',
    escape: 'probe',
    klass: 'independent-oracle',
    symptom: 'cancelling or disposing a shell leaves the Linux child running',
    trigger: 'abort signal is not passed to spawn and terminate() is skipped',
    variants: [{
      id: 'abort-signal-and-kill-dropped',
      note: 'offline shell/session unit tests do not redden on this mutation; the P7 /proc residue oracle is its verified detector',
      drill: D4_DRILL,
    }],
  },
  {
    id: 'webserver-absence-crash',
    evidence: /host without webServer/i,
    failure: /Cannot read properties of undefined \(reading 'register'\)/,
    issue: null,
    code: 'D6',
    origin: 'drill-calibration',
    escape: 'probe',
    klass: 'independent-oracle',
    symptom: 'a host without webServer crashes plugin load instead of skipping the dialog route by name',
    trigger: 'the webServer === undefined guard is removed',
    variants: [{
      id: 'webserver-guard-removed',
      note: 'apply() dereferences an absent webServer; caught offline by web-server-absence and on a real host by P11A',
      replay: {
        file: 'src/index.ts',
        find: "  if (webServer === undefined) {\n    console.warn('dsh-wsl-workspace: this host exposes no webServer service; the dialog data route is not registered')\n    return\n  }",
        replace: '',
        gates: ['node', ...FAST],
        note: 'apply() dereferences an absent webServer; caught offline by web-server-absence and on a real host by P11A',
      },
      drill: D6_DRILL,
    }],
  },
  {
    id: 'subagent-gate-release-boundary',
    evidence: /subagentgate|subagent gate/i,
    issue: 144,
    origin: 'post-101',
    escape: 'A',
    klass: 'host-drift',
    symptom: 'the subagent gate check always allows a host release that removed the gate',
    trigger: 'compareReleases check is replaced by a constant true',
    variants: [{
      id: 'gate-check-always-allows',
      note: 'hostLacksSubagentGate fails open; caught offline by variants tests and in a copy by the corpus drill command',
      replay: {
        file: 'src/host/variants.ts',
        find: '  return compareReleases(version, SUBAGENT_GATE_RELEASE) < 0',
        replace: '  return true; void compareReleases; void SUBAGENT_GATE_RELEASE',
        gates: ['unit'],
        note: 'hostLacksSubagentGate fails open; caught offline by variants tests and in a copy by the corpus drill command',
      },
      drill: {
        bucket: 'corpus', issue: '144', mode: 'inject',
        name: 'subagent gate release boundary fails closed',
        script: 'tests/variants.test.ts',
        patches: [{ file: 'src/host/variants.ts',
          find: '  return compareReleases(version, SUBAGENT_GATE_RELEASE) < 0',
          replace: '  return true; void compareReleases; void SUBAGENT_GATE_RELEASE' }],
      },
    }],
  },
  {
    id: 'subprocess-realm-argv-drift',
    issue: 146,
    origin: 'post-101',
    escape: 'D',
    klass: 'world-boundary',
    symptom: 'subprocess realm argv no longer passes --cd into the distribution',
    trigger: 'the --cd flag string in the packaged subprocess argv is renamed',
    variants: [{
      id: 'wsl-cd-flag-renamed',
      note: 'packaged --cd flag renamed to --cd-BROKEN; verified by the P14 probe against a disposable lib copy',
      drill: {
        bucket: 'corpus', issue: '146', mode: 'inject',
        name: 'subprocess realm argv executes inside the distribution (P14)',
        probe: 'p14-subprocess.mjs',
        patches: [{ file: 'lib/wsl-subprocess.js', find: '\t\t"--cd",', replace: '\t\t"--cd-BROKEN",' }],
      },
    }],
  },
)

// Exploration-branch absorptions: path/share re-addressing and skill discovery omissions. Each unit
// is anchored to a gate that reddens on the planted removal of its guard (no frozen denominator here).
CATALOG_UNITS.push(
  {
    id: 'share-linux-name-readdressed',
    evidence: /spellable|unspellable|joinUnc/i,
    issue: null,
    code: 'share-spellable',
    origin: 'exploration-absorb',
    escape: 'A',
    klass: 'world-boundary',
    symptom: 'a Linux name the 9P share cannot spell is re-addressed to another file or reported absent',
    trigger: 'the share spellability check is removed from joinUnc or from WslFileSystem path translation',
    variants: [
      {
        id: 'joinunc-spellability-guard-removed',
        note: 'joinUnc accepts backslash-bearing Linux names again and maps them onto a different segment path',
        replay: {
          file: 'src/shared/paths.ts',
          find: "  if (!isAbsoluteLinuxPath(linuxPath)) {\n    throw new Error(`wsl-workspace: cannot map a non-absolute Linux path \"${linuxPath}\" to UNC`)\n  }\n  assertNoBackslash(linuxPath)",
          replace: "  if (!isAbsoluteLinuxPath(linuxPath)) {\n    throw new Error(`wsl-workspace: cannot map a non-absolute Linux path \"${linuxPath}\" to UNC`)\n  }",
          gates: ['unit'],
          note: 'joinUnc drops its backslash refusal and re-addresses Linux backslash names; caught by the paths unit tests',
        },
      },
      {
        id: 'fs-translate-spellability-guard-removed',
        note: 'fs.translatePath skips its spellability guard, so relative backslashes and /mnt backslashes are silently re-addressed',
        replay: {
          file: 'src/fs.ts',
          find: '    assertShareSpellable(path)\n    if (isAbsoluteLinuxPath(path)) {',
          replace: '    if (isAbsoluteLinuxPath(path)) {',
          gates: ['node'],
          note: 'translatePath skips assertShareSpellable before /mnt and relative handling; caught by fs-execution-context tests',
        },
      },
    ],
  },
  {
    id: 'attachment-host-path-identity',
    evidence: /attachment|processPathFromHostPath/i,
    issue: null,
    code: 'host-attachment-path',
    origin: 'exploration-absorb',
    escape: 'A',
    klass: 'world-boundary',
    symptom: 'host attachment paths (images, file refs) reach WSL tools as unopenable Windows paths instead of /mnt paths',
    trigger: 'processPathFromHostPath stops translating WSL UNC / drive paths and leaves host UNC spellings unmapped',
    variants: [
      {
        id: 'host-path-unc-branch-dropped',
        note: 'processPathFromHostPath no longer translates WSL UNC host paths into Linux paths',
        replay: {
          file: 'src/fs.ts',
          find: "  override processPathFromHostPath(hostPath: string): string | undefined {\n    const unc = parseWslUnc(hostPath)\n    if (unc !== null) return unc.linuxPath\n    return windowsToMntPath(hostPath) ?? undefined\n  }",
          replace: "  override processPathFromHostPath(hostPath: string): string | undefined {\n    return windowsToMntPath(hostPath) ?? undefined\n  }",
          gates: ['node'],
          note: 'processPathFromHostPath drops the UNC translation branch; caught by fs-execution-context tests',
        },
      },
    ],
  },
  {
    id: 'skills-linked-project-skipped',
    evidence: /linked-in|symlink/i,
    issue: null,
    code: 'skills-linked-project',
    origin: 'exploration-absorb',
    escape: 'A',
    klass: 'world-boundary',
    symptom: 'a project linked into a workspace by symlink is absent from the skill catalog on 9P',
    trigger: 'probeDirectory treats a non-directory stat answer on a symlink as final and never asks readlink',
    variants: [
      {
        id: 'probe-directory-non-dir-continue-restored',
        note: 'non-directory stat on a symlink skips link resolution, dropping projects on 9P where stat does not throw',
        replay: {
          file: 'src/host/wsl-skills.ts',
          find: '      if (target.isDirectory()) {\n        children.push([childPath, depth + 1])\n        continue\n      }',
          replace: '      if (target.isDirectory()) children.push([childPath, depth + 1])\n      continue',
          gates: ['win32'],
          note: 'probeDirectory skips link resolution on non-directory stat; caught by wsl-skills 9P-link tests',
        },
      },
    ],
  },
  {
    id: 'skills-budget-silent-truncation',
    evidence: /budget warns|budget warning/i,
    issue: null,
    code: 'skills-truncation',
    origin: 'exploration-absorb',
    escape: 'A',
    klass: 'independent-oracle',
    symptom: 'when a skill walk hits its budget, a partial catalog is returned indistinguishably from a complete one',
    trigger: 'warnIfTruncated is silenced so no budget omission ever reaches control.warn',
    variants: [
      {
        id: 'skill-truncation-warning-silenced',
        note: 'warnIfTruncated returns early for every budget kind; caught by the wsl-skills truncation boundary tests',
        replay: {
          file: 'src/host/wsl-skills.ts',
          find: '    if (this.truncationWarned || truncated.length === 0 || this.control.warn === undefined) return',
          replace: '    return',
          gates: ['win32'],
          note: 'warnIfTruncated silenced; caught by wsl-skills budget truncation tests',
        },
      },
    ],
  },
)

// Absorbed from test/boundary-surface: stdin files staged for persistent-shell frames must not leak
// when a frame never reaches its own cleanup. Three distinct layers each carry their own plant.
CATALOG_UNITS.push({
  id: 'stdin-staging-cancellation-leak',
  evidence: /stdin stages|killed stdin frame|cancelled stdin frames/i,
  issue: null,
  code: 'stdin-staging-leak',
  origin: 'exploration-absorb',
  escape: 'A',
  klass: 'independent-oracle',
  symptom: 'a persistent-shell call with stdin leaves its temporary file behind in /tmp when cancelled or killed',
  trigger: 'frame cleanup removed, staged path dropped from session tracking, or kill-time cleanup skipped',
  variants: [
    {
      id: 'frame-inline-stdin-cleanup-removed',
      note: 'the frame no longer removes its staged stdin file after reading exit status; caught by offline protocol tests',
      replay: {
        file: 'src/host/wsl-bash-protocol.ts',
        find: "    + (stdinPayload === undefined ? '' : `rm -f -- '${path}'; `)",
        replace: "    + ''",
        gates: ['unit'],
        note: 'frame omits trailing rm -f of its staged stdin file; caught by wsl-bash-protocol tests',
      },
    },
    {
      id: 'session-staged-path-tracking-dropped',
      note: 'session stops recording staged stdin paths so kill-time cleanup never learns their names',
      replay: {
        file: 'src/host/wsl-bash-session.ts',
        find: '    if (frame.stdinPath !== undefined) this.pendingStdinPaths.add(frame.stdinPath)',
        replace: '    void frame.stdinPath',
        gates: ['node'],
        note: 'session does not track pending staged stdin paths; caught by offline wsl-bash-session invariant',
      },
    },
    {
      id: 'session-kill-stdin-cleanup-removed',
      note: 'kill() never runs removeStagedStdin so files of killed frames survive shell teardown',
      replay: {
        file: 'src/host/wsl-bash-session.ts',
        find: '    await this.removeStagedStdin()',
        replace: '    void 0',
        gates: ['node'],
        note: 'kill() skips removeStagedStdin; caught by offline wsl-bash-session invariant and real WSL probe',
      },
    },
  ],
})

/** The single defect catalog; release denominators are derived from it, never hardcoded. */
export const CATALOG = CATALOG_UNITS

/** Display label for a unit that has no numeric issue (drill-calibration classes carry `code`). */
export function unitLabel(unit) {
  if (unit.issue !== null && unit.issue !== undefined) return `#${unit.issue}`
  return unit.code ?? unit.id
}

/** The replay observation specs of a unit (flattened from variants that have a `replay` arm). */
export function replayVariants(unit) {
  return unit.variants
    .filter(variant => variant.replay !== undefined)
    .map(variant => ({ ...variant.replay, variantId: variant.id, note: variant.note ?? variant.replay.note }))
}

/** Keep the whole unit eligible, with the chosen variant’s gates first. */
export function gatesFor(unit, spec) {
  const ids = replayVariants(unit).flatMap(plant => plant.gates ?? FAST)
  return [...new Set([...(spec?.gates ?? []), ...ids])]
}

/**
 * The one place catalog sizes are computed. Both executors and `release-readings.mjs` call this so
 * the release denominator always equals the actual number of catalog entries and variants.
 */
export function catalogStats(catalog = CATALOG) {
  const replayUnits = catalog.filter(unit => replayVariants(unit).length > 0)
  const variants = catalog.flatMap(unit => unit.variants)
  const replayArms = variants.filter(variant => variant.replay !== undefined)
  const drills = variants.filter(variant => variant.drill !== undefined).map(variant => variant.drill)
  const acceptance = drills.filter(drill => drill.bucket === 'acceptance')
  const corpus = drills.filter(drill => drill.bucket === 'corpus')
  const probeOnly = catalog.filter(unit => replayVariants(unit).length === 0)
  return {
    catalogUnits: catalog.length,
    catalogVariants: variants.length,
    replayUnits: replayUnits.length,
    replayVariants: replayArms.length,
    acceptanceDrills: acceptance.length,
    corpusDrills: corpus.length,
    drillObservations: drills.length,
    probeOnlyUnits: probeOnly.length,
  }
}

