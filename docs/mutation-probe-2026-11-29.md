# Mutation probe — are the B cells current false greens?

Date: 2026-11-29. Purpose: pick two B cells from the 2-D matrix (`S-JOBS/producer-roster`,
`S-PRESET/persona-placeholder`), make the product defect live **in the source**, and run the existing
positive test — not the negative control added for the matrix. A false green is: source broken, old
positive test stays green.

## What was mutated

| Cell | Mutation | Test run | Result |
| --- | --- | --- | --- |
| `S-JOBS/producer-roster` | `src/host/variants.ts:304`: removed `\|\| !sawJobs` from the producer condition, so a world with `jobsPath` + persistent shell mounts `jobs-wsl` even when the source has no `tool-jobs` | `node --experimental-strip-types --test --test-name-pattern "a producer is never mounted" tests/variants.test.ts` | **RED** at `tests/variants.test.ts:168`: `so the world mounts no producer either` |
| `S-PRESET/persona-placeholder` | `src/host/variants.ts` `PERSONA_APPEND`: appended `{{cwd}}`, the exact historical defect | `node --experimental-strip-types --test --test-name-pattern "no prompt variable absent" tests/capabilities/preset-persona.test.mjs` | **RED** at `tests/capabilities/preset-persona.test.mjs:15`: `unexpected prompt variable cwd` |

Both source mutations were reverted with `git checkout -- src/host/variants.ts`; `git status` was
clean after each run.

## What this means

- **No false green in these two B cells.** The existing positive tests have kill power; they are not
  the historical "assertion that cannot fail".
- The `role=negative` controls added to the matrix are still useful: they make the assertion's
  opposite outcome explicit and keep the B row honest. They are **not** evidence that the current
  positive test is a false green — in these two cases it is not.
- The B classification of #5 and #87 is historical: at the time of the report the test could not
  fail; the regression lock now can. That is the intended outcome, not a gap.

## Where the next false green is likely

The B row is not the weak point for these classes. The named residual cells from the matrix are:

- `S-PRESET/reason-cap` — `MAX_VARIANT_REASON_CHARS = 300` slices a user-facing reason with no marker;
  no test.
- `S-HOST/request-body` — `MAX_BODY_BYTES = 1 MiB`, the route answers 400 rather than 413; no test.
- `S-CLIENT/call-timeout` — 30 s; no test.
- `S-SKILLS/ancestor` / `cache-size` / `concurrency` — silent caps; no test.

The first target is `S-PRESET/reason-cap`: a 301-character host reason is silently cut in the dialog
message. A test can build the 301-character reason and assert the message names the cut; the current
message builder (`src/index.ts`, `MAX_VARIANT_REASON_CHARS`) does not. That is a user-facing defect of
the same class as the 4096-directory find, not a regression lock.

## Follow-up

Closed by `test: finish the four residual cells (reason cap, body cap, call timeout, skills
budgets)`: the six cells named above are per-PR tests now (`S-PRESET/reason-cap`,
`S-HOST/request-body`, `S-CLIENT/call-timeout`, `S-SKILLS/ancestor`, `cache-size`, `concurrency`),
and the reason cut in `src/index.ts` now goes through `displayReason()`. The probe's verdict on the
two B cells above is unchanged.

## Control kill power, one mutation per seam (second pass, same day)

The first pass asked whether two **positive** assertions could fail. This one asks the complementary
question for every B cell that had no product mutation: can the `role=negative`/`control` check fail
when the product stops distinguishing? One smallest edit per seam, the control's own suite run
against it, then reverted (`git status` clean after every row).

| Seam | Control check | Mutation | Result |
| --- | --- | --- | --- |
| `S-PATH` | `workspace-write allows a write inside the workspace` | `checkedTarget`: the workspace-write branch forced false, so an inside write is denied | RED |
| `S-PROCESS` | `a finished job reports its exit code, and a live one is not an outcome` | `outcomeOf` drops the exit-code detail | RED |
| `S-PROTOCOL` | `a complete frame settles with the exit code and the shell state` | `readFrame`: the state-record guard inverted, so no complete frame settles | RED |
| `S-SEARCH` | `treats max-1 and max as complete and max+1 as capped…` | `renderGlobText` compares `< maxResults`, so `max` itself renders as capped | RED |
| `S-SKILLS` | `a block scalar ends at the first non-indented line` | `parseBlockScalar` keeps the first non-indented line, so the next key is swallowed | RED |
| `S-WORKSPACE` | `registration canonicalizes drive spelling and rejects foreign paths` | `getWindowsWorkspace` stops canonicalizing its lookup key | RED |
| `S-APPARATUS` | `a timeout after an observed test failure is a catch…` | `observedFailure` returns false, so a timeout after a failure stops being a catch | RED |
| `S-HOST` | `a runtime without either preset service degrades without binding` | the committed `lib/client.js` roster error loses its sentence | RED |
| `S-JOBS` | `overflow output preserves loss and spill metadata without duplicate replay` | `readStream` stops passing `lossy`/`spillPath` through; the fake registry's `poll` consumes our reader | RED |
| `S-INSTALL` | `a profile-shaped tree loads the published entry; …` | the committed `lib/index.js` gains an undeclared import (the bundle is the subject of this control) | RED |

Three findings about the apparatus itself, each from an attempt that first read the wrong way:

- **The client control reads the committed bundle.** The first `S-HOST` plant edited
  `src/client/index.ts` and the control stayed **green**: `tests/support/client-apply-fixture.mjs`
  loads `lib/client.js`. The plant had to land in the bundle to redden it — the `LIB_READING` shape
  the replay engine already names for `client`/`node`/`seams`.
- **The install control's subject is the bundle too, and a src plant is tree-shaken away.** A
  `src/index.ts` import of `js-yaml-safe` reddened the static "every specifier is declared" check
  but not the load control: the unused import never reached `lib/index.js`. The same import written
  into the committed bundle reddens the control. The half of this control that says the missing
  closure **names the package** is still **Node's** `ERR_MODULE_NOT_FOUND` sentence; the plant proves
  the load arm, not that sentence.
- **The jobs control does consume our code.** The first pass called it a fake-registry shape; the
  fake registry's `poll` calls `source.read`, which is our `readStream` closure, so dropping the
  `lossy`/`spillPath` pass-through reddens it. Measured, not assumed — the earlier note was wrong and
  is corrected here rather than left in place.

Count after both passes: **12 of 12 seams** now have a product-mutation proof for their B cell —
producer (#5), persona (#87) and empty-error (#99) from the first pass, the ten above from this one.
The one caveat is stated in place: `S-INSTALL` proves the load arm; the package-naming half is the
runtime's behaviour. No source, test, model or gate changed in either pass; the apparatus is
unchanged.