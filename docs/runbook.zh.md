# 维护手册

## 接手问题

按[排查步骤](lessons.zh.md)固定复现条件。先找到实际调用者，再选[回归检查](GATE-MAP.md)。提交前核对[产物和差异](standards.zh.md)。

## 上游有新版本时

[upstream-drift](../.github/workflows/drift.yml) 在默认分支每小时第 13、43 分钟查询 npm。排队会延迟执行。它跟踪 `@deepseek-ai/dsh` 的发布时间，正式版、alpha、beta 和 RC 合并排序，跳过 stage、内部构建及未知渠道。最新发布的版本与紧邻的前一版组成一对。标签变化和项目固定版本不参与排序。

1. 首次只处理最新一对。后续按时间补齐两次轮询之间的发布。机器人先为每个新版本开一张 Issue。标题可改，请保留正文中的自动记录区。已关闭的单仍用于去重。
2. 两侧同步发布的包都齐全后，用同一插件提交分别安装和测试。缺包或依赖范围无法解析时，原单列出受影响的版本和原因，下次轮询重查。只有用到该版本的对照会等待，其他版本照常比较。没有待测版本时跳过安装。
3. Ubuntu 检查装配、契约、Node、消费方、宿主服务和类型。Windows 对两版运行真实 WSL2 的 L2 检查。结果回填原单，点平台结果打开作业。两边都失败时先查共同前提，只有新版本失败时用同一输入复现。跳过项需检查上一步。
4. 本地只读预览用 `node scripts/probe-upstream.mjs`，指定某一版用 `--version <版本>`。手动运行工作流也可填 `version`，留空取最新。手动运行不写 Issue。`--prepare` 会改写清单，仅供一次性测试副本使用。

Issue 展示每个步骤的结论和作业链接。定位具体变化要对照两边的日志。先看安装和环境准备，再查 `Typecheck` 的文件与行号、`Consumers` 缺少的服务与包、`Contract` 相对仓库记录的名称差异。即使同一步骤两边都失败，新版也可能多出一条错误。契约检查通过也不能证明方法签名和运行行为未变。见[一次实际对照](history.zh.md)。

[compat-window](../.github/workflows/compat.yml) 检查[已选窗口](../ci/compat-window.json)内各版的安装、启动、插件 API 和卸载。每周一 03:17 UTC、手动触发，或推送到 `main`、`ci/**` 且改动窗口文件、[验证脚本](../scripts/verify-dsh-compat.sh)或该工作流时运行。

### 轮询没有给出结论时

- **超时或缺少有效结果**。每对版本最多自动派发 3 次，含首次。缺包等待不计次数。任一侧超时、没有有效检查结果，或上次运行已结束但未回填完整报告，都会在后续轮询中补跑整对版本。安装、环境准备或测试步骤明确失败时，表格保留失败结论。次数用尽后原单标为 `exhausted`，查看运行日志，再用目标版本手动对照。
- **历史记录损坏**。先按扫描日志中的单号检查机器人记录区。能识别的版本仍用于去重，损坏的记录不会被自动覆盖。核对原始版本和运行后再修复记录。
- **旧运行查不到**。查询返回 404 时，扫描日志会列出单号和运行编号。该单保留原运行，不会重复派发。确认原运行已结束后可手动比较。权限、限流或服务错误仍会使扫描失败，需要先恢复访问。

## 升级固定宿主

- 对照两版差异和 [npm 依赖清单](../ci/pinned-deps.json)，核对同步包及独立版本的 Cordis 等依赖。更新固定版本、根项目的搜索依赖和窗口首项，移除窗口末项。
- 重新安装并核对锁文件。按[消费方清单](CONSUMER-COVERAGE.md)检查新增服务调用。确认变更合理后用 `node scripts/check-host-contract.mjs --update` 记录契约，再跑 `npm run test:contract`。
- 核对发布读数，按 [Testing](../TESTING.md) 跑对应检查。要扩展兼容性声明，另存实测证据并同步 `package.json` 和两份 README。跟踪工作流不改仓库文件。

