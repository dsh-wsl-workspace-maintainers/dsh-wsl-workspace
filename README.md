# dsh-wsl-workspace

[![dsh.so security](https://www.dsh.so/badge/dsh-wsl-workspace.svg)](https://www.dsh.so/artifact/dsh-wsl-workspace) [![dsh.so install](https://www.dsh.so/badge/install/dsh-wsl-workspace.svg)](https://www.dsh.so/artifact/dsh-wsl-workspace)

English · [中文](README.zh.md) · [Other languages (older, repository-only)](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/tree/main/docs/translations)

Open a WSL project in DeepSeek Harness Web or Desktop on Windows. The agent runs Bash in the selected distribution, uses Linux paths for files and can reach Windows drives through paths such as `/mnt/c`. Install the plugin on the host.

![WSL workspace entry in the sidebar](https://raw.githubusercontent.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/HEAD/image-3.png)

## Install

Run `wsl.exe -l -v` in PowerShell and check that you have a distribution with Bash. For the Web profile, choose one install command and restart `dsh web`.

```powershell
# npm
dsh plugin --profile web add dsh-wsl-workspace

# GitHub, including the prebuilt lib/
dsh plugin --profile web add https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace

# Local development directory
dsh plugin --profile web add D:\path\to\dsh-wsl-workspace
```

Enable the plugin in the profile you use. Web and Desktop load separate profiles.

## Open a project

1. Click **W** beside **Add workspace** or choose **Add WSL workspace** in its menu. In a collapsed sidebar, look beside Settings.
2. Pick a distribution and optionally enter an existing Linux username. A blank field selects the distribution default. **WSL connection** checks that this user can run a read-only command.
3. Browse to a directory or enter an absolute Linux path such as `/home/me/project`. Select **Check**, then **Create & open**.
4. Ask the agent to run `pwd -P` and `id -un` to verify the directory and user. Standard, PTC, Minimal and Creative have WSL variants.

![Choosing a distribution and Linux project directory](https://raw.githubusercontent.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/HEAD/image-2.png)

## Tools and permissions

| Task | Behavior and limits |
| --- | --- |
| Run commands | Bash has the selected Linux user's permissions, including access to mounted drives. The DSH file tool write policy does not constrain Bash. Use a trusted project and grant only the permissions you need. |
| Read and write | `read`, `write` and `edit` access files from Windows. Linux files use the WSL share. Changing the username does not change share permissions. With a file policy, `read-only` denies writes and `workspace-write` checks the resolved symlink target against writable roots, including the distribution's `/tmp` for WSL share workspaces. This check needs the policy service. |
| Search | `grep` and `glob` use GNU grep and find in the distribution. They skip repository metadata, ignore `.gitignore` and avoid following symlinks during recursion. Use Bash to search in Minimal mode. |
| Run PTC code | On a WSL share in `workspace-write` mode, `run_code` stops before execution because the Windows file sandbox needs a security descriptor the share lacks. Use file tools for file operations within policy. `DSH_WSL_SUBPROCESS=1` supplies a subprocess service only to components that use it. |

### Commands, interaction and background work

- Each agent's persistent Bash keeps its working directory, exports and virtual environment. Older hosts without terminal inspection use one-shot calls. Supply up to 32 KiB via `stdin`.
- **Automatic terminal detection can run a command twice.** When a command waits for keyboard input, Bash may stop it and retry on a pseudo-terminal. Use `tty: false` to prevent retries for writes or commits. Use `tty: true` to start on a terminal with merged output streams.
- Use `wsl_terminal` for interactive programs. It supports `open`, `send`, `read`, `signal`, `close` and `list`. `send` adds Enter unless you set `submit: false`. Input appears in the conversation, so enter passwords in a terminal you control.
- In modes with jobs, start a separate process with `bash_background` or `bash` with `run_in_background: true`. Use `job_list`, `job_output` (incremental, optional `wait: true`) and `job_kill`. A trailing `&` gives you no job ID.

### Previews and skills

File previews check for changes every five seconds by default. Directory previews compare immediate child names. Set `watchPollMs: 0` in the WSL filesystem preset for manual refresh. The Desktop sidebar has its own watcher.

Skill discovery starts at the nearest Git root or the session directory if no root exists. Put `SKILL.md` in `.dsh/skills/<name>/` or `.agents/skills/<name>/`. Checks run every three seconds for known skills and about every 30 seconds for new directories. On clients with the native skill menu, reopen `/` or change the query to refresh it.

WSL2 background observation queries running instances only. It needs a supported WSL version, the Windows .NET Framework 4 compiler, Bash and GNU coreutils. If automatic refresh is unavailable, reopen the preview or request the skill list. Direct reads, queries and connection checks can start WSL.

### Git worktrees in Forge

Enable the host worktree and Forge components and restart. Opening a PR attaches review information. To check out the PR, select its remote-tracking branch. The default source is local `HEAD`. Verify the commit with `git rev-parse HEAD`.

- Worktrees use the workspace's registered account. Resolve conflicting registrations for the same path first. Entering or leaving a worktree starts a fresh shell on the next Bash call. Reactivate your environment. Existing jobs and terminals keep their original directories.
- When Desktop regains focus, supported panels keep their previous values until the next interaction. Manual refresh can start WSL.
- The distribution needs `/usr/bin/git`, a POSIX shell and GNU coreutils. Other host directory allocation scripts may need `/usr/bin/node` or an absolute Linux path in `DSH_WSL_WORKTREE_NODE`.
- Restricted Git requires full Landlock enforcement. The package includes x64 and arm64 launchers. A custom `DSH_WSL_LANDLOCK` must point to a trusted executable outside writable roots. Workspace writes cover the workspace and explicitly granted physical directories in the same distribution under the same account. If routing or permission checks fail, stop and check custom services and directory settings.

## Compatibility

The `dsh.compatibility.dshReleases` field in `package.json` and the dialog's **?** panel list the declared DSH releases for this build. CI also tests candidates separately.

`0.1.0-rc.7` · `0.1.0-rc.8` · `0.1.1-rc.1` · `0.1.1-rc.2` · `0.1.2-rc.1` · `0.1.3-alpha.2` · `0.1.5-rc.1` · `0.1.5-rc.2` · `0.1.7-rc.1` · `0.1.7-rc.2` · `0.2.0-rc.2` · `0.2.1-rc.2`

## Documentation

[Automation and troubleshooting](docs/driving.md) · [Changelog](CHANGELOG.md) · [Testing](TESTING.md) · [Repository-only maintenance guides](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/main/docs/README.md)

## License & attribution

MIT — see [LICENSE](LICENSE) and [NOTICE](NOTICE). The NOTICE precisely lists:

- **Adapted/inherited source code**: DeepSeek Harness (MIT) — `dsh-bash-local` (executor mechanics), `dsh-fs-local` (`WslFileSystem` subclasses it), and the shipped agent presets (read and transformed by the variant generator);
- **Design references (no source copied)**: [dsh-bash-terminal](https://github.com/MAXeaglet/dsh-bash-terminal) (MIT, wsl argv / WSLENV approach), [dsh-side-panel](https://github.com/ccq1/dsh-side-panel) (BSD-3-Clause, host-route pattern), [vpshub](https://github.com/Sdongmaker/vpshub) (MIT, roadmap reference).

Keep `LICENSE` and `NOTICE` when redistributing.

## Acknowledgments

Special thanks to [dsh-deep-whale](https://github.com/Small-tailqwq/dsh-deep-whale) (DSH Web 鲸鱼娘 skin series · 深海女仆工坊 maid-atelier, CC BY-NC-SA 4.0): the whale girl skin plugin brings a full set of adorable skins to the DeepSeek Harness Web UI and makes daily use of DSH a warmer experience.
