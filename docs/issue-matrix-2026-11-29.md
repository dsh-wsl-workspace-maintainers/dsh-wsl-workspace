# 2-D inspection matrix — seam × failure mode

Generated from `tests/replay/defects.mjs` (29 units: 25 reported, 4 found), `ci/risk-model.mjs` (seams/classes/probes) and the `@risk` checks. A row is a seam; a column is one of the four ways an inspection can miss a seam bug. `--check` fails when an issue sits in a cell with no per-PR evidence, or when a B issue has no negative/control check. `not observed` is a cell the corpus does not report and no evidence currently covers; it is a blind cell, not a pass.

| mode | meaning | issues |
| --- | --- | --- |
| `A` | fake kinder than host (fidelity) | 13 |
| `B` | assertion cannot fail (kill power) | 3 |
| `C` | no apparatus on that surface (surface coverage) | 10 |
| `D` | real machine only (environment fidelity) | 3 |

Cells: **48** — issue-covered **14**, covered with no issue **28**, N/A **6**, gap **0**, not observed **0**.

## Matrix

| Seam | Mode | Issues | Current evidence | Status |
| --- | --- | --- | --- | --- |
| `S-PATH` | `A` fake kinder than host (fidelity) | FOUND attachment-host-path-identity, FOUND backslash-name-readdressed | path-real (per-PR) | **covered** |
| `S-PATH` | `B` assertion cannot fail (kill power) | — | tests/fs-execution-context.test.ts :: a Linux path carrying a backslash is refused rather than re-addressed through the share; tests/fs-policy.test.ts :: workspace-write allows a write inside the workspace | **covered (no issue)** |
| `S-PATH` | `C` no apparatus on that surface (surface coverage) | — | 6 class(es) per-PR | **covered (no issue)** |
| `S-PATH` | `D` real machine only (environment fidelity) | — | path-real (per-PR) | **covered (no issue)** |
| `S-PROCESS` | `A` fake kinder than host (fidelity) | — | bash-session-real (per-PR), bash-session-real (per-PR) | **covered (no issue)** |
| `S-PROCESS` | `B` assertion cannot fail (kill power) | — | tests/wsl-jobs.test.ts :: a finished job reports its exit code, and a live one is not an outcome | **covered (no issue)** |
| `S-PROCESS` | `C` no apparatus on that surface (surface coverage) | — | 6 class(es) per-PR | **covered (no issue)** |
| `S-PROCESS` | `D` real machine only (environment fidelity) | — | bash-session-real (per-PR), bash-session-real (per-PR) | **covered (no issue)** |
| `S-PROTOCOL` | `A` fake kinder than host (fidelity) | — | protocol-measured (per-PR) | **covered (no issue)** |
| `S-PROTOCOL` | `B` assertion cannot fail (kill power) | — | tests/wsl-bash-protocol.test.ts :: a complete frame settles with the exit code and the shell state; tests/wsl-bash-protocol.test.ts :: a long stdin payload keeps the frame on one line | **covered (no issue)** |
| `S-PROTOCOL` | `C` no apparatus on that surface (surface coverage) | — | 14 class(es) per-PR | **covered (no issue)** |
| `S-PROTOCOL` | `D` real machine only (environment fidelity) | — | protocol-measured (per-PR) | **covered (no issue)** |
| `S-SEARCH` | `A` fake kinder than host (fidelity) | — | search-real (per-PR) | **covered (no issue)** |
| `S-SEARCH` | `B` assertion cannot fail (kill power) | — | tests/wsl-search.test.ts :: treats max-1 and max as complete and max+1 as capped in both text and card | **covered (no issue)** |
| `S-SEARCH` | `C` no apparatus on that surface (surface coverage) | #86 drive-cwd-refused | 5 class(es) per-PR | **covered** |
| `S-SEARCH` | `D` real machine only (environment fidelity) | — | search-real (per-PR) | **covered (no issue)** |
| `S-SKILLS` | `A` fake kinder than host (fidelity) | FOUND skills-linked-project-ignored | skills-real (per-PR) | **covered** |
| `S-SKILLS` | `B` assertion cannot fail (kill power) | #12 frontmatter-block-scalar | tests/capabilities/skills.test.mjs :: a block scalar ends at the first non-indented line | **covered** |
| `S-SKILLS` | `C` no apparatus on that surface (surface coverage) | #10 skill-scan-root, #25 skill-cache-serve, FOUND silent-catalog-truncation | 13 class(es) per-PR | **covered** |
| `S-SKILLS` | `D` real machine only (environment fidelity) | — | skills-real (per-PR) | **covered (no issue)** |
| `S-JOBS` | `A` fake kinder than host (fidelity) | #56 jobs-pull-sources | host-materialize (per-PR), session-gate (per-PR) | **covered** |
| `S-JOBS` | `B` assertion cannot fail (kill power) | #5 jobs-producer-without-tools | tests/capabilities/jobs.test.mjs :: overflow output preserves loss and spill metadata without duplicate replay; tests/variants.test.ts :: the producer check can fail: a producer without its job tools is detected | **covered** |
| `S-JOBS` | `C` no apparatus on that surface (surface coverage) | — | 4 class(es) per-PR | **covered (no issue)** |
| `S-JOBS` | `D` real machine only (environment fidelity) | — | session-gate (per-PR) | **covered (no issue)** |
| `S-PRESET` | `A` fake kinder than host (fidelity) | #22 persona-target-fields, #89 undeclared-bare-import, #143 delegation-row-window | host-declare (per-PR), host-profile-isolation (per-PR), host-materialize (per-PR), host-declare (per-PR) | **covered** |
| `S-PRESET` | `B` assertion cannot fail (kill power) | #87 persona-placeholder | tests/capabilities/preset-persona.test.mjs :: the placeholder check can fail: an injected reference is detected | **covered** |
| `S-PRESET` | `C` no apparatus on that surface (surface coverage) | — | 8 class(es) per-PR | **covered (no issue)** |
| `S-PRESET` | `D` real machine only (environment fidelity) | — | host-declare (per-PR), host-profile-isolation (per-PR), host-declare (per-PR) | **covered (no issue)** |
| `S-HOST` | `A` fake kinder than host (fidelity) | #20 presets-namespace, #35 execfile-result-shape, #105 duplicate-tool-name, #144 fail-closed-gate-detection | host-materialize (per-PR), host-declare (per-PR), host-probe (per-PR) | **covered** |
| `S-HOST` | `B` assertion cannot fail (kill power) | — | tests/capabilities/client-apply.test.mjs :: a runtime without either preset service degrades without binding; tests/route-body.test.ts :: the ceiling is bytes: a multi-byte body under 1 MiB characters but over 1 MiB bytes is refused | **covered (no issue)** |
| `S-HOST` | `C` no apparatus on that surface (surface coverage) | #54 image-row-unmounted, #78 run-code-guard-shape | 10 class(es) per-PR; consumer ledger: docs/CONSUMER-COVERAGE.md (ceiling pinned by test:node) | **covered** |
| `S-HOST` | `D` real machine only (environment fidelity) | #36 wsl-exe-path-fallback, #40 fallback-interpreter-demotes, #50 shell-seam-and-tier | host-declare (per-PR), host-probe (per-PR), compat-window (scheduled), drift-radar (weekly) | **covered** |
| `S-CLIENT` | `A` fake kinder than host (fidelity) | — | the client is a browser UI; the committed bundle is tested against a fake host and the real pass is manual (TESTING.md) | **N/A** |
| `S-CLIENT` | `B` assertion cannot fail (kill power) | — | tests/client-dom.test.mjs :: a preset failure names the variant and the host's own reason | **covered (no issue)** |
| `S-CLIENT` | `C` no apparatus on that surface (surface coverage) | #49 reference-translation, #52 roster-failure-anonymous, #99 empty-error-strip, #96 rail-letter-blank | 6 class(es) per-PR | **covered** |
| `S-CLIENT` | `D` real machine only (environment fidelity) | — | no real-machine client test; the click pass is manual | **N/A** |
| `S-WORKSPACE` | `A` fake kinder than host (fidelity) | — | workspace registration is a host-registry surface; the fixture registry is the fake | **N/A** |
| `S-WORKSPACE` | `B` assertion cannot fail (kill power) | — | tests/capabilities/workspace.test.mjs :: registration canonicalizes drive spelling and rejects foreign paths | **covered (no issue)** |
| `S-WORKSPACE` | `C` no apparatus on that surface (surface coverage) | — | 2 class(es) per-PR | **covered (no issue)** |
| `S-WORKSPACE` | `D` real machine only (environment fidelity) | — | no real-machine workspace test; the smoke pass is manual | **N/A** |
| `S-INSTALL` | `A` fake kinder than host (fidelity) | #47 js-yaml-unpinned, #95 stale-bundle-ships | host-profile-isolation (per-PR), host-profile-isolation (per-PR) | **covered** |
| `S-INSTALL` | `B` assertion cannot fail (kill power) | — | tests/install-shapes.test.mjs :: a profile-shaped tree loads the published entry; without the closure the failure names the package | **covered (no issue)** |
| `S-INSTALL` | `C` no apparatus on that surface (surface coverage) | — | 4 class(es) per-PR | **covered (no issue)** |
| `S-INSTALL` | `D` real machine only (environment fidelity) | — | compat-window (scheduled), host-profile-isolation (per-PR), host-profile-isolation (per-PR) | **covered (no issue)** |
| `S-APPARATUS` | `A` fake kinder than host (fidelity) | — | the apparatus is the object under test | **N/A** |
| `S-APPARATUS` | `B` assertion cannot fail (kill power) | — | tests/mutation-gate.test.mjs :: a timeout after an observed test failure is a catch; a silent timeout is an error | **covered (no issue)** |
| `S-APPARATUS` | `C` no apparatus on that surface (surface coverage) | — | 3 class(es) per-PR | **covered (no issue)** |
| `S-APPARATUS` | `D` real machine only (environment fidelity) | — | no product seam | **N/A** |

