# Testing

Run these commands in a repository checkout with Node.js 24 and npm. The package includes the [Web session guide](docs/driving.md) and its [Chinese version](docs/driving.zh.md). The [check catalog](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/main/docs/CHECK-CATALOG.md), source, test suites, CI configuration and acceptance drivers are repository-only.

## Start with the affected surface

```sh
npm ci
node scripts/verify-lib-sync.mjs --check-only
npm run verify
npm run test:unit
npm run test:client
```

Check the committed bundle before rebuilding. After a source change run `npm run build` and include the resulting `lib/` changes. A second build should reproduce those files.

| Change | Additional checks |
| --- | --- |
| README, guides or package contents | Run the packed-document check below. `test:unit` checks declared versions, paths and discovery of the five Web tasks. |
| Upstream tracking | `node --test tests/upstream.test.mjs` uses an in-memory issue store. `node scripts/probe-upstream.mjs` reads live npm metadata without changing the checkout. |
| Host services, presets or paths | Install the pinned tree and run the host checks below. Add real WSL checks for distribution, filesystem or terminal behavior. |
| UI | `test:client` covers rendered interactions. Verify real shell integration in a browser or Desktop as appropriate. |
| Release or build | Check the installed artifact with `npm run verify:install` and `node acceptance/run-l0.mjs` in a clean checkout. See the release checklist. |

## Packed documents

From PowerShell in the repository, inspect the exact files that would ship from the current bundle. The temporary directory holds the package and extracted files.

```powershell
$dest = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $dest | Out-Null
$packed = npm pack --ignore-scripts --json --pack-destination $dest | ConvertFrom-Json
tar -xf (Join-Path $dest $packed[0].filename) -C $dest
node scripts/check-doc-paths.mjs --pack (Join-Path $dest 'package')
```

The discovery check searches the package for instructions and compares the method table to the dispatcher. For a changed walkthrough, follow [the guide](docs/driving.md) in a scratch profile and check the installed files and the resulting session.

## Host checks

```sh
node ci/install-pinned.mjs
npm run test:readings
npm run test:node
npm run test:world
node --experimental-strip-types --test tests/consumer-coverage.test.mjs
npm run test:install
node scripts/typecheck-gate.mjs --strict
npm run test:seams
```

The installer creates a separate dependency tree and links selected modules into the checkout. Run `npm ci` first, since it removes these links. Use `npm run test:host-seams` for additional host integrations. Check platform skips in the output.

## Windows and WSL

Use a disposable distribution and test workspace. Record the plugin commit, host version, WSL generation, user, path type and loaded build. For basic coverage, run `npm run test:win32` and `npm run test:wsl` after installing pinned dependencies. Run `node acceptance/run-l2.mjs` against a provisioned distribution for process, byte, cleanup and PTY checks. For a real host or browser follow the [acceptance workflow](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/main/.github/workflows/acceptance-release.yml).

### Remote worktree selection

Run `npm run test:worktree` on Windows for isolated profile loading and restored sessions. Set `DSH_TEST_WSL_DISTRO` to exercise WSL and restricted Git. For a trusted public PR, use the GitHub CLI with `DSH_TEST_WORKTREE_PR` set to its URL, `DSH_TEST_WORKTREE_FROM` to `refs/remotes/origin/<branch>` and `DSH_TEST_WORKTREE_FILE` to a distinguishing tracked file. The fixture starts with a stale ref. Check cancellation, fetch, commit and blob identity, clean status and a second boot.

For simultaneous sessions, use two distributions and a native Windows control. Open terminals as two registered users at the same accessible directory outside both checkouts. Compare `id -un`, `pwd -P` and `$DSH_WSL_USER` in each. Close both terminals.

### Idle refresh on WSL2

Set `DSH_TEST_WSL_DISTRO` to an unused, stopped WSL2 test distribution on a machine with WSLg. Run `npm run test:wsl-idle`. It checks the directory scan limit, external edits after 61 seconds, natural shutdown, stale status and recovery. It refuses a running distribution.

For Desktop, measure two 16-minute idle windows starting at confirmed natural shutdown. Keep the preview and skill subscriptions open.

