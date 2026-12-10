/**
 * The mutation table: one plant per new lock.
 *
 * Each entry removes (or flips) the implementation a lock stands for, so "the lock is green" stops
 * being evidence that it can bite. `node probes/mutate.mjs` applies them one at a time, runs only the
 * probe that is supposed to notice, and restores the file from its in-memory copy (verified against
 * `git diff`). A mutation that stays green is a missed lock, not a pass.
 *
 * A `find` string must occur exactly once: a plant that silently matches nothing would be counted as
 * a miss and prove nothing, so the runner reports it as INVALID instead.
 */
export const MUTATIONS = [
  // ---------------------------------------------------------------- preset face (#22/#87/#143/#144)
  {
    id: 'persona-target-fields-shrink',
    issue: 22,
    file: 'src/host/variants.ts',
    find: "const PERSONA_TARGET_FIELDS = ['suffix', 'text', 'prefix'] as const",
    replace: "const PERSONA_TARGET_FIELDS = ['text'] as const",
    probe: 'preset-surface',
    note: 'only the `text:` persona shape is amended; prefix/suffix silently lose the WSL note',
  },
  {
    id: 'persona-placeholder-reenters',
    issue: 87,
    file: 'src/host/variants.ts',
    find: "const PERSONA_APPEND = ' Your working directory is inside a WSL (Windows Subsystem for Linux) distribution: the bash tool and the file read/write/edit tools use Linux paths, and the Windows filesystem is reachable as /mnt/<drive> for file migration.'",
    replace: "const PERSONA_APPEND = ' Your working directory is inside a WSL (Windows Subsystem for Linux) distribution: the bash tool and the file read/write/edit tools use Linux paths, and the Windows filesystem is reachable as /mnt/<drive> for file migration. The session directory is {{cwd}}.'",
    probe: 'preset-surface',
    note: 'a template group re-enters the sentence this plugin appends',
  },
  {
    id: 'subagent-gate-always-drops',
    issue: 143,
    file: 'src/host/variants.ts',
    find: 'return compareReleases(version, SUBAGENT_GATE_RELEASE) < 0',
    replace: 'return version !== undefined && compareReleases(version, SUBAGENT_GATE_RELEASE) < 0 || version !== undefined',
    probe: 'preset-surface',
    note: 'the gate ignores the host release and always drops the delegation row',
  },
  {
    id: 'archive-candidates-ignore-argv',
    issue: 144,
    file: 'src/host/host-version.ts',
    find: '  for (const argument of [...(input.argv ?? []), ...(input.execArgv ?? [])]) {\n    const match = /^(.*?[\\\\/])app\\.asar(?:[\\\\/]|$)/i.exec(argument)\n    if (match !== null) add(join(match[1] ?? \'\', \'app.asar\'))\n  }',
    replace: '  // planted: a node-backed Desktop no longer names its install from argv',
    probe: 'preset-surface',
    note: 'the argv candidate disappears, so the packaged host reads as unidentified',
  },
  {
    id: 'install-patch-row-renamed',
    issue: 20,
    file: 'cordis.patch.yml',
    find: '    - id: wsl-workspace',
    replace: '    - id: wsl-workspace-dropped',
    probe: 'install-surface',
    note: 'the profile mounts a row the plugin route cannot answer for',
  },
  {
    id: 'relay-fallback-mounts-pty',
    issue: 40,
    file: 'src/shared/relay-node.ts',
    find: 'return probeSaysYes && relay !== undefined && relay.fallback !== true',
    replace: 'return probeSaysYes && relay !== undefined',
    probe: 'relay-surface',
    note: 'the Electron executable in disguise is accepted as a PTY interpreter again',
  },
  {
    id: 'stale-bundle-persona',
    issue: 95,
    file: 'src/host/variants.ts',
    find: "const PERSONA_APPEND = ' Your working directory is inside a WSL (Windows Subsystem for Linux) distribution: the bash tool and the file read/write/edit tools use Linux paths, and the Windows filesystem is reachable as /mnt/<drive> for file migration.'",
    replace: "const PERSONA_APPEND = ' Your working directory is inside a WSL (Windows Subsystem for Linux) distribution: the bash tool and the file read/write/edit tools use Linux paths, and the Windows filesystem is reachable as /mnt/<drive> for file migration. DRIFT'",
    probe: 'install-surface',
    note: 'the source changes but the committed bundle still ships the old sentence',
  },
  {
    id: 'js-yaml-range-unpinned',
    issue: 47,
    file: 'package.json',
    find: '"js-yaml": "^4.3.2"',
    replace: '"js-yaml": "*"',
    probe: 'preset-surface',
    note: 'the parse-critical dependency is left to whatever the install tree hoists',
  },
  {
    id: 'jobs-producer-guess',
    issue: 5,
    file: 'src/host/variants.ts',
    find: "  if (source.includes('tool-jobs')) sawJobs = true",
    replace: "  if (source.includes('tool-jobs-none')) sawJobs = true",
    probe: 'preset-surface',
    note: 'the producer row no longer follows the source job tools',
  },
  {
    id: 'bare-import-enters-lib',
    issue: 89,
    file: 'lib/wsl-image-tool.js',
    find: 'import { extname } from "node:path";',
    replace: 'import { extname } from "node:path";\nimport { safeLoad } from "js-yaml-safe";',
    probe: 'preset-surface',
    note: 'a bare specifier that is in no closure enters a mounted file',
  },

  // ---------------------------------------------------------------- skills face (#10/#25/#12/found)
  {
    id: 'skill-scan-root-fixed',
    issue: 10,
    file: 'src/host/wsl-skills.ts',
    find: '    const scanRoot = (await nearestGitAncestor(unc.distro, unc.linuxPath, this.io)) ?? unc.linuxPath',
    replace: '    const scanRoot = unc.linuxPath',
    probe: 'skills-surface',
    note: 'the scan root stops walking up to the enclosing project',
  },
  {
    id: 'skill-cache-not-served',
    issue: 25,
    file: 'src/host/wsl-skills.ts',
    find: '      this.cache.delete(cacheKey)\n      this.cache.set(cacheKey, cached)\n      return [...cached]',
    replace: '      this.cache.delete(cacheKey)',
    probe: 'skills-surface',
    note: 'the published catalog is dropped instead of served, so the walk runs again per request',
  },
  {
    id: 'skill-block-scalar-folded-only',
    issue: 12,
    file: 'src/host/wsl-skills.ts',
    find: "      if (value.text !== '') fields.set(block[1] ?? '', value.text)",
    replace: "      if (value.text !== '' && block[2] === '>') fields.set(block[1] ?? '', value.text)",
    probe: 'skills-surface',
    note: 'one of the two block-scalar spellings stops being stored',
  },

  {
    id: 'skill-truncation-signal-removed',
    issue: 'silent-catalog-truncation',
    file: 'src/host/wsl-skills.ts',
    find: "console.warn(`dsh-wsl-workspace: WSL skill catalog truncated (${[...truncated].sort().join(', ')}) — the catalog is a bounded view of the tree, not the whole tree`)",
    replace: 'void truncated',
    probe: 'skills-surface',
    note: 'the only trace of a budget cut disappears, so the catalog is silently partial again',
  },
  {
    id: 'skill-links-ignored',
    issue: 'skills-linked-project-ignored',
    file: 'src/host/wsl-skills.ts',
    find: 'if (links.length > 0 && io.resolveLinks !== undefined && linksResolved < MAX_LINK_RESOLUTIONS) {',
    replace: 'if (false) {',
    probe: 'skills-surface',
    note: 'a project linked into the workspace is no longer followed',
  },

  // ---------------------------------------------------------------- client face (#96/#99/#52/#49)
  {
    id: 'client-wide-label-removed',
    issue: 96,
    file: 'lib/client.js',
    find: ', wide ? t("action.add") : null]',
    replace: ', null]',
    probe: 'client-surface',
    note: 'the wide trigger drops its text label and renders the lone W again',
  },
  {
    id: 'client-error-strip-blank',
    issue: 99,
    file: 'lib/client.js',
    find: 'error ? /* @__PURE__ */',
    replace: 'error !== null ? /* @__PURE__ */',
    probe: 'client-surface',
    note: 'the strip keys off non-null, so an empty message draws a red-bordered row',
  },
  {
    id: 'client-roster-reason-dropped',
    issue: 52,
    file: 'lib/client.js',
    find: 'for (const failure of failed) lines.push(`${t("error.presetBrokenOne")}${failure.id}：${failure.reason}`);',
    replace: 'for (const failure of failed) lines.push(`${t("error.presetBrokenOne")}${failure.id}`);',
    probe: 'client-surface',
    note: "the host's own reason is dropped on the way to the user",
  },
  {
    id: 'client-roster-count-dropped',
    issue: 52,
    file: 'lib/client.js',
    find: 'if (count !== void 0) lines.push(`${t("error.presetBrokenCount")}${count.produced}/${count.sources}`);',
    replace: 'if (false) lines.push(`${t("error.presetBrokenCount")}${count.produced}/${count.sources}`);',
    probe: 'client-surface',
    note: 'the 5/6 denominator disappears from the dialog',
  },
  {
    id: 'client-reference-untranslated',
    issue: 49,
    file: 'src/client/references.ts',
    find: 'const translated = hostPathForLinuxReference(parsed.path, session.distro)',
    replace: 'const translated: string | null = null',
    probe: 'client-surface',
    note: 'a Linux path reference stops being translated into the host address space',
  },

  // ---------------------------------------------------------------- encodings and stdin boundaries
  {
    id: 'decode-odd-length-utf16',
    issue: 36,
    file: 'src/shared/wsl.ts',
    find: 'if (sample < 2 || sample % 2 !== 0) return false',
    replace: 'if (sample < 2) return false',
    probe: 'equivalence',
    note: 'an odd-length UTF-8 capture with one NUL is decoded as UTF-16LE and loses its last byte',
  },
  {
    id: 'encoding-sniff-disabled',
    issue: 36,
    file: 'src/shared/wsl.ts',
    find: "return looksUtf16Le(buffer) ? buffer.toString('utf16le') : buffer.toString('utf8')",
    replace: "return buffer.toString('utf8')",
    probe: 'equivalence',
    note: 'the UTF-16LE sniff is dropped; every UTF-16 answer arrives as mojibake',
  },
]