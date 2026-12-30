# dsh-wsl-workspace

[![dsh.so security](https://www.dsh.so/badge/dsh-wsl-workspace.svg)](https://www.dsh.so/artifact/dsh-wsl-workspace) [![dsh.so install](https://www.dsh.so/badge/install/dsh-wsl-workspace.svg)](https://www.dsh.so/artifact/dsh-wsl-workspace)

[English](README.md) · 中文 · [其他语言（仓库内旧版）](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/tree/main/docs/translations)

在 Windows 上的 DeepSeek Harness Web 或 Desktop 打开 WSL 项目。Agent 在所选发行版里运行 Bash，用 Linux 路径读写文件，也能通过 `/mnt/c` 访问 Windows。只需在宿主安装插件。

![添加 WSL 工作区的入口](https://raw.githubusercontent.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/HEAD/image-3.png)

## 安装

先在 PowerShell 运行 `wsl.exe -l -v`，确认有可用的发行版和 Bash。使用 Web 配置时，任选一种方式安装，然后重启 `dsh web`。

```powershell
# npm
dsh plugin --profile web add dsh-wsl-workspace

# GitHub 仓库，包含预构建的 lib/
dsh plugin --profile web add https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace

# 本地开发目录
dsh plugin --profile web add D:\path\to\dsh-wsl-workspace
```

请在实际使用的配置中启用插件。Web 和 Desktop 各自加载自己的配置。

## 打开项目

1. 点「添加工作区」旁的 **W**，或在菜单里选择「添加 WSL 工作区」。侧栏折叠时，W 在底部设置旁。
2. 选择发行版，可选填已有的 Linux 用户名。留空使用发行版默认用户。「WSL 连接」检查该用户能否执行只读命令。
3. 浏览或填写 Linux 绝对路径，如 `/home/me/project`。点「检查」确认目录存在，再点「创建并打开」。
4. 在新会话中让 Agent 运行 `pwd -P` 和 `id -un`，核对目录和用户。标准、PTC、极简和创造模式都有对应的 WSL 变体。

![选择发行版和 Linux 项目目录](https://raw.githubusercontent.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/HEAD/image-2.png)

## 工具与权限

| 任务 | 行为与限制 |
| --- | --- |
| 运行命令 | Bash 按所选 Linux 用户的权限执行，可访问该用户可用的挂载盘。DSH 文件工具的写入限制不约束 Bash。只在可信项目中授予所需权限。 |
| 读写文件 | `read`、`write`、`edit` 经 Windows 侧访问文件。Linux 文件走 WSL 共享，改用户名不会改变共享权限。启用文件策略时，`read-only` 禁写，`workspace-write` 按解析符号链接后的目标检查可写根，WSL 共享工作区还包含发行版的 `/tmp`。缺少策略服务时没有这层检查。 |
| 搜索 | `grep`、`glob` 在发行版里使用 GNU grep 和 find，跳过版本库目录，递归时不跟随符号链接，不读取 `.gitignore`。极简模式可直接用 Bash 搜索。 |
| 运行 PTC 代码 | WSL 共享根在 `workspace-write` 下无法提供 Windows 文件沙箱需要的安全描述符，`run_code` 会在执行前拒绝。请按任务所需权限使用文件工具。`DSH_WSL_SUBPROCESS=1` 只为使用该服务的组件提供子进程支持。 |

### 命令、交互与后台任务

- 同一 Agent 的常驻 Bash 会保留 `cd`、导出的变量和虚拟环境。缺少终端检查能力的旧宿主使用单次调用。可用 `stdin` 传入最多 32 KiB 的输入。
- **自动切换终端可能让命令执行两次。** 发现等待键盘输入时，默认 Bash 可能停止命令并用伪终端重跑。涉及写入或提交时用 `tty: false` 禁止重试。已知需要终端时用 `tty: true`，此时两路输出合并。
- 需要多轮交互时用 `wsl_terminal` 的 `open`、`send`、`read`、`signal`、`close`、`list`。`send` 默认回车，`submit: false` 只输入。对话会保留输入，密码请在自己控制的终端中输入。
- 支持任务的模式可用 `bash_background` 或 `bash` 的 `run_in_background: true` 在独立进程中运行。用 `job_list`、`job_output`（增量读取，可传 `wait: true`）、`job_kill` 管理。直接写 `&` 不会返回任务编号。

### 文件预览和技能

文件预览默认每 5 秒检查变化，目录预览检查直接子项名称。WSL 文件系统预设可用 `watchPollMs: 0` 改为手动刷新。Desktop 侧栏单独监听。

技能从最近的 Git 根目录开始发现，找不到时从会话目录开始。把 `SKILL.md` 放在 `.dsh/skills/<名称>/` 或 `.agents/skills/<名称>/`。已发现的技能每 3 秒检查一次，新目录约每 30 秒重新扫描。在支持原生技能菜单的客户端，重新打开 `/` 或重新输入查询即可更新。

WSL2 后台观察只查询已运行的实例。它需要受支持的 WSL 版本、Windows .NET Framework 4 编译器、发行版内的 Bash 和 GNU coreutils。自动刷新不可用时，重新打开预览或请求技能列表。主动读取、查询和连接检查可能启动 WSL。

### 在 Forge 使用 Git 工作树

启用宿主的工作树和 Forge 组件后重启。打开 PR 会关联评审信息。要检出 PR，请选对应的远程跟踪分支，未选来源时从本地 `HEAD` 开始。用 `git rev-parse HEAD` 核对提交。

- 工作树沿用工作区登记的账号。请先清理同一路径的冲突登记。切入或退出工作树后，下一次 Bash 调用会启动新 shell，需重新激活环境。已启动的任务和终端留在原目录。
- Desktop 恢复焦点时，支持延迟刷新的面板会保留原值，等下一次操作再检查 WSL。手动刷新可能启动发行版。
- 发行版需要 `/usr/bin/git`、POSIX shell 和 GNU coreutils。宿主使用其他目录分配脚本时可能还需要 `/usr/bin/node`，可用 `DSH_WSL_WORKTREE_NODE` 指定绝对路径。
- 受限 Git 要求 Landlock 完整生效，包内含 x64 和 arm64 启动器。自定义 `DSH_WSL_LANDLOCK` 必须指向可写根之外的可信程序。工作区写入只允许工作区和明确授权的同发行版、同账号物理目录。路由或权限校验失败时停止操作，先检查自定义服务和目录设置。

## 兼容性

`package.json` 的 `dsh.compatibility.dshReleases` 和对话框的「?」列出本构建声明的 DSH 版本。CI 另行测试的候选版本需要单独确认。

`0.1.0-rc.7` · `0.1.0-rc.8` · `0.1.1-rc.1` · `0.1.1-rc.2` · `0.1.2-rc.1` · `0.1.3-alpha.2` · `0.1.5-rc.1` · `0.1.5-rc.2` · `0.1.7-rc.1` · `0.1.7-rc.2` · `0.2.0-rc.2` · `0.2.1-rc.2`

## 文档

[自动化与排障](docs/driving.zh.md) · [更新记录](CHANGELOG.zh.md) · [测试](TESTING.md) · [仓库内维护文档](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/main/docs/README.md)

## 许可与出处

MIT，详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)，NOTICE 精确列明：

- **改编/继承源码**：DeepSeek Harness（MIT）的 `dsh-bash-local`（执行器机制）、`dsh-fs-local`（`WslFileSystem` 子类化）、shipped agent presets（变体生成读取/变换）；
- **设计参考（未复制源码）**：[dsh-bash-terminal](https://github.com/MAXeaglet/dsh-bash-terminal)（MIT，wsl argv/WSLENV 思路）、[dsh-side-panel](https://github.com/ccq1/dsh-side-panel)（BSD-3-Clause，Host 路由模式）、[vpshub](https://github.com/Sdongmaker/vpshub)（MIT，路线图参考）。

发布/再分发时请保留 LICENSE 与 NOTICE。

## 致谢

特别感谢 [dsh-deep-whale](https://github.com/Small-tailqwq/dsh-deep-whale)（DSH Web 鲸鱼娘皮肤系列 · 深海女仆工坊 maid-atelier，CC BY-NC-SA 4.0）：鲸鱼娘皮肤插件为 DeepSeek Harness Web 界面带来了一整套可爱的皮肤，让 DSH 的日常使用更有温度。