## Issue rows

| Issue | Id | Seam/class | Mode | Class runs | Cell evidence | Status |
| --- | --- | --- | --- | --- | --- | --- |
| #20 | `presets-namespace` | `S-HOST/service-namespace` | `A` | per-PR; per-PR (ledger) | host-materialize (per-PR), host-declare (per-PR), host-probe (per-PR) | **covered** |
| #22 | `persona-target-fields` | `S-PRESET/persona-shape` | `A` | per-PR | host-declare (per-PR), host-profile-isolation (per-PR), host-materialize (per-PR), host-declare (per-PR) | **covered** |
| #35 | `execfile-result-shape` | `S-HOST/spawn-result` | `A` | per-PR | host-materialize (per-PR), host-declare (per-PR), host-probe (per-PR) | **covered** |
| #47 | `js-yaml-unpinned` | `S-INSTALL/js-yaml` | `A` | per-PR | host-profile-isolation (per-PR), host-profile-isolation (per-PR) | **covered** |
| #56 | `jobs-pull-sources` | `S-JOBS/pull-source` | `A` | per-PR | host-materialize (per-PR), session-gate (per-PR) | **covered** |
| #89 | `undeclared-bare-import` | `S-PRESET/bare-import` | `A` | per-PR | host-declare (per-PR), host-profile-isolation (per-PR), host-materialize (per-PR), host-declare (per-PR) | **covered** |
| #5 | `jobs-producer-without-tools` | `S-JOBS/producer-roster` | `B` | per-PR | tests/capabilities/jobs.test.mjs :: overflow output preserves loss and spill metadata without duplicate replay; tests/variants.test.ts :: the producer check can fail: a producer without its job tools is detected | **covered** |
| #12 | `frontmatter-block-scalar` | `S-SKILLS/block-scalar` | `B` | per-PR | tests/capabilities/skills.test.mjs :: a block scalar ends at the first non-indented line | **covered** |
| #87 | `persona-placeholder` | `S-PRESET/persona-placeholder` | `B` | per-PR | tests/capabilities/preset-persona.test.mjs :: the placeholder check can fail: an injected reference is detected | **covered** |
| #10 | `skill-scan-root` | `S-SKILLS/scan-root` | `C` | per-PR | 13 class(es) per-PR | **covered** |
| #25 | `skill-cache-serve` | `S-SKILLS/cache-serve` | `C` | per-PR | 13 class(es) per-PR | **covered** |
| #49 | `reference-translation` | `S-CLIENT/reference-translation` | `C` | per-PR | 6 class(es) per-PR | **covered** |
| #52 | `roster-failure-anonymous` | `S-CLIENT/roster-failure` | `C` | per-PR | 6 class(es) per-PR | **covered** |
| #54 | `image-row-unmounted` | `S-HOST/image-mount` | `C` | per-PR | 10 class(es) per-PR; consumer ledger: docs/CONSUMER-COVERAGE.md (ceiling pinned by test:node) | **covered** |
| #78 | `run-code-guard-shape` | `S-HOST/run-code-guard` | `C` | per-PR; per-PR (ledger) | 10 class(es) per-PR; consumer ledger: docs/CONSUMER-COVERAGE.md (ceiling pinned by test:node) | **covered** |
| #86 | `drive-cwd-refused` | `S-SEARCH/drive-cwd` | `C` | per-PR | 5 class(es) per-PR | **covered** |
| #99 | `empty-error-strip` | `S-CLIENT/empty-error` | `C` | per-PR | 6 class(es) per-PR | **covered** |
| #36 | `wsl-exe-path-fallback` | `S-HOST/wsl-exe-path` | `D` | per-PR | host-declare (per-PR), host-probe (per-PR), compat-window (scheduled), drift-radar (weekly) | **covered** |
| #40 | `fallback-interpreter-demotes` | `S-HOST/shell-tier` | `D` | per-PR | host-declare (per-PR), host-probe (per-PR), compat-window (scheduled), drift-radar (weekly) | **covered** |
| #50 | `shell-seam-and-tier` | `S-HOST/shell-tier` | `D` | per-PR | host-declare (per-PR), host-probe (per-PR), compat-window (scheduled), drift-radar (weekly) | **covered** |
| #95 | `stale-bundle-ships` | `S-INSTALL/stale-bundle` | `A` | per-PR | host-profile-isolation (per-PR), host-profile-isolation (per-PR) | **covered** |
| #96 | `rail-letter-blank` | `S-CLIENT/rail` | `C` | per-PR | 6 class(es) per-PR | **covered** |
| #105 | `duplicate-tool-name` | `S-HOST/duplicate-tool` | `A` | per-PR | host-materialize (per-PR), host-declare (per-PR), host-probe (per-PR) | **covered** |
| FOUND | `silent-catalog-truncation` | `S-SKILLS/visited` | `C` | per-PR | 13 class(es) per-PR | **covered** |
| #143 | `delegation-row-window` | `S-PRESET/delegation-window` | `A` | per-PR | host-declare (per-PR), host-profile-isolation (per-PR), host-materialize (per-PR), host-declare (per-PR) | **covered** |
| #144 | `fail-closed-gate-detection` | `S-HOST/version-window` | `A` | per-PR; scheduled; weekly | host-materialize (per-PR), host-declare (per-PR), host-probe (per-PR) | **covered** |
| FOUND | `attachment-host-path-identity` | `S-PATH/host-path-map` | `A` | per-PR | path-real (per-PR) | **covered** |
| FOUND | `skills-linked-project-ignored` | `S-SKILLS/link-follow` | `A` | per-PR | skills-real (per-PR) | **covered** |
| FOUND | `backslash-name-readdressed` | `S-PATH/roundtrip` | `A` | per-PR | path-real (per-PR) | **covered** |

## Gaps

No gap: every issue sits in a cell with per-PR evidence (or a B control).

What a covered cell still does not claim: it is one representative of the cell, not every input in it. `not observed` means the 29-unit corpus has no unit there *and* no evidence currently covers it; it is the list to fill, not a safe blank. `N/A` is a declared non-applicability with the reason in the evidence cell.
