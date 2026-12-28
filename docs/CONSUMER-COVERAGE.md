# 消费方台账：谁在我们切断的 realm 上要服务

**这张表是什么**：由代码派生的一份覆盖清单——**宿主自己的包**在我们生成的 `wsl-*` 世界里，向我们切断过 realm 的服务（现量 `fs`／`sandbox`／`shell`／`terminals`）伸手要东西的每一对 `(服务, 包)`。它由 `tests/consumer-coverage.test.mjs` 逐行核对：少一行、多一行、状态与实际凭据不符，**都变红**。派生规则在 `tests/support/consumer-ledger.mjs`，跑一次约 2.9 秒。

**为什么要有它（这不是又一份用例清单，是换取样轴）**：本仓的装置全部从**我们注册的工具**进。现量整个 `tests/`＋`scripts/` 语料里 `tools.get(…)` 只出现四种名字——`bash` 10 次、`grep` 4 次、`wsl_terminal` 2 次、`glob` 1 次，而 `grep`/`glob` 还是我们自己的搜索工具。**除 `bash` 之外没有任何一枚宿主工具在我们造的世界里被调用过。** 三条 issue 正是从这个盲区来的：

- **#54**：`read_image` 恒报 `cannot get property "fs" without inject`。伸手的是 `@deepseek-ai/dsh-tool-fs`（`read_image` 的注册包，`lib/index.js` 里 `ctx.fs.readBytes(...)`）。我们挂载过这个包 8 处，**没有一处调用它注册的工具**——`read_image` 在 `tests/`＋`scripts/`＋`docs/`＋README 里 **0 命中**。
- **#78**：`run_code` 100% 启动失败 `GetNamedSecurityInfoW failed (Win32 1)`。伸手的是 `@deepseek-ai/dsh-ptc-runtime-node`（`static inject = ["fs","subprocess","sandbox","sandboxPolicy"]`）。这个包**从未被任何装置引用**；我们自己的 no-op provider（`src/host/wsl-sandbox.ts`）也**从未被任何闸调用过 `confine()`**——`confine` 在 `tests/`＋`scripts/` 里唯一的命中是 `tests/variants.test.ts` 对**生成文本**的字符串断言。
- **#60**：重复注册发生在 loader 装配期。我们断言的是"名单里有什么"，从来没按生成的名单真去建一次会话。

**状态词表（只许这三个，且由凭据反推）**：

| 状态 | 含义 | 凭据列要求 |
| --- | --- | --- |
| `已调用` | 有装置**真的执行过**这个消费者 | `文件 :: 锚点字符串`，闸会打开该文件确认字符串在里面 |
| `挂载未调用` | 有装置提到过这个包（挂载或断言其存在），没人调用它 | `-`，后面写出口 |
| `未挂载` | 整个语料里没有一处引用它 | `-`，后面写出口 |

**`挂载未调用` 不是覆盖。** 这一行是这张表存在的全部理由：`tests/host-declare.mjs:219` 断言的是 `world.config.some(row => row.id === 'tool-fs')`，`tests/host-materialize.mjs:390` 断言的是 `minYaml.includes('wsl-sandbox.js')`——两条都只证明**字符串里出现了那个条目**。

**三态里谁是机器说了算**：`未挂载`／`挂载未调用` 由派生判定（闸自己数引用该包的装置文件数，并核对这一列是否与它数到的一致）；`已调用` 是**人写的断言**，是派生给不出的那一层（机器看不出"引用"和"调用"的差别），所以闸会打开你指的凭据文件、确认那个锚点字符串还在里面，并要求该包至少被一处装置引用——**写了真调用就必须拿真调用换**。

**判据形状（这条我写错过，现按实测钉死）**：消费者按四种形状取**并集**——`get("fs"`、`inject` 声明的窗口里含 `"fs"`、`super(ctx, "fs"`、以及源码里的属性形 `ctx.fs`。真数：`dsh-tool-fs` 里 `ctx.fs` 出现 **15** 次，而 `get("fs")` 出现 **0** 次——它是通过注入的代理属性拿到服务的，所以**只看 `get` 那一形就会漏掉这张表存在的理由本身**。本文件的第一版把这件事说反了（声称属性形漏掉 `dsh-tool-fs`）：那次检查是用 bash 双引号跑的，`\\\\.` 到 JavaScript 变成"字面反斜杠"，什么都匹配不上——**错在工具，不在树**。闸给两对被咬过的 pair 各钉了两条形状正对照（`property > 0` 且 `inject > 0`），谁以后删掉一个形状，红的是一条有名字的断言，而不是安静地少几行。

