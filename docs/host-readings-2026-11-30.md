# Real-host readings — 2026-11-30

Two D-class probes re-taken on this machine (Windows 10 19045, WSL2 Ubuntu, user `ruler`, pinned
closure `0.2.2-rc.5`, `lib/` built from the branch). They are the per-PR apparatus behind the D
column of the seam × A/B/C/D matrix; this file records the reading, not a new gate.

## `npm run test:session` — one real host, one Ubuntu session, six tool cells

```
G5-SESSION PASSED (7 rows — one real host, one Ubuntu session, six tool cells)
```

| Cell | Reading |
| --- | --- |
| world | every loader entry in the generated world reached state 2 · distro `Ubuntu` · cwd `\\wsl.localhost\Ubuntu\home\ruler` |
| `bash` | 485 ms (ceiling 25 000 ms) · `G5_BASH_OK` + `/home/ruler`, exit 0 |
| `read` | 331 ms (ceiling 15 000 ms) · two lines of `/tmp/g5probe/g5-probe.txt` |
| `grep` | 275 ms · both lines matched with their numbers |
| `glob` | 298 ms · `/tmp/g5probe/g5-probe.txt` |
| `read_image` | 441 ms · `image/png` 1×1, attachment `sha256:c414cd0e204de974…`, body absent from the reply |
| `job_output` | **NOT MEASURED (declared)**: the ownership gate needs a live agent; the probe session cannot pass it (`session "agent-g5" has no live agent`) |

What it does not claim: five of the six cells are real-machine readings; `job_output` stays declared
unmeasured and is listed as such in the verdict, not silently green.

## `npm run test:host-probe` — issue #51's four incompatibilities on a real 0.2.x host

All five rows passed: `subprocess` ran `wsl.exe` and returned the marker; the host's own
`execute → result` call shape returned `W51PROBE…`; the UNC workdir resolves to `C:\WINDOWS` as the
process cwd while `--cd` carries the Linux side; the argv still names `-d Ubuntu --cd /home -e bash
-lc …`; a `tty: true` start settled as `completed`.

## What this is for

The D column of the matrix cites `bash-session-real`, `host-probe`, `compat-window` and
`drift-radar`; two of those are scheduled or weekly and cannot answer a per-commit question. These
two runs are what a per-PR/`H` reading looks like when taken on the real machine: the probe is the
gate, and this page is its dated output. It is not input-complete coverage — one scenario per cell,
the same granularity the matrix states for every covered cell.
## `npm run test:wsl` — the real-WSL plane bucket (all ten steps)

GREEN after two fixture fixes: smoke / exec-shape / shell-extra / make-smoke-built / smoke-built /
fs-real / skills-real / search-real / relay-real / relay-profile-real.

The first run of this bucket on this machine found three fixture-premise defects and one product
defect:

- **product**: `skills-real` expected a linked-in project and its nested project to join the
  catalog, and they did not. Measured on the share: `readdir` reports the symlink, `stat` returns
  `isDirectory() === false` WITHOUT throwing, `lstat` throws `EISDIR`, and traversal through the
  link answers `ENOENT`. The walk treated the non-directory answer as "not a directory" and never
  handed the link to the distribution resolver, so every linked-in project vanished in production.
  Fixed in `src/host/wsl-skills.ts` + unit test + `S-SKILLS/link-follow` + replay unit
  `skills-linked-project-ignored`.
- **fixture**: `search-real` defaulted its drive path to another machine's `D:\ProgramData\…`; it
  now derives the checkout's own `tests/`.
- **fixture**: `relay-real` defaulted its user to `mille` and its workspace to `/home/mille/…`; it
  now asks the distribution for its own default user.
- **fixture**: `smoke` compared the caller's `/mnt` spelling to the canonical one; a real drive
  canonicalizes case (`TMP=D:\Temp` on a machine whose directory is stored as `D:\TEMP`), and the
  fixture now asks the product for the canonical form first.

This is what the A column means in practice: each of those four was a place where the in-memory
fake was kinder than the real share, and only the real-plane bucket could see it.
