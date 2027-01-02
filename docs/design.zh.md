# WSL 工作区的执行路径

从文档目录查 M1 至第五轮的设计决策，请读[原始设计记录](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/docs/design.zh.md)。其中移除 `grep`、`glob` 的方案后来由发行版内搜索替代。持久 Shell、后台任务和技能目录刷新也在后续版本加入。

一个 WSL 项目同时有宿主保存的工作区地址和发行版内的工作目录。排查问题时，先确定谁发起了这次操作，再看它拿到的路径、用户和服务。

## 工作区身份

1. [客户端](../src/client/AddWslWorkspace.tsx) 通过[宿主入口](../src/index.ts)检查发行版、目录和用户。WSL 共享路径带发行版名，`/mnt/<盘符>` 映射到 Windows 盘符，后者要靠登记记录还原发行版。
2. [路径转换](../src/shared/paths.ts)区分 UNC、盘符和 Linux 路径。[会话目录](../src/shared/session-directory.ts)参与工作树切换。发行版名称忽略大小写，Linux 路径区分大小写。自定义工作树目录仍需追溯所属工作区的用户。
3. [客户端入口](../src/client/index.ts)随工作区选择模式，保留用户手动选择。[变体生成](../src/host/variants.ts)按源预设装配 `wsl-*`，隔离不同会话的服务。用 `describe` 核对加载的插件，再用 `variantStatus` 查预设生成结果。

## 按实际调用者找入口

| 调用者 | 插件接入点 | 验证重点 |
| --- | --- | --- |
| Agent 的文件工具 | [WslFileSystem](../src/fs.ts) 在 Windows 侧访问共享，解析 Linux 链接后由 `checkedTarget` 检查写目标 | 操作前后用发行版读回真实文件，分别测只读、工作区内外与链接 |
| Agent 的命令与搜索 | [常驻 Bash](../src/host/wsl-bash-tool.ts)、[任务](../src/host/wsl-jobs.ts)、[终端](../src/host/wsl-terminal-service.ts)、[搜索](../src/host/wsl-search.ts) | 区分会话状态、独立任务和已打开的终端。分别核对 cwd、用户、输出流和副作用次数 |
| 原生工作树与 Forge | [路由器](../src/host/wsl-worktree-router.ts)把两个调用方的 `fs`、`sandbox`、`subprocess` 接到[私有上下文](../src/host/wsl-worktree-context.ts) | 保留宿主的工作树服务与记录。WSL Git 使用 Linux 路径，受限执行分档验收 Landlock：完整生效，或经两个授权可写目录间的跨目录硬链接探针证明管辖 REFER（ABI 2 及以上）的部分强制；其余情况拒绝。Windows 继续走原服务 |
| 侧栏预览 | [引用转换](../src/client/references.ts)处理文件地址，[previewFiles](../src/host/wsl-preview.ts)仅替换宿主工作区文件服务对 WSL 目标的监听 | 文件内容、前台读取、订阅刷新分开验证。标签标题不能证明内容已加载 |
| 技能列表与菜单 | [目录发现](../src/host/wsl-skills.ts)、[原生监听过滤](../src/host/wsl-skill-watches.ts)、[菜单查询](../src/client/skill-menu.ts) | 检查标准预设切换前留下的监听、后台重新发现和用户重新搜索三条路径 |
| Desktop 显示或聚焦 | [panelWake](../src/client/panel-wake.ts)延后 WSL 的自动检查和 Forge 重连，交互后恢复 | 同时观察发行版状态、共享访问、Git 进程和面板值。手动刷新与 Windows 对照要单测 |

## 生命周期和权限

- [安装补丁](../cordis.patch.yml)注册主入口和工作树路由器。路由器先检查现有条目，再处理 `loader/patch-context`。它保留共享隔离表和用户自定义提供者，卸载时撤销自己的映射。测试两种加载顺序和重新加载。
- [后台观察](../src/shared/wsl-observe.ts)用 `supportsObserver` 核对版本，经[本机助手](../native/wsl-observe.cs)只读已运行实例的元数据。版本不支持或扫描中断时保留上次完整结果，避免定时器通过共享唤醒 WSL。
- [PTC 保护](../src/host/wsl-run-code-guard.ts)处理 `run_code` 在 WSL 共享根和 `workspace-write` 组合下的拒绝。新方案需要分别验证工作进程通信、权限执行和清理。工作树的受限 Git 验证范围仅覆盖那条路径。

遇到宿主缺陷，按[排查步骤](lessons.zh.md)验证插件能接入的层次。历史设计与改动背景见[时间线](history.zh.md)。