1. Open an absolute Linux file link inside the active checkout from a conversation. Confirm the body and the workspace-files subscription. Check that native skill watchers exclude WSL project roots. Make an external edit after 61 seconds of activity.
2. Verify the preview, skill tool result and slash-menu names and descriptions separately after adding, renaming, editing and removing a skill. Leave the menu open during one idle window. Query again after each foreground restart.
3. Repeat with Forge and its Session panel open on a WSL worktree. Hide the window for over 30 seconds, then restore focus. Record workspace checks, Forge follow and revisit requests, Git spawns, share access and WSLg starts. During each stopped window expect no new WSL access.
4. Interact with Desktop and verify the current branch, changes and updated file content. Check explicit refresh and a normal Windows session separately.

## Release checklist

1. Set the package version, update the lockfile and both changelogs. Build, check the committed bundle, and run `npm run test:matrix` and `npm run test:apparatus-size`.
2. On Windows with pinned dependencies, run `npm run release:readings` in a clean disposable checkout. It runs defect replay and writes the release record. Review it and verify with `npm run test:contract` and `npm run test:readings`.
3. Complete the [behavior matrix](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/main/docs/release-behaviour-matrix.zh.md) and record the results. Check `node scripts/check-desktop-trigger.mjs` for Desktop evidence requirements. Use an isolated Web profile for browser tests and a real Desktop for Desktop-specific behavior.
4. Push the final candidate to `release/v<version>` in the upstream repository. Wait for `checks` and `acceptance-release-preflight` on that exact commit. Keep the branch in place and tag that commit as `v<version>`. Nightly runs alongside them. Investigate known serious regressions before tagging, but an unrelated nightly job need not finish first.
5. Check the plan summary for the linked preflight or the full fallback. Verify the npm package and GitHub Release against the same commit.

### When a tag can reuse a preflight

The read-only plan resolves the tag and checks the package version. It accepts one completed, successful first attempt from the matching upstream branch push within two hours of creation. It checks the current branch tip, repository IDs, active workflow ID and path, SHA, all three jobs and their steps through the Actions API. L0 binds the Git tree, workflow, policy, locks, pins and package files with SHA-256. Both Windows jobs independently check that digest and include it in their job names. The tag recomputes it. Reports and caches cannot grant approval.

Missing, ambiguous, expired or inaccessible evidence runs the full blocking preflight at the resolved SHA. A manual repair always takes this path. A moved tag or a receipt that no longer verifies before publication blocks the run. Start a fresh release run after resolving the cause. Only the publish job has write and OIDC permissions. Version, push checks, reproducible build, install, host contract, readings and Desktop gates still run under their existing policies.

Offline controls run with `node --test ci/preflight.test.mjs tests/workflow-shape.test.mjs` and `pwsh -NoProfile -File ci/l4-policy.test.ps1`. For the next authorized release, compare candidate-push to publication times at the same runner and cache conditions, including queues. Record the run IDs, SHA, plan decision, Windows durations and tag-to-publish time. On a reuse, the called workflow must be skipped and confirmation must succeed. On a miss, check L0, L2–L4, isolated S1, D1–D8 and corpus results before publish. The targets are about three minutes for normal checks and 15–20 minutes end to end on a clean release. They are not timing assertions.

### What the release checks establish

- `node --test scripts/evidence.test.mjs` runs offline after installing pinned dependencies. It checks both mutation runners, the Desktop report format, replay inputs and required service names. A drill needs a clean control, a specific assertion and reading with exit 1, and successful recovery. Infrastructure errors and missed mutations both block calibration.
- `npm run test:readings` checks the archive and live host contract. A replay without a matching input fingerprint is historical only. On Windows, `node scripts/release-readings.mjs --record-replay` runs a complete replay and retains the archived drill provenance. Release preflight runs D1–D8 and the corpus probes independently. Pinned web services are checked against their shipped declarations. Optional service changes are reported as drift. Client lifecycle tests exercise the legacy connection API.
- For a triggered Desktop gate, run `pwsh -File acceptance/run-m.ps1` on a clean candidate in a real Desktop session. Commit the resulting `m-*.json` unchanged under `ci/desktop-evidence/`. The check requires the tested ancestor, package version, successful M readings and matching trigger hashes within 30 days, unless the existing version waiver applies.
- The compatibility workflow samples the rolling window plus legacy connection, remote roster and pre-gate hosts in `ci/compat-window.json`. Each job reports its version, timestamp, commit and outcome. A sample only covers that version. The tag workflow looks for successful push checks on the same SHA (main, ci/** or release/**). A manual retry skips that lookup.
