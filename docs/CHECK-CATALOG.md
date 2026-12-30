# Check catalog

Start with [Testing](../TESTING.md) for setup. This catalog groups commands by prerequisite and points to their CI jobs. The [manifest](../package.json) lists the test files in each command.

## A. Checkout and npm dependencies

| Check | What to inspect | Where it runs |
| --- | --- | --- |
| `node scripts/verify-lib-sync.mjs --check-only`, `npm run verify` | Committed files versus HEAD, bundle entries and exports. Run before any build. | [checks](../.github/workflows/ci.yml) · lint-build |
| `npm run test:unit` | Node tests, README compatibility, [upstream polling](../tests/upstream.test.mjs), workflow shape, documentation paths and package discovery | lint-build |
| `node scripts/check-doc-paths.mjs --pack <directory>` | Actual extracted package directory, including the README index and history banners | Local package check |
| `npm run test:client` | React interactions in jsdom, including selection and cleanup | lint-build |
| `npm run build` | Rebuild and verify `lib/`. Compare with the committed tree. | lint-build, release |
| `npm run test:apparatus-size`, `npm run test:matrix`, `node scripts/check-release-matrix.mjs --self-test`, `node scripts/check-corpus-growth.mjs` | Test size, release matrix and defect assignments | lint-build |
| `npm run lint:portability:strict`, `npm run test:docs-claims` | Process launch portability and panel text claims | Local diagnosis |

## B. Pinned host dependencies

Run `node ci/install-pinned.mjs` after `npm ci`. The [runtime-tests job](../.github/workflows/ci.yml) installs the same tree. `--verify-only` checks an existing tree without installing it.

| Command | Scope |
| --- | --- |
| `npm run test:readings`, `npm run test:contract` | Recorded release data and current host interface. Inspect the reported host version. |
| `npm run test:node` | Host services, session state, rank and prompt parity, materialization, declaration and fallback. A failed command stops the chain. |
| `npm run test:world` | Service and tool composition across generated worlds |
| `node --experimental-strip-types --test tests/consumer-coverage.test.mjs` | [Consumer rows](CONSUMER-COVERAGE.md), evidence and uncovered limits. Run separately even if the Node bucket fails. |
| `npm run test:install`, `npm run verify:install` | Manifest and profile shapes, then a clean install of the packed artifact |
| `node scripts/typecheck-gate.mjs --strict`, `npm run typecheck` | Enforced typecheck and raw TypeScript diagnostics |
| `npm run test:seams` | Integration suites and harness failures. Read the individual suite logs. |
| `npm run test:host-seams` | Realm, confinement, consumers, materialization and profile isolation. Full Windows path in [nightly](../.github/workflows/acceptance-nightly.yml). Check for platform skips on Linux. |

To isolate a host failure, use `test:realm-probe`, `test:confine-probe`, `test:rc2-consumers`, `test:profile` or `test:rank` with `npm run`. `npm run test:node:fresh` rebuilds first.

## C. Artifact and release

| Command | Scope |
| --- | --- |
| `node acceptance/run-l0.mjs` | Isolated package identity and clean install in checks and [release preflight](../.github/workflows/acceptance-release.yml) |
| `npm run verify:artifact` | Local artifact comparison. Use a clean checkout. |
| `npm run test:replay -- --strict --json` | Windows defect replay. Use a disposable checkout because replay modifies the working tree. |
| `npm run release:readings` | Record release data on Windows. Review the diff before committing. |
| `node scripts/check-desktop-trigger.mjs` | Desktop evidence required by [release](../.github/workflows/release.yml) |

## D. Windows and real distributions

| Command | Prerequisite and purpose |
| --- | --- |
| `npm run test:win32` | Windows path and process semantics. Part of the nightly matrix. |
| `npm run test:worktree` | Windows host, optional WSL and remote source controls. See [setup](../TESTING.md#remote-worktree-selection). |
| `npm run test:wsl-idle` | A stopped WSL2 test distribution and WSLg. See [idle checks](../TESTING.md#idle-refresh-on-wsl2). |
| `npm run test:wsl` | Smoke, execution, files, search, skills and relay. Nightly runs individual drivers for source and shipped code. |
| `npm run test:session`, `npm run test:host-probe`, `npm run test:command-census` | Host session, registry and command behavior. Check the session result as well as process status. |
| `npm run test:shapes` | Workspace and path variants. Inspect the cases selected by [the driver](../scripts/smoke-shapes.mjs). |
| `node acceptance/run-l2.mjs`, `./acceptance/run-l3.ps1`, `./acceptance/run-l4.ps1` | WSL boundary, installed host, then browser. Follow the [layer setup](cross-system-test-architecture.zh.md). |
| `./acceptance/run-drills.ps1`, `node acceptance/corpus-drills.mjs` | Fault detection in isolated copies. Use the preflight environment. |

Check `src` and `lib` evidence with `node scripts/verify-plane-log.mjs <log> <plane> <entry>`. For interactive calls see [TTY triage](tty-triage.md) and [Bash parity](bash-parity.md).

## E. Compatibility

- [Upstream drift](../.github/workflows/drift.yml) compares consecutive public releases. `node scripts/probe-upstream.mjs` previews the versions and missing packages. See [polling and triage](runbook.zh.md).
- [Compatibility window](../.github/workflows/compat.yml) exercises a selected set on Windows with WSL1, Git Bash and pnpm. `npm run test:compat -- <version>` invokes [the driver](../scripts/verify-dsh-compat.sh). Verify install, boot, API, uninstall and second boot results.

## F. Manual checks

Use [the release matrix](release-behaviour-matrix.zh.md) for native behavior comparisons. Check real Desktop subscriptions, focus changes, terminal users and restored worktrees using [the Windows steps](../TESTING.md#windows-and-wsl). Save sanitized readings with the plugin commit and installed host version.