**派生规则**：服务名来自我们自己生成的 preset 里的 `isolate:` 键（`src/host/variants.ts` 的 `wslWorldGroup`），一次性世界与持久 shell 世界都读（`sandbox` 只在挂了会走 confinement 的 shell 时才发出）；消费者来自 `ci/deps/node_modules/@deepseek-ai/<包>/lib` 下的全部 `.js`（>3 MB 的 vendored bundle 跳过）。**点开头的目录不是包**：npm 在 scope 目录里用 `.dsh-<name>-<hash>` 暂存正在安装的包，Windows 上一次被打断的安装会留下它们（2026-10-20 实测 263 个，台账因此把 45 个不存在的"新消费者"报成红）。派生按命名规则跳过点开头条目，这不是对某台机器的特例。现量（stable pin `0.2.2-rc.5`）**4 个服务 / 56 对 / 46 个包**，跑一次约 3 秒；`0.2.3-alpha.2` 为 **60 对 / 50 个包**。rc.5 相对 rc.1 删除 `fs`×`dsh-office-to-pdf`，新增 `fs`×`dsh-office-kit`、`fs`×`dsh-tool-office`、`sandbox`×`dsh-api-terminal-controller`、`terminals`×`dsh-terminal-panel` 四对；alpha.2 再新增 ACP、SDK JSON-RPC、Timeline、PTC executor 四对，并用 `since 0.2.3-alpha.2` 标记，避免 stable pin 把它们误判为 stale。上一版 48 对是 `0.2.1-rc.2` 的数：那次带进 5 对（`fs`×worktree、`fs`×working-directory、`fs`×workspace-changes、`sandbox`×worktree、`terminals`×`dsh-tool-terminal`），也带走 2 对（`shell`×`dsh-hooks-claude-code`、`shell`×`dsh-hooks-codex`——这两枚包在新闭包里不存在了）。

**棘轮**：状态非 `已调用` 的行数按宿主版本钉在闸里（stable `0.2.2-rc.5` 今天 **43/56**，`0.2.3-alpha.2` 为 **47/60**；只许降不许升，升了说明宿主升级带来了一个我们没看过的新消费者——先探针看清它，再改这张表）。**"探针进了 CI"不等于"CI 测到了"**：`confine-probe` 与 `rc2-consumers` 两枚在 ubuntu runner 上按 `SKIP:` 收口——windows-acl 那条链在 linux 上不存在，`\\wsl.localhost\…` 那个 realm 问题在 linux 上也没有可答的问题。`realm-probe` 原本也跳过，理由是那枚闭包缺 `@deepseek-ai/dsh-attachment`（宿主 `dsh-tool-fs` 的 peer，npm 在 `legacy-peer-deps` 下不装 peer；钉与不钉的两边都实测了：钉上，同一发 profile boot 从 `no write tool in the booted world` 变成 `read`/`write`/`edit` 挂上（`w54` 的八格与 `fs`×`dsh-workspace-changes` 那一臂只有在那种闭包上才量得到）；代价是闭包一完整，`src/host/wsl-image-tool.ts` 的 render 回调就不再能被 `any` 掩盖——宿主类型里 `value.image` 可省、我们这层假定必在，闸从 209 变 210（两发对照：把两份副本藏起来 209、放回去 210，多出的正是那一行）。2026-10-19 先按"不动共享闭包"落地；2026-10-20 把那条类型不匹配修掉之后（render 按宿主契约收 optional、attachment 的 brand 在交界处桥一次），`@deepseek-ai/dsh-attachment` 随钉进 `ci/pinned-deps.json`，闸仍是 209，第五格因此可量，棘轮降到 **41/48**。

