# 维护时间线

按版本查用户可见变更见[中文更新记录](../CHANGELOG.zh.md)和[英文更新记录](../CHANGELOG.md)。按宿主版本查测试环境、读数和限制见[兼容性证据](compatibility-evidence.md)。以下链接保留当时的设计、实验和结论。

| 时期 | 发生的变化 | 记录 |
| --- | --- | --- |
| M1 至第五轮 | 从 UNC 工作区与单预设发展到按模式生成 WSL 变体。早期搜索与模式选择方案有过调整 | [原始设计与轮次记录](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/docs/design.zh.md) |
| 0.4.1 至 0.6 | 早期兼容性验证和安装、发布步骤 | [兼容性摘要](archive/compatibility-summary-0.4.1.zh.md) · [旧发布清单](archive/publish-checklist.zh.md) |
| 0.7.5 至 0.7.7 | 分离源码、发布产物与真实宿主验证，测量测试成本与重复覆盖 | [工程审查](engineering-review-0.7.5.md) · [精简分析](slimming-analysis-0.7.7.md) · [CI 耗时](ci-speed-0.7.7.md) |
| 2026 年 9 至 11 月 | 对照两种 WSL、命令输出和终端行为，定位旧宿主提示词变量变化，调整发布检查 | [当时的检查目录与实测日志](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/docs/CHECK-CATALOG.md) · [人工验收记录](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/TESTING.md) · [提示词修复记录](issue-87-zh.md) |
| 0.7.15 | 清空并退役已知失败清单，保留可执行的消费方和 Bash 差异表。分层验证跨系统行为 | [旧机制](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/docs/patterns.zh.md) · [原始验收设计与实验](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/docs/cross-system-test-architecture.zh.md) · [旧门禁测量](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/docs/GATE-MAP.md) |
| 2026 年 12 月 | 旧版上游探测以 `0.2.2-rc.5` 为基线。12 月 9、16、23 日均在消费方清单检查失败。后续修正提取规则和覆盖记录 | [12 月 9 日](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/actions/runs/48359379191) · [16 日](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/actions/runs/49823849420) · [23 日](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/actions/runs/51312706587) · [清单变迁](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/docs/CONSUMER-COVERAGE.md) |
| 2026 年 12 月 30 日 | 工作树和 Forge 的服务路由、受限 Git、WSL 观察与窗口恢复进入主线 | [#172](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/pull/172) · [#173](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/pull/173) · [#174](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/pull/174) |

原有维护经验与取舍见[经验记录](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/docs/lessons.zh.md)、[旧维护手册](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/docs/runbook.zh.md)和[旧提交规则](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/docs/standards.zh.md)。当前操作从[文档目录](README.md)进入。

## 2026 年 12 月 30 日的相邻版本对照

在同一份插件源码（主线 `f0f2efd`）上，使用各版本发布的依赖在 Windows 隔离副本运行。两边 `test:world` 均为 9/9，`test:contract` 都检测到 27 项服务、0 冲突。以下为本地结果，未运行远端工作流和 WSL2 行为检查。

| DSH 版本 | 消费方清单缺少的 fs 组合 | 类型检查 |
| --- | --- | --- |
| `0.4.0-rc.2` | `dsh-exec-host-policy`、`dsh-session-environment` | 通过 |
| `0.4.1-alpha.1` | 前两项及 `dsh-experimental-auto-review` | 6 处错误，包括 `WslFileSystem.writeText` 的参数与 `FsWriteOptions` 不匹配 |

两边的消费方检查都失败，但新增的失败有两类。除清单多缺一项外，[Office 预览用例](../tests/support/consumer-calls.mjs)在新版报 `this.ctx.get is not a function`。为模拟上下文补上返回空值的 `get` 后，新版查询了 `officeKit`，没有调用旧用例预期的工作区路径转换。需要复核用例与真实宿主的行为，单凭这条失败无法判定预览不可用。

对照两版 `@deepseek-ai/dsh-fs-local` 的声明，`writeText` 第三个参数从可选的 `expected?: FsWriteIntent` 改为必填的 `options: FsWriteOptions`。新类型要求 `createMode`，原来的 `expected` 是其中的可选字段。在对应版本的隔离副本运行 `npm run typecheck`，从 [WslFileSystem.writeText](../src/fs.ts#L430) 及其转发调用开始复核。
