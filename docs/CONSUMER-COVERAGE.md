# 宿主服务消费方清单

每行是一对“服务与使用它的宿主包”。[提取脚本](../tests/support/consumer-ledger.mjs)从预设隔离的服务和固定宿主包中查找调用。安装宿主依赖后，单独运行 `node --experimental-strip-types --test tests/consumer-coverage.test.mjs`。

| 状态 | 依据 |
| --- | --- |
| 已调用 | 指定 `文件 :: 锚点`，检查该用例是否实际调用服务。使用记录调用的替身时，结论只到服务接口。 |
| 挂载未调用 | 测试引用了该包，尚缺调用凭据。 |
| 未挂载 | 测试未引用该包，需先搭建对应的调用环境。 |

`since` 包含起始版，`until` 不含结束版。升级宿主时先核对新增、消失的真实调用与文本误匹配，再更新版本范围和凭据。未覆盖上限以[测试定义](../tests/consumer-coverage.test.mjs)为准。平台跳过项需在对应系统另测。历史变化见[时间线](history.zh.md)。

| 服务 | 宿主包 | 状态 | 凭据与下一步 |
| --- | --- | --- | --- |
| `fs` | `dsh-acp` | `未挂载` | since 0.2.3-alpha.2 — `-`；ACP profile 根层消费 `fs`（`dsh-acp-app/cordis.patch.yml:15-20`），调用期在 `session/new` 走 `fs.processPath(await fs.resolve(options.cwd…))`（`dsh-acp/lib/index.js:649-655`）。本仓只起 web/profile，没有 ACP automation profile＋duplex ACP stream；出口：ACP-profile 探针发 `session/new`。 |
| `fs` | `dsh-agent-instructions` | `挂载未调用` | `-`；与 #54 同一条 realm 题，探针覆盖 `fs` 时一并判 |
| `fs` | `dsh-api-session-controller` | `未挂载` | `-`；Desktop 侧才装配，待 #78 的装配类探针 |
| `fs` | `dsh-api-workspace-files` | `未挂载` | `-`；它同时是 `sandbox.confine` 的调用方，属 #78 一族 |
| `fs` | `dsh-client-ui-deliverables` | `未挂载` | `-`；UI 面，本仓无对应表面 |
| `fs` | `dsh-client-ui-office-frame-forwarding` | `已调用` | since 0.3.0-rc.3 — `tests/support/consumer-calls.mjs :: Office preview checks`；Office 预览调用 availability()，确认用工作区根检查本地路径映射。 |
| `fs` | `dsh-experimental-client-ui-forge` | `已调用` | `tests/support/optional-bundle-consumers.mjs :: forge-panel-branches`。在 0.3.0-rc.5 上通过 `runProfile` 加载原版 Forge bundle，`forgePanel.diffBases` 找到临时分支，面板使用根层 `LocalFileSystem`。另见 `tests/support/worktree-session.mjs` 对可选适配配置的验证。 |
| `fs` | `dsh-experimental-liveshare` | `挂载未调用` | `-`；0.2.2-rc.1 新入表，opt-in（`OPTIONAL_BUNDLES`，无 shipped template 选它）。liveshare patch 把 share-host 挂 profile 级，realm 读数 `Symbol(fs)` / `LocalFileSystem`（root）。fs 消费点 `applySourceAccess`（lib/index.js:4096 `get("fs")`、:4110 `fs.resolve`）只在 share 发布到活 Relay 后（:1195）或已发布 share 改 mode（:1306/:1344）时跑；无 Relay 不可达。`liveshareShares.list()` 真调回 `{shares:[]}`（探针 arm liveshare），但那不是 fs 消费。出口：真调需 LiveShare Relay＋已发布 share。只在维护者机器上真测，探针按 `SKIP:` 收口于 posix。 |
| `fs` | `dsh-experimental-worktree` | `已调用` | `tests/support/rc2-consumers.mjs :: worktree-call`；0.2.1-rc.2 新入表（0.2.0-rc.2 的闭包里没有这枚包）。形状：`static inject` 含 `"fs"`（`lib/index.js:186-192`）＋属性形 `ctx.fs.resolve / processPath / lstat`（`:270`、`:274`、`:297`），全在工具调用里懒取。2026-10-19 按**产品挂载的那一层**（profile 级、世界之外）真调了一次 `worktrees.create()`：对一枚临时 git 仓库返回了 `{path, branch, baseCommit, repositoryRoot}`，目录在盘上；它拿到的 `fs` 打出来是 `Symbol(fs)` / `LocalFileSystem`——即这一对在产品形状下取的是宿主 Windows 侧的文件系统，不经过我们的 provider。同一枚包挂进 `wsl-world` 之内是另一种读法，见下面 `sandbox` 那一行的两条读数。只在维护者机器上真测——`dsh-wsl-workspace` 生成的世界按 `\\wsl.localhost\…` 拼路径，posix 上这一族没有可答的问题，探针按 `SKIP:` 收口；跳过不等于通过。 |
| `fs` | `dsh-fs` | `挂载未调用` | `-`；`fs` 服务接口包本身 |
| `fs` | `dsh-headless` | `未挂载` | `-`；headless 装配，非 Desktop 路径 |
| `fs` | `dsh-llm` | `挂载未调用` | `-`；模型侧读文件（附件/图片）——#54 的邻居，值得单独判 |
| `fs` | `dsh-llm-pi-ai` | `挂载未调用` | `-`；同上 |
| `fs` | `dsh-office-kit` | `已调用` | `tests/support/optional-bundle-consumers.mjs :: office-kit-render-fs`；0.2.2-rc.5 新入表。Web/SDK profile 根层挂载（`dsh-web-app/cordis.patch.yml:310-313`），预览调用期经 `workspaceFiles` 授权后，在延迟 `source.read` 里走 `fs.resolve/stat/readBytes`（`dsh-office-kit/lib/index.js:981-1033`）。2026-11-28 在临时对齐 cordis/schemastery 的 alpha.2 闭包上真调 `renderFile`：消费 25 字节；converter 与 workspaceFiles 授权边界使用替身，`fs.resolve/stat/readBytes` 是真包代码；root `LocalFileSystem`，不是我们的 provider。 |
| `fs` | `dsh-ptc-runtime-node` | `挂载未调用` | `-`；**#78**，见下面 `sandbox` 那行 |
| `fs` | `dsh-repeat-tool-reminder` | `未挂载` | `-`；装配期插件，#60 同族 |
| `fs` | `dsh-sandbox-policy-git` | `已调用` | since 0.3.0-rc.3 — `tests/support/consumer-calls.mjs :: Git policy reads`；非 Windows 平台在 agent/created 中解析工作目录。宿主在 Windows 不注册该策略。 |
| `fs` | `dsh-sdk-jsonrpc-server` | `未挂载` | since 0.2.3-alpha.2 — `-`；SDK / sdk-minimal profile 根层（`dsh-sdk-app/cordis.patch.yml:17-21`、`dsh-sdk-minimal/cordis.patch.yml:11-15`），调用期建会话时 `fs.resolve(this.cwd)` 后 `agents.create/resume`（`dsh-sdk-jsonrpc-server/lib/index.js:942-959`）。出口：SDK-profile 探针用假 transport 实例化，注册测试 LLM route 后依次 `initialize({cwd})`、`getOrCreateSession(id)`；无需启动宿主进程。 |
| `fs` | `dsh-skill-filesystem` | `挂载未调用` | `-`；skill 提供方。我们的 skill 面另有 `scripts/compatibility/skills-real.mjs`，但它不调这个包 |
| `fs` | `dsh-spill-policy` | `未挂载` | `-`；宿主的溢写策略与我们那两套，B1 相关，值得单独判 |
| `fs` | `dsh-timeline` | `未挂载` | since 0.2.3-alpha.2 — `-`；opt-in bundle，profile 根层（`dsh-timeline/cordis.patch.yml:1-4`）；仅 `/timeline @checkpoint` 命令调用期从 `agent.ctx` 取 `fs` 并 `resolve/readBytes`（`dsh-timeline/lib/index.js:3551-3564`）。出口：optional-bundle 臂挂 Timeline＋commands 支持行，调用已注册命令并断言 fs 被触达。 |
| `fs` | `dsh-tmux-context` | `未挂载` | `-`；UI 上下文 |
| `fs` | `dsh-tool-document` | `已调用` | since 0.3.0-rc.3 — `tests/support/consumer-calls.mjs :: document_convert resolves`；standard 和 PTC 预设的 document_convert 按 Agent 工作目录解析输入，缺失文件时拒绝转换。 |
| `fs` | `dsh-tool-executor-ptc` | `未挂载` | since 0.2.3-alpha.2 until 0.3.0-rc.3 — `-`；base 默认 disabled，PTC preset 启用（`dsh-base/cordis.patch.yml:530-535`、`dsh-web-app/presets/ptc.patch.yml:130-135`），根层；仅图片结果路径经 `fs.processPathFromHostPath` 映射（`dsh-tool-executor-ptc/lib/_chunks/ptc-calls-B2yhcs6M.js:275-283,579-584`）。出口：先补缺失 peer `@deepseek-ai/dsh-ptc-runtime`，再跑产生图片的嵌套 `read_image`。 |
| `fs` | `dsh-tool-fs` | `已调用` | `tests/support/realm-probe.mjs :: get('read_image')`——两臂都在：root-realm 世界 60 ms 回 `image/png`，isolate 世界 1 ms 回 `cannot get property "fs" without inject`，且抽掉 `fs: true` 一个 token 后那句话消失（#54 定案）。**这一行在 10-19 升树后曾一度是空话**：宿主 `dsh-tool-fs` 的 `inject` 多了 `workingDirectory`，探针没挂它 ⇒ `read_image` 压根没注册，八格里六格红、整枚套件以 `harness-exit` 死掉；把服务挂到 `fs` 解析得到的那一层、夹具换成真 `Session.create`、shadow 每次重建并验版本之后，八格在 `0.2.1-rc.2` 上重新全绿（root 臂 73 ms 回 `image/png`、isolate 臂 1 ms 回那句 realm 错，本机 2026-10-19） |
| `fs` | `dsh-tool-office` | `已调用` | until 0.3.0-rc.3 — `tests/support/optional-bundle-consumers.mjs :: office-tool-convert-fs`；0.2.2-rc.5 新入表。standard/PTC preset 根层（`dsh-web-app/presets/standard.patch.yml:132-133`），生成变体保留该兄弟行，不进入 `wsl-world` isolate。2026-11-28 真调 `office_convert`：经 `fs.resolve/stat/readByteRange/readBytes` 消费 25 字节；`kit.convertTo` 边界使用替身，文件授权与读取是真包代码；root `LocalFileSystem`。 |
| `fs` | `dsh-tool-present` | `未挂载` | `-`；展示类工具 |
| `fs` | `dsh-tool-registry-ptc` | `未挂载` | since 0.3.0-rc.3 — `-`；PTC 的 readableImage 用 ctx.get("fs") 映射附件路径。当前安装方式缺少 dsh-ptc-runtime 对等依赖，待在完整 PTC 宿主上用图片附件验证。 |
| `fs` | `dsh-tool-str-replace-editor` | `挂载未调用` | `-`；文件编辑面，`workspace-write` 下会撞策略 |
| `fs` | `dsh-working-directory` | `已调用` | `tests/support/rc2-consumers.mjs :: wd-root`；0.2.1-rc.2 新入表，宿主"每会话工作目录"服务：`static inject` 含 `"fs"`（`lib/index.js:13-17`），`ctx.fs.resolve / stat` 在 `ensure()`、`directory()` 里懒取（`:90-91`、`:125-132`）。2026-10-19 挂了**真包**调了一次 `ensure(agent, signal)`（agent 用宿主的 `Session.create`，不是手搓的 `{header}` 字面量——手搓那版死在 `session.snapshotEvents is not a function`，差点把装置缺陷读成产品缺陷）：对 `\\wsl.localhost\Ubuntu\home\ruler` 的会话原样回同一个 UNC，`Linux path = false`。这就是宿主前台 bash 新加的那格 `cwd` 的供给方（见 docs/bash-parity.md 的 `field-cwd`）；我们的世界不挂它，靠会话 cwd＋重启重放维持目录，`scripts/compatibility/host-services.mjs` 那枚替身只供 `ensure`。只在维护者机器上真测——`dsh-wsl-workspace` 生成的世界按 `\\wsl.localhost\…` 拼路径，posix 上这一族没有可答的问题，探针按 `SKIP:` 收口；跳过不等于通过。 |
| `fs` | `dsh-workspace-changes` | `已调用` | `tests/support/rc2-consumers.mjs :: changes-intent`；包不新，**pair 新**：0.2.0-rc.2 的 `inject` 只有 `["subprocess"]`，0.2.1-rc.2 扩成 `["subprocess","fs"]`（`lib/index.js:949`，`ctx.fs.processPath` 在写意图事件里懒取，`:1073`）。2026-10-19 三格连读：①`fs/write-intent` 确实从 `wsl-world` 里越到 root realm，载荷是 `{targetKey, displayPath}`，`targetKey = \\wsl.localhost\Ubuntu\tmp\w92-changes-probe.txt`（我们 provider 交出去的就是 UNC，`changes-resolve` 那格拿它调宿主的 `processPath` 原样回，`existsSync = true`，同一发 `bash` 也证了文件真在发行版里）；②`workspaceChanges.summary(session, 0)` 被真调一次，回 `undefined`——这不是产品结论：recorder 要先有 `session/event turn/start` 再经 `tools/pre-execute` 填 `mutations`（`:1069-1090`），本臂直调 `write.execute` 两者都没有。面板在真会话里的表现仍要在真机上判，见 `docs/release-behaviour-matrix.zh.md`。**为什么它一度只能量到一半**：三条链路要靠 `dsh-tool-fs` 去发 `fs/write-intent`，而它的 peer `@deepseek-ai/dsh-attachment` 默认不在闭包里（npm 在 `legacy-peer-deps` 下不装 peer），所以那一臂在没有它的树上只打一行有名字的 `SKIP:`。把它钉进来会顺带揭开 `src/host/wsl-image-tool.ts` 的 render 与宿主 `ContentBlock` 的类型不匹配（闭包不缺时类型才真正解析，闸 209→210）；那条在 2026-10-20 修掉（`value.image` 按宿主契约可省、attachment 的 brand 只在交界处桥一次），于是这一格在出厂闭包里也能被真调用。只在维护者机器上真测——`dsh-wsl-workspace` 生成的世界按 `\\wsl.localhost\…` 拼路径，posix 上这一族没有可答的问题，探针按 `SKIP:` 收口；跳过不等于通过。 |
| `sandbox` | `dsh-api-terminal-controller` | `挂载未调用` | `-`；web-app profile 根层（`dsh-web-app/cordis.patch.yml:132-133`），不在 wsl-world；`agentLaunch()` 调 `confine()`，provider 从 **Agent 的执行上下文** 取（`dsh-api-terminal-controller/lib/index.js:1453,1522-1529`），因此 WSL Agent 可命中 `WslSandboxProvider`。出口：Windows/ConPTY 探针挂 controller＋typert，把 fixture `agent.ctx` 绑到 wsl-world entry context，插桩 `sandbox-wsl.confine` 后调 `openForAgent({policy:{mode:"workspace-write",workspaceRoot:…}})`。 |
| `sandbox` | `dsh-bash-sandbox` | `挂载未调用` | `-`；宿主 bash 的沙箱封装（root shell 执行器 SandboxBashExecutor）；`tests/support/optional-bundle-consumers.mjs` 挂它供 forge-session 的 shell 消费，本身未被真调 |
| `sandbox` | `dsh-experimental-client-ui-forge` | `已调用` | `tests/support/optional-bundle-consumers.mjs :: forge-panel-branches`。0.3.0-rc.5 原版面板在 `read-only` 下通过根层 `LocalSandboxProvider.confine` 调用 Git 并列出临时分支。Windows 实测 9 次，探针要求至少 1 次。 |
| `sandbox` | `dsh-experimental-worktree` | `已调用` | `tests/support/rc2-consumers.mjs :: worktree-confine`；同一枚包的另一只手：`await ctx.sandbox.confine(command, {`（`lib/index.js:131`），与 #78 的 `dsh-ptc-runtime-node` 同族。两层挂载各读一次，答案不同层：挂在世界**之外**（产品形状）它拿到 `Symbol(sandbox)` / `LocalSandboxProvider`——碰不到我们的 provider；把行**插进 `wsl-world` 的 `config:` 里**（这是变体形状，出厂 preset 不这么挂）它拿到 `Symbol(sandbox#wsl-world)` / `WslSandboxProvider`，`create()` 走到启动时报 `spawn …git.EXE ENOENT`，而 `worktree-path-shape` 那格说清了死在哪：我们的 `fs` 对仓库目录回 `/mnt/d/TEMP/…`，同一条 `git --version` 用 Windows 写法 `rc=0`、用这个写法 `ENOENT`。所以"拒还是放行"的答案是**放行**（`src/host/wsl-sandbox.ts:37` 原样返回 argv），命令死在下一步的路径拼法上，不是死在 confinement；也正因如此，这一族真正的修法不在"再提供一个 no-op"上，而在挂载层次上（同 #78 的结论）。只在维护者机器上真测——`dsh-wsl-workspace` 生成的世界按 `\\wsl.localhost\…` 拼路径，posix 上这一族没有可答的问题，探针按 `SKIP:` 收口；跳过不等于通过。 |
| `sandbox` | `dsh-otel` | `已调用` | since 0.3.0-rc.3 — `tests/support/consumer-calls.mjs :: OTel reads`；受限策略下读取 sandbox.describe() 返回的执行器信息。 |
| `sandbox` | `dsh-ptc-runtime-node` | `挂载未调用` | `-`；**#78**。出口：`tests/support/confine-probe.mjs`（判 run_code 拿到的是谁的 provider，并真调一次 `confine`） |
| `sandbox` | `dsh-pwsh-sandbox` | `未挂载` | `-`；pwsh 侧同类 |
| `sandbox` | `dsh-sandbox` | `挂载未调用` | `-`；`SandboxProvider` 接口包本体 |
| `sandbox` | `dsh-terminal-bash` | `挂载未调用` | `-`；PTY 后端在 spawn 前调 `confine`，与我们世界的 `sandbox: true` 直接相关 |
| `shell` | `dsh-experimental-forge-session` | `已调用` | `tests/support/optional-bundle-consumers.mjs :: forge-session-lookup`。0.3.0-rc.5 原版 Forge 监听器接收合成的 `tools/result`，将仓库相对的 PR 引用交给根层 `SandboxBashExecutor` 执行 `gh pr view`。临时仓库没有远程，测试验证解析、命令和工作目录，不验证外部查询成功。 |
| `shell` | `dsh-otel` | `已调用` | since 0.3.0-rc.3 — `tests/support/consumer-calls.mjs :: OTel reads`；执行环境快照读取 shell.sandboxMode 后查询策略。 |
| `shell` | `dsh-permission-presets` | `未挂载` | `-`；权限预设——**#70 的宿主侧就在这一族**，已判：拒绝来自 `dsh-terminal-bash` 的 `ensureSandboxModeFence`，判据是 `ctx.terminals.hasOwnerActivity(owner)`（只认终端注册表里的活 PTY 终端），与本插件的管道 bash 无关；#70 的插件侧触发是 `wsl_terminal` 开出的 `type: 'wsl'` 终端 |
| `shell` | `dsh-shell` | `挂载未调用` | `-`；`shell` 服务接口包 |
| `shell` | `dsh-tmux-context` | `未挂载` | `-`；UI 上下文 |
| `shell` | `dsh-tool-bash` | `已调用` | `scripts/compatibility/bash-parity-real.mjs :: tools.get('bash')`——一次性世界里执行宿主 bash 工具、由我们的 executor 承接（#51 的 gate）。这是两处真调用之一（另一处 `fs`×`dsh-tool-fs`） |
| `shell` | `dsh-tool-pwsh` | `挂载未调用` | `-`；pwsh 工具面，我们不生成它 |
| `terminals` | `dsh-terminal-panel` | `已调用` | `tests/support/optional-bundle-consumers.mjs :: terminal-panel-backend`；0.2.2-rc.5 新入表。opt-in `dsh-experimental-terminal-bundle` 在 profile 的 `optional-persistent-terminals` 组内自行 `isolate: { terminals: true }`（bundle `cordis.patch.yml:2-15`），不是 wsl-world 的 terminal-door realm。2026-11-28 在临时对齐 cordis/schemastery 的 alpha.2 闭包上挂真 bundle：panel 启动即 `registerBackend`（`dsh-terminal-panel/lib/index.js:675-701`），`listBackends()` 回 `["shell"]`。 |
| `terminals` | `dsh-terminal` | `挂载未调用` | `-`；终端注册表。`wsl_terminal` 是我们的工具，不是它 |
| `terminals` | `dsh-terminal-bash` | `挂载未调用` | `-`；见上面 `sandbox` 那行 |
| `terminals` | `dsh-tool-bash-persistent` | `挂载未调用` | `-`；宿主持久 shell——**#51 的 303.8 s 那一族**，我们只对照过它的声明 |
| `terminals` | `dsh-tool-pwsh-persistent` | `未挂载` | `-`；pwsh 持久面 |
| `terminals` | `dsh-tool-terminal` | `已调用` | `tests/support/rc2-consumers.mjs :: terminal-list`；0.2.1-rc.2 新入表，`terminal_*` 那组模型工具：`inject` 含 `"terminals"`（`lib/index.js:150-155`），`ctx.terminals.spawn / startSend / read / signal / kill / list` 全在每次 execute 里懒取（`:304`、`:414`、`:518`、`:619`）。2026-10-19 把 `dsh-terminal`＋`dsh-tool-terminal` 两行按路径挂上，按 #60 那条规矩真调了它注册的 `terminal_list`：服务应答、回 `[]`（本次 boot 没开终端，所以是空表而不是失败）。真开一发 PTY 的读数在 `scripts/compatibility/bash-session-real.mjs`（81/81，PTY 对照 519-570 ms 应答）与 `lib/wsl-terminal-tool.js` 那组臂里，本行只证这枚工具的挂载与调用形状。只在维护者机器上真测——`dsh-wsl-workspace` 生成的世界按 `\\wsl.localhost\…` 拼路径，posix 上这一族没有可答的问题，探针按 `SKIP:` 收口；跳过不等于通过。 |