| 服务 | 宿主包 | 状态 | 凭据（`文件 :: 锚点`）与出口 |
| `fs` | `dsh-acp` | `未挂载` | since 0.2.3-alpha.2 — `-`；ACP profile 根层消费 `fs`（`dsh-acp-app/cordis.patch.yml:15-20`），调用期在 `session/new` 走 `fs.processPath(await fs.resolve(options.cwd…))`（`dsh-acp/lib/index.js:649-655`）。本仓只起 web/profile，没有 ACP automation profile＋duplex ACP stream；出口：ACP-profile 探针发 `session/new`。 |
| `fs` | `dsh-agent-instructions` | `挂载未调用` | `-`；与 #54 同一条 realm 题，探针覆盖 `fs` 时一并判 |
| `fs` | `dsh-api-session-controller` | `未挂载` | `-`；Desktop 侧才装配，待 #78 的装配类探针 |
| `fs` | `dsh-api-workspace-files` | `未挂载` | `-`；它同时是 `sandbox.confine` 的调用方，属 #78 一族 |
| `fs` | `dsh-client-ui-deliverables` | `未挂载` | `-`；UI 面，本仓无对应表面 |
| `fs` | `dsh-cordis-host-runner` | `未挂载` | `-`；宿主 runner |
| `fs` | `dsh-experimental-client-ui-forge` | `已调用` | `tests/support/optional-bundle-consumers.mjs :: forge-panel-branches`；0.2.2-rc.1 新入表（umbrella 经 forge-bundle 拉入）。opt-in 实验 bundle：forge-bundle 的 `cordis.patch.yml` 把它挂在 `optional-forge-panel` 组里，该组 `isolate:` 只切 `worktrees`，所以 fs 从 root realm 解析。2026-11-07 按产品挂载形状真调 `forgePanel.branches(session)`：realm 读数 `Symbol(fs)` / `LocalFileSystem`（宿主 Windows 侧，非我们的 provider），回 `{current, branches}`；`inspectCheckout` 的 `canonical()` 经 `ctx.fs.resolve/processPath`（lib/index.js:227）懒取。只在维护者机器上真测——posix 上这一族没有可答的问题，探针按 `SKIP:` 收口；跳过不等于通过。 |
| `fs` | `dsh-experimental-liveshare` | `挂载未调用` | `-`；0.2.2-rc.1 新入表，opt-in（`OPTIONAL_BUNDLES`，无 shipped template 选它）。liveshare patch 把 share-host 挂 profile 级，realm 读数 `Symbol(fs)` / `LocalFileSystem`（root）。fs 消费点 `applySourceAccess`（lib/index.js:4096 `get("fs")`、:4110 `fs.resolve`）只在 share 发布到活 Relay 后（:1195）或已发布 share 改 mode（:1306/:1344）时跑；无 Relay 不可达。`liveshareShares.list()` 真调回 `{shares:[]}`（探针 arm liveshare），但那不是 fs 消费。出口：真调需 LiveShare Relay＋已发布 share。只在维护者机器上真测，探针按 `SKIP:` 收口于 posix。 |
| `fs` | `dsh-experimental-worktree` | `已调用` | `tests/support/rc2-consumers.mjs :: worktree-call`；0.2.1-rc.2 新入表（0.2.0-rc.2 的闭包里没有这枚包）。形状：`static inject` 含 `"fs"`（`lib/index.js:186-192`）＋属性形 `ctx.fs.resolve / processPath / lstat`（`:270`、`:274`、`:297`），全在工具调用里懒取。2026-10-19 按**产品挂载的那一层**（profile 级、世界之外）真调了一次 `worktrees.create()`：对一枚临时 git 仓库返回了 `{path, branch, baseCommit, repositoryRoot}`，目录在盘上；它拿到的 `fs` 打出来是 `Symbol(fs)` / `LocalFileSystem`——即这一对在产品形状下取的是宿主 Windows 侧的文件系统，不经过我们的 provider。同一枚包挂进 `wsl-world` 之内是另一种读法，见下面 `sandbox` 那一行的两条读数。只在维护者机器上真测——`dsh-wsl-workspace` 生成的世界按 `\\wsl.localhost\…` 拼路径，posix 上这一族没有可答的问题，探针按 `SKIP:` 收口；跳过不等于通过。 |
| `fs` | `dsh-fs` | `挂载未调用` | `-`；`fs` 服务接口包本身 |
| `fs` | `dsh-fs-local` | `挂载未调用` | `-`；新入表（并集形状后才发现的消费者），出口待判 |
| `fs` | `dsh-fs-sandbox` | `未挂载` | `-`；新入表（并集形状后才发现的消费者），出口待判 |
| `fs` | `dsh-headless` | `未挂载` | `-`；headless 装配，非 Desktop 路径 |
| `fs` | `dsh-llm` | `挂载未调用` | `-`；模型侧读文件（附件/图片）——#54 的邻居，值得单独判 |
| `fs` | `dsh-llm-pi-ai` | `挂载未调用` | `-`；同上 |
| `fs` | `dsh-office-kit` | `已调用` | `tests/support/optional-bundle-consumers.mjs :: office-kit-render-fs`；0.2.2-rc.5 新入表。Web/SDK profile 根层挂载（`dsh-web-app/cordis.patch.yml:310-313`），预览调用期经 `workspaceFiles` 授权后，在延迟 `source.read` 里走 `fs.resolve/stat/readBytes`（`dsh-office-kit/lib/index.js:981-1033`）。2026-11-28 在临时对齐 cordis/schemastery 的 alpha.2 闭包上真调 `renderFile`：消费 25 字节；converter 与 workspaceFiles 授权边界使用替身，`fs.resolve/stat/readBytes` 是真包代码；root `LocalFileSystem`，不是我们的 provider。 |
| `fs` | `dsh-ptc-runtime-node` | `挂载未调用` | `-`；**#78**，见下面 `sandbox` 那行 |
| `fs` | `dsh-repeat-tool-reminder` | `未挂载` | `-`；装配期插件，#60 同族 |
| `fs` | `dsh-sdk-jsonrpc-server` | `未挂载` | since 0.2.3-alpha.2 — `-`；SDK / sdk-minimal profile 根层（`dsh-sdk-app/cordis.patch.yml:17-21`、`dsh-sdk-minimal/cordis.patch.yml:11-15`），调用期建会话时 `fs.resolve(this.cwd)` 后 `agents.create/resume`（`dsh-sdk-jsonrpc-server/lib/index.js:942-959`）。出口：SDK-profile 探针用假 transport 实例化，注册测试 LLM route 后依次 `initialize({cwd})`、`getOrCreateSession(id)`；无需启动宿主进程。 |
| `fs` | `dsh-skill-filesystem` | `挂载未调用` | `-`；skill 提供方。我们的 skill 面另有 `scripts/compatibility/skills-real.mjs`，但它不调这个包 |
| `fs` | `dsh-spill-policy` | `未挂载` | `-`；宿主的溢写策略与我们那两套，B1 相关，值得单独判 |
| `fs` | `dsh-timeline` | `未挂载` | since 0.2.3-alpha.2 — `-`；opt-in bundle，profile 根层（`dsh-timeline/cordis.patch.yml:1-4`）；仅 `/timeline @checkpoint` 命令调用期从 `agent.ctx` 取 `fs` 并 `resolve/readBytes`（`dsh-timeline/lib/index.js:3551-3564`）。出口：optional-bundle 臂挂 Timeline＋commands 支持行，调用已注册命令并断言 fs 被触达。 |
| `fs` | `dsh-tmux-context` | `未挂载` | `-`；UI 上下文 |
| `fs` | `dsh-tool-executor-ptc` | `未挂载` | since 0.2.3-alpha.2 — `-`；base 默认 disabled，PTC preset 启用（`dsh-base/cordis.patch.yml:530-535`、`dsh-web-app/presets/ptc.patch.yml:130-135`），根层；仅图片结果路径经 `fs.processPathFromHostPath` 映射（`dsh-tool-executor-ptc/lib/_chunks/ptc-calls-B2yhcs6M.js:275-283,579-584`）。出口：先补缺失 peer `@deepseek-ai/dsh-ptc-runtime`，再跑产生图片的嵌套 `read_image`。 |
| `fs` | `dsh-tool-fs` | `已调用` | `tests/support/realm-probe.mjs :: get('read_image')`——两臂都在：root-realm 世界 60 ms 回 `image/png`，isolate 世界 1 ms 回 `cannot get property "fs" without inject`，且抽掉 `fs: true` 一个 token 后那句话消失（#54 定案）。**这一行在 10-19 升树后曾一度是空话**：宿主 `dsh-tool-fs` 的 `inject` 多了 `workingDirectory`，探针没挂它 ⇒ `read_image` 压根没注册，八格里六格红、整枚套件以 `harness-exit` 死掉；把服务挂到 `fs` 解析得到的那一层、夹具换成真 `Session.create`、shadow 每次重建并验版本之后，八格在 `0.2.1-rc.2` 上重新全绿（root 臂 73 ms 回 `image/png`、isolate 臂 1 ms 回那句 realm 错，本机 2026-10-19） |
| `fs` | `dsh-tool-office` | `已调用` | `tests/support/optional-bundle-consumers.mjs :: office-tool-convert-fs`；0.2.2-rc.5 新入表。standard/PTC preset 根层（`dsh-web-app/presets/standard.patch.yml:132-133`），生成变体保留该兄弟行，不进入 `wsl-world` isolate。2026-11-28 真调 `office_convert`：经 `fs.resolve/stat/readByteRange/readBytes` 消费 25 字节；`kit.convertTo` 边界使用替身，文件授权与读取是真包代码；root `LocalFileSystem`。 |
| `fs` | `dsh-tool-fs-search` | `挂载未调用` | `-`；我们的 `grep`/`glob` 与之的同名冲突由 `scripts/check-rank-parity.mjs` 管，但没人调用它 |
| `fs` | `dsh-tool-present` | `未挂载` | `-`；展示类工具 |
| `fs` | `dsh-tool-str-replace-editor` | `挂载未调用` | `-`；文件编辑面，`workspace-write` 下会撞策略 |
| `fs` | `dsh-working-directory` | `已调用` | `tests/support/rc2-consumers.mjs :: wd-root`；0.2.1-rc.2 新入表，宿主"每会话工作目录"服务：`static inject` 含 `"fs"`（`lib/index.js:13-17`），`ctx.fs.resolve / stat` 在 `ensure()`、`directory()` 里懒取（`:90-91`、`:125-132`）。2026-10-19 挂了**真包**调了一次 `ensure(agent, signal)`（agent 用宿主的 `Session.create`，不是手搓的 `{header}` 字面量——手搓那版死在 `session.snapshotEvents is not a function`，差点把装置缺陷读成产品缺陷）：对 `\\wsl.localhost\Ubuntu\home\ruler` 的会话原样回同一个 UNC，`Linux path = false`。这就是宿主前台 bash 新加的那格 `cwd` 的供给方（见 docs/bash-parity.md 的 `field-cwd`）；我们的世界不挂它，靠会话 cwd＋重启重放维持目录，`scripts/compatibility/host-services.mjs` 那枚替身只供 `ensure`。只在维护者机器上真测——`dsh-wsl-workspace` 生成的世界按 `\\wsl.localhost\…` 拼路径，posix 上这一族没有可答的问题，探针按 `SKIP:` 收口；跳过不等于通过。 |
| `fs` | `dsh-workspace-changes` | `已调用` | `tests/support/rc2-consumers.mjs :: changes-intent`；包不新，**pair 新**：0.2.0-rc.2 的 `inject` 只有 `["subprocess"]`，0.2.1-rc.2 扩成 `["subprocess","fs"]`（`lib/index.js:949`，`ctx.fs.processPath` 在写意图事件里懒取，`:1073`）。2026-10-19 三格连读：①`fs/write-intent` 确实从 `wsl-world` 里越到 root realm，载荷是 `{targetKey, displayPath}`，`targetKey = \\wsl.localhost\Ubuntu\tmp\w92-changes-probe.txt`（我们 provider 交出去的就是 UNC，`changes-resolve` 那格拿它调宿主的 `processPath` 原样回，`existsSync = true`，同一发 `bash` 也证了文件真在发行版里）；②`workspaceChanges.summary(session, 0)` 被真调一次，回 `undefined`——这不是产品结论：recorder 要先有 `session/event turn/start` 再经 `tools/pre-execute` 填 `mutations`（`:1069-1090`），本臂直调 `write.execute` 两者都没有。面板在真会话里的表现仍要在真机上判，见 `docs/release-behaviour-matrix.zh.md`。**为什么它一度只能量到一半**：三条链路要靠 `dsh-tool-fs` 去发 `fs/write-intent`，而它的 peer `@deepseek-ai/dsh-attachment` 默认不在闭包里（npm 在 `legacy-peer-deps` 下不装 peer），所以那一臂在没有它的树上只打一行有名字的 `SKIP:`。把它钉进来会顺带揭开 `src/host/wsl-image-tool.ts` 的 render 与宿主 `ContentBlock` 的类型不匹配（闭包不缺时类型才真正解析，闸 209→210）；那条在 2026-10-20 修掉（`value.image` 按宿主契约可省、attachment 的 brand 只在交界处桥一次），于是这一格在出厂闭包里也能被真调用。只在维护者机器上真测——`dsh-wsl-workspace` 生成的世界按 `\\wsl.localhost\…` 拼路径，posix 上这一族没有可答的问题，探针按 `SKIP:` 收口；跳过不等于通过。 |
| `sandbox` | `dsh-api-terminal-controller` | `挂载未调用` | `-`；web-app profile 根层（`dsh-web-app/cordis.patch.yml:132-133`），不在 wsl-world；`agentLaunch()` 调 `confine()`，provider 从 **Agent 的执行上下文** 取（`dsh-api-terminal-controller/lib/index.js:1453,1522-1529`），因此 WSL Agent 可命中 `WslSandboxProvider`。出口：Windows/ConPTY 探针挂 controller＋typert，把 fixture `agent.ctx` 绑到 wsl-world entry context，插桩 `sandbox-wsl.confine` 后调 `openForAgent({policy:{mode:"workspace-write",workspaceRoot:…}})`。 |
| `sandbox` | `dsh-bash-sandbox` | `挂载未调用` | `-`；宿主 bash 的沙箱封装（root shell 执行器 SandboxBashExecutor）；`tests/support/optional-bundle-consumers.mjs` 挂它供 forge-session 的 shell 消费，本身未被真调 |
| `sandbox` | `dsh-experimental-client-ui-forge` | `已调用` | `tests/support/optional-bundle-consumers.mjs :: forge-panel-branches`；同一次 `branches()` 调用：`runGit` 在 `policy.mode ≠ danger-full-access` 时经 `ctx.sandbox.confine`（lib/index.js:372）。本臂 policy=workspace-write，root `LocalSandboxProvider.confine` 真跑 2 次（git.exe argv），realm `Symbol(sandbox)` / `LocalSandboxProvider`。即产品形状下 confinement 走宿主 Windows ACL 沙箱，不经过我们的 no-op provider；与 #78/worktree 同族，挂载层次决定答案。只在维护者机器上真测，探针按 `SKIP:` 收口于 posix。 |
| `sandbox` | `dsh-experimental-worktree` | `已调用` | `tests/support/rc2-consumers.mjs :: worktree-confine`；同一枚包的另一只手：`await ctx.sandbox.confine(command, {`（`lib/index.js:131`），与 #78 的 `dsh-ptc-runtime-node` 同族。两层挂载各读一次，答案不同层：挂在世界**之外**（产品形状）它拿到 `Symbol(sandbox)` / `LocalSandboxProvider`——碰不到我们的 provider；把行**插进 `wsl-world` 的 `config:` 里**（这是变体形状，出厂 preset 不这么挂）它拿到 `Symbol(sandbox#wsl-world)` / `WslSandboxProvider`，`create()` 走到启动时报 `spawn …git.EXE ENOENT`，而 `worktree-path-shape` 那格说清了死在哪：我们的 `fs` 对仓库目录回 `/mnt/d/TEMP/…`，同一条 `git --version` 用 Windows 写法 `rc=0`、用这个写法 `ENOENT`。所以"拒还是放行"的答案是**放行**（`src/host/wsl-sandbox.ts:37` 原样返回 argv），命令死在下一步的路径拼法上，不是死在 confinement；也正因如此，这一族真正的修法不在"再提供一个 no-op"上，而在挂载层次上（同 #78 的结论）。只在维护者机器上真测——`dsh-wsl-workspace` 生成的世界按 `\\wsl.localhost\…` 拼路径，posix 上这一族没有可答的问题，探针按 `SKIP:` 收口；跳过不等于通过。 |
| `sandbox` | `dsh-ptc-runtime-node` | `挂载未调用` | `-`；**#78**。出口：`tests/support/confine-probe.mjs`（判 run_code 拿到的是谁的 provider，并真调一次 `confine`） |
| `sandbox` | `dsh-pwsh-local` | `未挂载` | `-`；新入表（并集形状后才发现的消费者），出口待判 |
| `sandbox` | `dsh-pwsh-sandbox` | `未挂载` | `-`；pwsh 侧同类 |
| `sandbox` | `dsh-sandbox` | `挂载未调用` | `-`；`SandboxProvider` 接口包本体 |
| `sandbox` | `dsh-sandbox-local` | `挂载未调用` | `-`；新入表（并集形状后才发现的消费者），出口待判 |
| `sandbox` | `dsh-terminal-bash` | `挂载未调用` | `-`；PTY 后端在 spawn 前调 `confine`，与我们世界的 `sandbox: true` 直接相关 |
| `shell` | `dsh-bash-sandbox` | `挂载未调用` | `-`；root shell 执行器；`tests/support/optional-bundle-consumers.mjs` 挂它（forge-session 的 shell 消费经它），出口待判 |
| `shell` | `dsh-client-ui-settings-shell` | `未挂载` | `-`；UI 面 |
| `shell` | `dsh-experimental-forge-session` | `已调用` | `tests/support/optional-bundle-consumers.mjs :: forge-session-lookup`；0.2.2-rc.1 新入表。forge-bundle 把 forge-session 挂 profile 级；`observeReferences` 经 `ctx.inject(["tools","shell","shellEnv"])`（lib/index.js:506）监听 `tools/result`，对成功的 foreground bash 里的 gh PR 引用经 `scope.shell.resolve/execute`（:536-544）跑只读 lookup。2026-11-07 realm 读数 `Symbol(shell)` / `SandboxBashExecutor`（root）；合成一发 host 形状的 `tools/result`（本机 WSL 起不来，HCS 资源不足），监听器真把 `env gh pr view 1 --repo cli/cli --json url` 交到 root `shell.execute`（workdir=会话 cwd），lookup exitCode=1。触发是合成的，监听器/resolve/execute 是真包代码；真 WSL bash 结果的越 realm 到达本轮未测。为让 root shell 可测，peer `@deepseek-ai/dsh-bash-local` 随钉进闭包（同 rc.2 钉 attachment 的做法）。只在维护者机器上真测，探针按 `SKIP:` 收口于 posix。 |
| `shell` | `dsh-experimental-liveshare` | `挂载未调用` | `-`；**派生误中**：四形并集里唯一命中是 lib/index.js:3266 的 JSDoc 注释（"`ctx.shell`'s job"，属性形 `ctx.shell` 匹配进注释）；包真实 host inject 只有 `["connection"]`（:7324），从不消费 shell。探针 arm liveshare 挂载并读 realm（root），无 shell 调用可发生。出口：若以后提取器学会跳过注释，这一对会从派生里消失，届时删行。只在维护者机器上真测，探针按 `SKIP:` 收口于 posix。 |
| `shell` | `dsh-fs-sandbox` | `未挂载` | `-`；新入表（并集形状后才发现的消费者），出口待判 |
| `shell` | `dsh-permission-presets` | `未挂载` | `-`；权限预设——**#70 的宿主侧就在这一族**，已判：拒绝来自 `dsh-terminal-bash` 的 `ensureSandboxModeFence`，判据是 `ctx.terminals.hasOwnerActivity(owner)`（只认终端注册表里的活 PTY 终端），与本插件的管道 bash 无关；#70 的插件侧触发是 `wsl_terminal` 开出的 `type: 'wsl'` 终端 |
| `shell` | `dsh-pwsh-sandbox` | `未挂载` | `-`；新入表（并集形状后才发现的消费者），出口待判 |
| `shell` | `dsh-shell` | `挂载未调用` | `-`；`shell` 服务接口包 |
| `shell` | `dsh-tmux-context` | `未挂载` | `-`；UI 上下文 |
| `shell` | `dsh-tool-bash` | `已调用` | `scripts/compatibility/bash-parity-real.mjs :: tools.get('bash')`——一次性世界里执行宿主 bash 工具、由我们的 executor 承接（#51 的 gate）。这是两处真调用之一（另一处 `fs`×`dsh-tool-fs`） |
| `shell` | `dsh-tool-cordis` | `未挂载` | `-`；新入表（并集形状后才发现的消费者），出口待判 |
| `shell` | `dsh-tool-fs-search` | `挂载未调用` | `-`；新入表（并集形状后才发现的消费者），出口待判 |
| `shell` | `dsh-tool-pwsh` | `挂载未调用` | `-`；pwsh 工具面，我们不生成它 |
| `terminals` | `dsh-terminal-panel` | `已调用` | `tests/support/optional-bundle-consumers.mjs :: terminal-panel-backend`；0.2.2-rc.5 新入表。opt-in `dsh-experimental-terminal-bundle` 在 profile 的 `optional-persistent-terminals` 组内自行 `isolate: { terminals: true }`（bundle `cordis.patch.yml:2-15`），不是 wsl-world 的 terminal-door realm。2026-11-28 在临时对齐 cordis/schemastery 的 alpha.2 闭包上挂真 bundle：panel 启动即 `registerBackend`（`dsh-terminal-panel/lib/index.js:675-701`），`listBackends()` 回 `["shell"]`。 |
| `terminals` | `dsh-terminal` | `挂载未调用` | `-`；终端注册表。`wsl_terminal` 是我们的工具，不是它 |
| `terminals` | `dsh-terminal-bash` | `挂载未调用` | `-`；见上面 `sandbox` 那行 |
| `terminals` | `dsh-tool-bash-persistent` | `挂载未调用` | `-`；宿主持久 shell——**#51 的 303.8 s 那一族**，我们只对照过它的声明 |
| `terminals` | `dsh-tool-pwsh-persistent` | `未挂载` | `-`；pwsh 持久面 |
| `terminals` | `dsh-tool-terminal` | `已调用` | `tests/support/rc2-consumers.mjs :: terminal-list`；0.2.1-rc.2 新入表，`terminal_*` 那组模型工具：`inject` 含 `"terminals"`（`lib/index.js:150-155`），`ctx.terminals.spawn / startSend / read / signal / kill / list` 全在每次 execute 里懒取（`:304`、`:414`、`:518`、`:619`）。2026-10-19 把 `dsh-terminal`＋`dsh-tool-terminal` 两行按路径挂上，按 #60 那条规矩真调了它注册的 `terminal_list`：服务应答、回 `[]`（本次 boot 没开终端，所以是空表而不是失败）。真开一发 PTY 的读数在 `scripts/compatibility/bash-session-real.mjs`（81/81，PTY 对照 519-570 ms 应答）与 `lib/wsl-terminal-tool.js` 那组臂里，本行只证这枚工具的挂载与调用形状。只在维护者机器上真测——`dsh-wsl-workspace` 生成的世界按 `\\wsl.localhost\…` 拼路径，posix 上这一族没有可答的问题，探针按 `SKIP:` 收口；跳过不等于通过。 |
**这一次升了，理由是具名的**：把钉住的宿主从 `0.2.0-rc.2` 抬到 `0.2.1-rc.2` 那一票带来 5 个我们没挂过的新消费方（43→46，另两对随 `dsh-hooks-*` 一起消失）。闸按设计变红，本文件逐行记下"看清"的那一半——每枚包的伸手形状、行号、是启动期还是调用期取的、以及我们的世界为什么没挂它；**探针那一半是各行"出口"列里点名的装置，还没写**，所以上面那句"先探针看清它再改表"这一轮只做到"看清"，没做到"探到"。这次抬由维护者在 2026-10-19 具名批准，条件是那 5 个出口必须留在表里、不许被数字本身忘掉；把这 5 行里任何一行改成 `已调用`，就是来还这笔债。

