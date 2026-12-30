# 维护手册

## 接手问题

按[排查步骤](lessons.zh.md)固定复现条件。先找到实际调用者，再选[回归检查](GATE-MAP.md)。提交前核对[产物和差异](standards.zh.md)。

## 上游有新版本时

[upstream-drift](../.github/workflows/drift.yml) 在默认分支每小时第 13、43 分钟查询 npm。排队会延迟执行。它跟踪 `@deepseek-ai/dsh` 的发布时间，正式版、alpha、beta 和 RC 合并排序，跳过 stage、内部构建及未知渠道。最新发布的版本与紧邻的前一版组成一对。标签变化和项目固定版本不参与排序。

1. 首次只处理最新一对。后续按时间补齐两次轮询之间的发布。机器人先为每个新版本开一张 Issue。标题可改，请保留正文中的自动记录区。已关闭的单仍用于去重。
2. 两侧同步发布的包都齐全后，用同一插件提交分别安装和测试。缺包时原单列出待发布项，下次轮询重查。没有新版本或待处理任务时跳过安装。中断且未回填的测试会重试。
3. Ubuntu 检查装配、契约、Node、消费方、宿主服务和类型。Windows 对两版运行真实 WSL2 的 L2 检查。结果回填原单，点平台结果打开作业。两边都失败时先查共同前提，只有新版本失败时用同一输入复现。跳过项需检查上一步。
4. 本地只读预览用 `node scripts/probe-upstream.mjs`，指定某一版用 `--version <版本>`。手动运行工作流也可填 `version`，留空取最新。手动运行不写 Issue。`--prepare` 会改写清单，仅供一次性测试副本使用。

Issue 展示每个步骤的结论和作业链接。定位具体变化要对照两边的日志。先看安装和环境准备，再查 `Typecheck` 的文件与行号、`Consumers` 缺少的服务与包、`Contract` 相对仓库记录的名称差异。即使同一步骤两边都失败，新版也可能多出一条错误。契约检查通过也不能证明方法签名和运行行为未变。见[一次实际对照](history.zh.md)。

[compat-window](../.github/workflows/compat.yml) 检查[已选窗口](../ci/compat-window.json)内各版的安装、启动、插件 API 和卸载。每周一 03:17 UTC、手动触发，或推送到 `main`、`ci/**` 且改动窗口文件、[验证脚本](../scripts/verify-dsh-compat.sh)或该工作流时运行。

## 升级固定宿主

- 对照两版差异和 [npm 依赖清单](../ci/pinned-deps.json)，核对同步包及独立版本的 Cordis 等依赖。更新固定版本、根项目的搜索依赖和窗口首项，移除窗口末项。
- 重新安装并核对锁文件。按[消费方清单](CONSUMER-COVERAGE.md)检查新增服务调用。确认变更合理后用 `node scripts/check-host-contract.mjs --update` 记录契约，再跑 `npm run test:contract`。
- 核对发布读数，按 [Testing](../TESTING.md) 跑对应检查。要扩展兼容性声明，另存实测证据并同步 `package.json` 和两份 README。跟踪工作流不改仓库文件。

## 合并与发布

[checks](../.github/workflows/ci.yml) 在 PR、手动触发和推送到 `main`、`ci/**`、`release/**` 时运行。普通文档分支单独推送不会触发。失败时先核对提交和作业，再查[命令目录](CHECK-CATALOG.md)。

按[发布清单](../TESTING.md#release-checklist)先准备证据，再打标签。`release/**` 分支推送还会触发[夜间检查](../.github/workflows/acceptance-nightly.yml)和[发布预检](../.github/workflows/acceptance-release.yml)。发布结果与用户可见变更记入双语更新记录。
