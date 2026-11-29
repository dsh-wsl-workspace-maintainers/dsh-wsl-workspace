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