**0.2.2-rc.1 这次又升了，理由同样具名**：把钉住的宿主从 `0.2.1-rc.2` 抬到 `0.2.2-rc.1`（#138）带来 5 个新消费方，全是 umbrella 新拉进的 opt-in 实验 bundle（41→43，另 3 对当场换成真调用）。`tests/support/optional-bundle-consumers.mjs` 按产品挂载形状逐对探过：forge 面板的 fs/sandbox 与 forge-session 的 shell 三对真调（`已调用`），它们都挂在 profile 级、拿的是宿主 Windows 侧 provider，够不到我们的 wsl-world；liveshare 的 fs 消费点要活 Relay 才可达、shell 那对是 JSDoc 注释误中，这两行留在 `挂载未调用`。这次抬由维护者在 2026-11-07 具名批准（41→43），条件同样是那两个出口留在表里。为让 root shell 可测，peer `@deepseek-ai/dsh-bash-local` 随钉进 `ci/pinned-deps.json`（产品本就带它，同 rc.2 钉 attachment 的做法）。

**0.2.3-alpha.2 漂移判定（2026-11-28）**：stable pin 从 rc.1 升到 rc.5 时新增 4 对、删除 1 对（`fs` × `dsh-office-to-pdf` 已不在闭包），其中 3 对当场补了真实调用（`dsh-office-kit`、`dsh-tool-office`、`dsh-terminal-panel`），未覆盖数保持 **43/56**。alpha.2 再新增 4 对（ACP、SDK JSON-RPC、Timeline、PTC executor），都需要额外环境，故为 **47/60**；这 4 行用 `since 0.2.3-alpha.2` 标记，stable pin 不会把它们误判为 stale。三个 runtime 探针在临时对齐 cordis/schemastery 的 alpha.2 闭包上执行——漂移闸本身刻意不移动这两组版本，因此提交里的 pin 不含这次临时对齐。

**维护规矩**：

1. 升级宿主依赖（`ci/pinned-deps.json`）后这闸变红，**先别改表**：新出现的那一对就是本次升级带来的真实风险，按 #54/#78 的样子先写探针，再决定状态。
2. 把某行升成 `已调用`，凭据必须指到**真调用**；闸会打开那个文件核对锚点字符串。"某测试引用了这个包名"不算。
3. 这张表只登记"伸手要服务"的关系。行为期望仍写 `docs/bash-parity.md` 与 `docs/release-behaviour-matrix.zh.md`；而那两处的基准线，按这轮教训必须是**同一宿主在 `standard` 世界里的同一次调用**（对照臂），不是"无故障原生 bash"——#54/#78/#60 三条没有一个能用原生 bash 当参照物测出来。
