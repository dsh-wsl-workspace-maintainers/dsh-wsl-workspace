# Bash and terminal troubleshooting

First identify the tool and the session. Test with a harmless command in the same directory as the same Linux user. Check the transcript for a retry before repeating any operation with side effects.

| Symptom | What to check | Next action |
| --- | --- | --- |
| `not a tty` or `stty` fails | The default Bash path uses pipes. | Use `tty: true` for a command that needs terminal output. Check that the distribution has `script`. |
| A note says the first attempt stopped and the command ran again | A keyboard wait triggered an automatic pseudo-terminal retry. Earlier writes may already have happened. | Inspect the resulting files. Use `tty: false` to prevent a repeat or start on a terminal. |
| No separate stderr, screen controls or overstrikes | A pseudo-terminal merges both streams and renders terminal control sequences. | Compare with `tty: false`. Check raw output and [Bash differences](bash-parity.md). |
| Waiting for interactive input | A one-shot pseudo-terminal cannot provide a conversation with a running program. | Supply non-sensitive `stdin` for batch input or use `wsl_terminal` for interactive programs. Handle password prompts personally in a private terminal. |
| A quiet terminal returns before the next prompt | Silence alone does not establish completion. | Use `read` to inspect the screen before sending further input. Close the terminal when done. |
| Wait detection unavailable or the whole deadline expires | Check the diagnostic for missing process information, an unreadable wait channel or a busy process. | Compare an idle wait and a CPU-bound command. Record the distribution, WSL generation and timeout. |
| Shell restarted or state was only partly restored | Timeouts and worktree changes affect shell lifetime. | Verify `pwd -P`, user and required environment before continuing. |
| Output truncated | Look for the full-output path for each stream. | Compare the complete file with the native result after the process exits. |
| Repeated failure note | The command ran again. | Read the original exit status and error before another attempt. |
| A host timeout or protocol marker appears | Check the selected preset, installed bundle and `DSH_WSL_PTY_SHELL`. | Compare the default session with the host PTY setting in separate scratch profiles. Record which tool was mounted. |

For an environment error, run the same command directly in the distribution with the same user and cwd. Check the command path, installed utilities and service availability. For a session-only difference, compare [session probes](../scripts/compatibility/bash-session-real.mjs) with [native parity probes](../scripts/compatibility/bash-parity-real.mjs).
