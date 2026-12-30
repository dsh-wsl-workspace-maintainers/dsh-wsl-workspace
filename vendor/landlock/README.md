# Landlock launcher

The two unmodified `bin/landlock-run` executables come from the BSD-3-Clause
packages `@deepseek-ai/node-addon-system-linux-x64` and
`@deepseek-ai/node-addon-system-linux-arm64` at 0.1.2. The adjacent LICENSE
covers both. Windows package managers skip these Linux-only optional
dependencies, so the plugin ships the launchers for use in WSL.

To update them, download each tarball pinned in `ci/deps/package-lock.json`
with `npm pack --ignore-scripts`, verify its SHA-512 integrity against the
lockfile, extract only the executable and license, and compare both licenses.
Update the SHA-256 values in `src/host/wsl-worktree-context.ts` and run
the restricted worktree integration tests on Windows and WSL.