## 合并与发布

[checks](../.github/workflows/ci.yml) 在 PR、手动触发和推送到 `main`、`ci/**`、`release/**` 时运行。普通文档分支单独推送不会触发。失败时先核对提交和作业，再查[命令目录](CHECK-CATALOG.md)。

按[发布清单](../TESTING.md#release-checklist)准备证据和双语更新记录。把最终候选推到本仓库的 `release/v<版本>`。等待同一提交的 `checks` 和[发布预检](../.github/workflows/acceptance-release.yml)通过，再给该提交打 `v<版本>` 标签，直至发布结束保持分支指向不变。[夜间检查](../.github/workflows/acceptance-nightly.yml)并行运行，无需单独等待无关作业。已知严重回归仍须在打标签前处理。

- [发布工作流](../.github/workflows/release.yml)的计划摘要会链接被复用的预检。仅接受两小时内创建、来源为对应发布分支推送、首次执行且全部成功的唯一记录。核对仓库和工作流编号、路径、分支头、提交、作业与步骤。Linux 和四个 Windows 作业分别计算输入指纹，标签再次核对。缓存和附件不作为放行凭据。
- 缺失、过期、重跑、取消、跳过、指纹不符或接口不可用时，在同一提交完整重跑预检。手动修复也走完整预检。识别到 v0.7.15 原版预检时，只从发起修复的工作流提交补齐 Windows 准备和浏览器分组文件，产品、依赖和探针仍取自标签。标签移动或发布前复核失败会阻止发布，查清原因后重新开始。版本、构建、安装、宿主契约和 Desktop 证据检查仍保留。
- 浏览器主场景和隔离子进程场景各用独立临时目录、配置、端口和前台保活进程。S1 无法证实工作区时保留失败读数并清理，剩余场景不计通过。浏览器分为 S1/S2/S3/S7 和 S1/S4/S5/S6 两组并行，组内按顺序执行。跨系统验收与故障注入继续在独立 Windows 作业并行，常规检查只新增离线测试。
- 复用时确认预检调用跳过且发布前复核成功。完整路径应看到 L0、L2–L4、隔离 S1、D1–D8 和语料故障注入全部通过。

### 云端测量与候选推送

在干净、依赖齐全的完整仓库中，先写好双语更新记录，用 `node ci/prepare-release.mjs --version <版本>` 同步版本和重建，核对并提交。有推送授权时，首次推送用 `node ci/release-guard.mjs measure --push`。先运行真实宿主请求转换与 S7 检查、版本及验包，成功后仅推被检查的提交到 origin 的 `measure/v<版本>`。省略 `--push` 只检查。

核验本次成功工作流的提交、附件来源和摘要后，在同一检出运行 `node ci/measure-release.mjs import <measurement.json>`，只提交 `ci/release-readings.json`。候选及修订推送用 `node ci/release-guard.mjs candidate <measurement.json> --push`。仅允许原样导入或另含指定的 S7 验收修复，保留原始附件和本地导入凭据。其余输入变化需重新测量。每个新提交仍需常规检查及完整预检，首个阻断先定位再修订。

### 发布计时

收到发版指令时，先在仓库根目录运行 `node ci/release-clock.mjs 20270101-1 start live`。每次换一个“日期-序号”。演练用 `drill`。起点不明时用 `estimate` 代替 `start`，给出最早可核实的北京时间，例如 `2027-01-01T09:00:00+08:00`。事件默认取当前时间，可以在末尾传入带日期的北京时间补录。记录按时间顺序追加到本地 Git 目录，保留原失败和重试。只记固定分类、提交和公开运行编号。

后续使用同一个前缀 `node ci/release-clock.mjs 20270101-1`，依次追加适用的事件。表中的尖括号为参数占位符。

|追加的事件|记录时机|
|---|---|
|`pause`、`resume`|仅记录明确的人工暂停和恢复。无云端作业的时段不能自动扣除。|
|`measured <运行号>`、`fix <完整SHA>`、`candidate <完整SHA>`|有效测量完成、修订推送和每次候选推送。修订同时是新候选时两项都记。|
|`blocked <运行号> <阶段>`、`diagnose <运行号>`|每次运行首次阻断和实际开始排查。阶段选 `measure/checks/preflight/S1/S7/D8/pack/publish/other` 之一。重跑用 `运行号.尝试号` 区分。|
|`ready`、`phase reuse` 或 `phase fallback` 或 `phase manual`|同一候选的常规检查和完整预检都通过后记 ready。按实际决策记第二阶段开始时间。|
|`published` 或 `preview`、`finish`|正式公告首次公开或演练包及公告首次一起通过。夜间、对照及后续核验完成另记 finish。|
|`run <运行号> <类别> <结论> <起点> <终点>`|可在收尾后补录真实工作流区间。类别选 `measure/checks/preflight/second/nightly/control`，结论选 `success/failure/cancelled/timed_out`。跳过的作业没有实测时长。|
|`report`|读取事件和秒数。总时长截至首次成功。`recordedCloud` 仅为已录入区间截到成功时刻的并集。空值表示对应事件不足。|

对外先报从指令到首次成功的总耗时，再列首次候选前、候选间重试、最后候选到检查完成、阶段间等待、第二阶段和收尾。另报首个失败到开始诊断的间隔。仅在暂停成对时另列扣除暂停的时长。计时记录不提供发布授权。

### 先在本地发现可重复的问题

1. 核实基线、版本、目标提交和发布分支差异。用带历史标签的隔离检出，准备 Node 24、tar、锁定依赖及两棵宿主依赖树。同步双语面板、更新记录、清单和锁文件，重建并提交 `lib`。
2. 首次测量前运行 `node ci/prepare-release.mjs --prepare`。它批量检查版本和依赖，执行离线预打包，比对重建前后的产物、实际压缩包中每个文件和原生文件，并返回双语公告摘要。演练复用同一命令的 JSON，先核对退出码再比较 `pack.integrity` 和 `notes`。禁止直接把 npm 构建输出交给 JSON 解析器。
3. `replay` 为 `missing` 或 `historical` 时安排真实 Windows 测量。`desktop` 为 `unverified` 时用 `node scripts/check-desktop-trigger.mjs` 复核历史标签和证据。按[发布清单](../TESTING.md#release-checklist)完成测量、手工验收及记录。旧读数不得手改。推最终候选前运行 `node ci/prepare-release.mjs --candidate`，失败时按 `failures` 一次修完再检查。演练不写标签、npm 或 GitHub Release。
4. 首个阻断步骤失败即记录时间、运行编号和阶段，立即定位。保留并行作业的独立证据。每次修正后重新核对候选及全部门槛。取消、跳过和重跑不能抵消原失败。正式发布后核对实际包和公告。

### 按阶段定位失败

- S1 查看 `stage`、`nonceLanded`、`distroMatches`、`uidMatches`、`cwdMatches`、`directoryMatches`、`uiSignal`、`launchMatches` 和 `cleanup`。命令已执行仍可能进入了错误目录。另查 L4 顶层 `cleaned`。主组和隔离子进程必须分别通过。
- D8 查看基线、注入、恢复三次的返回码和断言。`MISSED` 表示注入后仍正常，`HARNESS_ERROR` 表示装置、超时、无关断言或恢复出了问题。只有注入命中 `healthy-strip` 且前后对照和副本清理均通过才算捕获。
- S7 的 `elapsedMs` 从准备提交终端提示开始。`open` 是脚本发出打开请求，`readable` 是模型首次收到打开成功回执，`send` 是发出命令，`marker` 是独立读到预期标记，`ui` 是界面完成。回执与发送可以同时发生。它们是观察时刻，不能反推出内核首次输出的精确时间。未观察到的项目留空，超时也要保留原记录和动作分类。后续跑绿不足以确认根因。
