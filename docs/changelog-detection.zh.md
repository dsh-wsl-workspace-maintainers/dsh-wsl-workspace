# 更新记录里的修复，测试体系能不能检测出来（2026-12-10）

方法：从 `CHANGELOG.zh.md` 的条目里取有 issue 编号的修复，加上 `tests/replay/defects.mjs` 的 29 单元语料，逐条映射到 `probes/` 的锁；对没有锁的，按缺陷的“最小还原”（find/replace）种进源码，跑相关探针，看是否变红。**“CAUGHT”只算删掉实现后探针真的红了**；“covered”只是有读数、还没做过变异。

## 1. 这一轮新种的三条

| Issue | 缺陷的最小还原 | 探针 | 结果 |
|---|---|---|---|
| #51 | `WslShellExecutor.execute` 改名，宿主 `ctx.shell.execute` 就找不到接缝 | `integration.shell-seam-shape`（新加） | **CAUGHT**（补锁后） |
| #35 | `execFileResult` 把 `{stdout,stderr}` 换成裸 stdout（Desktop 包装 `promisify.custom` 的那类） | `discovery-share` | **MISSED**：探针走的 `listDistros` 不经过那条 `settle` 路径；这是**真缺口** |
| #86 | `windowsToMntPath(cwd)` 置空，盘符 cwd 不再指名 WSL 世界 | `chain3-9` | **MISSED**：探针只驱动 UNC cwd 的 `grep`，没驱动“盘符 cwd + 登记项”那条；这是**真缺口** |

两条 MISSED 的说明：

- **#35** 的修复面是 `src/shared/wsl.ts` 的 `execFileResult`，而 `discovery-share` 的 `list-distros` 走的是 `listDistros` 自己的回调；要咬住它，得补一个“按 Desktop 的方式包装 `child_process.execFile`，再调用 `execFileResult`”的探针（`tests/exec-shape.mjs` 做过，`probes/` 还没有）。
- **#86** 的修复面是 `resolveTarget` 的盘符分支，而 `chain3-9` 只验证了 `grep` 在 UNC cwd 下能跑、`run_code` 的盘符不拦。要咬住它，得在临时 `DSH_HOME` 里登记一个盘符工作区，再驱动 `grep`——成本比一条 find/replace 高，尚未做。

## 2. 有 issue 编号的修复

| Issue | 修复 | 我们的锁 | 检测 |
|---|---|---|---|
| #10 | 技能扫描跟随 symlink 项目 | `skills-surface.linked-project-*` | CAUGHT（变异） |
| #22 | persona 的 `prefix/text/suffix` 三个 target 字段 | `preset-surface.persona-fields` | CAUGHT（变异） |
| #25 | 已发布技能目录按 scan root 缓存 | `skills-surface.cache-same-cwd` | CAUGHT（变异） |
| #35 | execFile 包装丢 `promisify.custom` | — | **GAP** |
| #36 | wsl.exe 绝对路径兜底 / 编码嗅探 | `gaps.path-fallback`、`equivalence.encoding` | CAUGHT（编码变异） |
| #40 | relay 解释器不能是 Electron 伪装 | `relay-surface` | CAUGHT（变异） |
| #47 | js-yaml 锁到 4.x | `preset-surface.package-deps` | CAUGHT（变异） |
| #49 | Linux 路径引用翻译 | `client-surface.reference-linux` | CAUGHT（变异） |
| #51 | 0.2.x shell 接缝 / PTY 启动 | `integration.shell-seam-shape` + `L3-tools.bash` | CAUGHT（新锁，变异） |
| #54 | `read_image` 在 WSL 世界里自己应答 | `chain4-5.image-io` + `L3-session-tools` | covered（真机；无变异） |
| #56 | jobs 的 pull-source 双通道 | `chain2-jobs.job-request` | covered（无变异） |
| #60 | 第六个组合的 subagent 重复注册 | `preset-surface.delegation-window` / `wsl-variant` | covered（#143 锁） |
| #78 | `run_code` 在 9P + workspace-write 下具名拒绝 | `chain3-9.guard-*` | covered（谓词；mount 面未锁） |
| #86 | 盘符工作区的 `grep`/`glob` | `chain3-9.guard-allow-drive` | **GAP**（盘符 cwd 的搜索路径未驱动） |
| #87 | persona 不携带 `{{cwd}}` | `preset-surface.persona-placeholder` | CAUGHT（变异） |
| #89 | 未声明的裸导入 | `preset-surface.bare-imports` | CAUGHT（变异） |
| #95 | 旧 `lib/` 被发布 | `install-surface.lib-source-sync` + `L3-host.version` | CAUGHT（变异） |
| #96 | 折叠侧栏只剩 W | `client-surface.sidebar-*` | CAUGHT（变异） |
| #99 | 健康态画空错误条 | `client-surface.error-strip-*` | CAUGHT（变异） |
| #105 | 两行注册同名工具 | `preset-surface.wsl-variant.imageRows/duplicateEntries` | covered（无变异） |
| #115 | `DSH_SHELL` / `DSH_SESSION_ID` 透传 | — | **GAP**（未做） |
| #129 | 盘符工作区注销 / 模式选择器 | — | **GAP**（客户端/路由面，未做） |
| #130 | WSLg 文件轮询文档 | — | N/A（文档） |
| #132/#133/#134 | 委派组整体移除 | `preset-surface.delegation-live` / `delegation-window` | covered |
| #143/#144 | 委派行窗口 / 打包宿主识别 | `preset-surface.host-identify` + `delegation-window` | CAUGHT（变异）+ 真机 |

## 3. 结论

- **能检测的**：29 条 replay 语料里 28 条有锁；上面 24 个 changelog issue 里 **16 个 CAUGHT/covered**、**4 个 GAP**（#35、#86、#115、#129）、1 个 N/A。#51 是这一轮新补的锁。
- **不能靠变异检测的**：`L3-*` 打的是运行中的宿主，改 `src/` 不影响它；它们只能靠“部署后重跑”验证（#144 就是这么验的）。
- **下一轮最值的两条**：#35 的 `execFileResult` 包装探针（纯 node，便宜）；#86 的盘符 cwd `grep`（临时 `DSH_HOME` + 登记项，中等）。

## 4. 代码 review 的一条真修正

`looksUtf16Le` 的奇数长度守卫写的是 `sample % 2`，而 `sample` 被截到 4096；一个 **>4096 且总长度为奇数** 的 buffer 会通过守卫、再被 `toString('utf16le')` 丢掉最后一字节。已改成 `buffer.length % 2`，并加了 4097 字节的回归用例（14/14 通过）。`install-surface` 同时把 `lib/wsl-image-tool.js`、`lib/shell.js` 加进必需成员，堵住“发布时漏一个 lib 分块”的 #83/#95 形状。