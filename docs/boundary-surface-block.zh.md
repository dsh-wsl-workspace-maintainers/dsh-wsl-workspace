# 用法面：整张表

> **分支** `test/boundary-surface`（从 `origin/main` `034a5db` 切出）。
> **测于** 2026-12-09，WSL 3.0.5.0 / 内核 6.18.58.1-1 / Ubuntu 22.04.2 LTS / bash 5.1.16 / coreutils 8.32 / Windows 10.0.19045.6466。
> **旧测试体系**：`tests/`、`ci/` 未打开，本表所有读数来自 `probes/`。
> 计划本体在 `docs/boundary-surface.zh.md`；本文件是它的表。

## 0. 完成定义与图例

**完成定义**（这张表对这条分支算“补全”的条件）：

1. 7 个口岸 × 适用货形 × 7 条款，**每格有内容**：一条性质，或 `none: 理由`；
2. 每格有**契约与测于**（实测日期/版本，或指出出处）；
3. 每格有**边界**（能算出数、或写“不可算，理由”）；
4. 每格有**必红样本**（一个具体输入，它必须让这条性质变红）；
5. 状态四选一：**【测】**有读数 / **【红】**必红样本真的让性质红过 / **【审】**静态审过（读代码，没跑）/ **【未测】**写明为什么测不了。

**必红样本** = 原来叫“假化子”。一个输入，配一条性质；性质若成立，这个输入必须让它红。

**三种处置**（点不红的时候）：性质是空话 → 删；性质成立但没人执行 → **当 bug**；执行不到 → 删并写明为什么走不到。

## 1. 物质表：会改变对端看到的东西的因素

| 维 | 取值区间 | 为什么会改变结果 |
|---|---|---|
| P1 载荷长度 | 0 / 1 / 4096(管道缓冲) / 65536 / 267372(实测帧) / 1 MiB | 缓冲、上限、读速 |
| P2 载荷内容 | ASCII / CJK / NUL / LF / CR / 引号 / `$` / `%` / 反斜杠 / 空串 | 谁解释、在哪一层解释 |
| P3 名字字符 | 空格 / 反斜杠 / NUL / 换行 / 制表符 / 尾空格 / 大小写 / `#` | 拼写能否往返 |
| P4 stdin | 无 / 有 / 32769 / 256 kB | stdio 配置与解码路径 |
| P5 目录 | Linux / 盘符 / UNC / 不存在（Linux 拼写）/ 不存在（盘符拼写） | 三种落点、两种坏法 |
| P6 时长 | 瞬时 / 长 / 超时 / 取消 | 谁杀谁、留下什么 |
| P7 并发 | 单 / 双进程 / 双帧 | 交错与归属 |
| P8 权限 | 默认用户 / root / `--user` 指定 / 不存在的用户 | 能看见什么 |
| P9 环境 | 裸传 / `WSLENV` 点名 / `/p` 翻译 | 可见性与路径翻译 |
| P10 输出编码 | UTF-8 / UTF-16LE+BOM / 无 BOM UTF-16LE | 解码判定 |
| P11 pty | 有 / 无 | 回显、行编辑、终端状态 |

不进表：发行版名、用户名——先过正则校验，校验失败在起进程之前，不改变对端看到的东西。

## 2. 口岸表

| 位 | 口岸 | 标记所在行 | 触发 |
|---|---|---|---|
| B1 | 一次性 exec | `src/shell.ts:441`（调用在 442） | 3（run/start/execute） |
| B2 | 持久管道 shell | `src/host/wsl-bash-session.ts:381` | 1 |
| B3 | 会话自带短命进程 | `wsl-bash-session.ts:827`（另有 857/972/1003） | 4 |
| B4 | execFile 探测 | `src/shared/wsl.ts:46` | 9 |
| B5 | 发行版查询 | `shared/wsl.ts:163,196` | 2 |
| B6 | UNC 文件共享 | `shared/paths.ts:105`；另有 `fs.ts`、`wsl-image-tool.ts:324,332` | — |
| B7 | DSH 服务 | `src/index.ts:950`；23 处 `ctx.get(...)` | — |
| B8 | 宿主 HTTP 路由 | `src/index.ts:1418`（handler）↔ `src/client/api.ts`（调用方） | 1 路由 |

另 5 个机制面附在 B1/B2 上，不单列成口岸：裸 stdin、帧内 stdin、读输出流、读退出、传环境。

## 3. B1 一次性 exec（`wsl.exe -d <d> -e bash -c …`）

| # | 货形 | 条款 | 性质 | 契约允许（测于） | 边界 | 必红样本 | 状态 |
|---|---|---|---|---|---|---|---|
| 1 | P1 载荷长度 | 上限 | 一次性 exec **不设上限**，大小由调用方负责 | 32768/32769/65536/262144 字节全部完整到达，≤465 ms；未读也一样（320–394 ms） | 32768 是 `bash` 工具那条路（帧内 stdin）的**自定**值，不适用于这里 | 给这条路径加 32768 上限 → 会拒掉它本来能送的输入，红 | 【测】 |
| 2 | P1 载荷长度 | 分帧 | 一帧一行，长命令不换行 | Node `toString('base64')` 不折行；实测 267372 字节单行通过 | 无换行点；Node 变了就破 | 200 kB 命令 → 帧里出现任何 `\n` 即红 | 【测】 |
| 3 | P1 载荷长度 | 编码 | 长度按字节计 | 1000 个 CJK = 3000 字节 | 字节≠字符 | 1000 个 CJK 若按字符算长度，红 | 【测】 |
| 4 | P2 载荷内容 | 分帧 | 多行命令是**一条**脚本，不是多次调用 | `shell.ts:281` 把命令作为 `bash -c` 的**一个 argv 元素**传下去；含 LF 时两行都执行、退出码取最后一条（7） | LF 合法，不存在“被拆成两次调用” | 把多行命令按行拆成 N 次调用 → 红 | 【测】 |
| 5 | P2 载荷内容 | 编码 | 字节进出，NUL 不是分隔符 | 输出 NUL 穿透（`61 00 62`） | 任何 NUL | `printf 'a\0b'` → 若 NUL 被吃，红 | 【测】 |
| 6 | P2 载荷内容 | 错误 | 载荷不被二次解释 | 引号/`$`/`%` 在 argv 里原样到达 | 任一层解释即破 | 传 `%PATH%`、`"`、`$HOME` → 任何一个被展开，红 | 【测】 |
| 7 | P3 名字字符 | 路径 | 一个 argv 元素守恒为一个元素 | 11 形全守恒：空格/引号/`$`/反斜杠/尾空格/空串/中文/`'`/结尾反斜杠/`"`/制表符 | 未试 LF、超长、NUL | 传 `['a b', '', 'ends\\']` → 元素数或字节变了，红 | 【测】 |
| 8 | P3 名字字符 | 错误 | 非法发行版名在起进程前被拒 | `../x`、`''`、`-d` 抛错；**`a b` 通过正则**（空格被允许），随后由 wsl.exe 报不存在 | 校验在 spawn 之前 | `-d '../x'` → 若它到了 wsl.exe，红 | 【测】 |
| 9 | P4 stdin | 上限 | 见 3.1 | 同上 | 同上 | 同上 | 【测】 |
| 10 | P4 stdin | 退出 | 命令不读 stdin 也不该多收费 | 256 kB 未读：320/317/309 ms；被读走：369/320/314 ms（3 次） | 两者同量级 | 若写侧阻塞到命令结束才返回（>1 s），红 | 【测】 |
| 11 | P5 目录 | 路径 | 三种拼写落到同一处 | `/tmp`→`/tmp`；`C:\Windows`→`/mnt/c/Windows`；UNC→`/tmp` | 落点由 wsl.exe 决定 | 三种拼写 `pwd` 不相等，红 | 【测】 |
| 12 | P5 目录 | 错误 | 不存在的目录必须被我们拦下 | `/nope`：退出 **0**、实际在 `/`、stderr 一行 relay 错误；守卫于 2026-12-10 加上（`assertLinuxCwdExists`，仅裸 `-c` 路径）：缺目录 → 拒绝且 spawn 未发生（实测 `refused`） | 守卫是 async 的：冷启动曾量到 10.3 s，暖后 1–2 ms | `/nope` → 若命令真的跑了且我们没察觉，红 | 【红】 |
| 13 | P5 目录 | 退出 | 目录错误与命令结果可区分 | `/nope`→0；`C:\nope`→**4294967295** 且诊断在 **stdout 的 UTF-16LE** | 两种拼写两种坏法 | 只按退出码分流 → 红 | 【红】 |
| 14 | P6 时长 | 时序 | 超时是有界的，且不留前台残留 | 杀掉 `wsl.exe` 后前台子进程 **0 活口**（6 次） | detached 是否存活**未定** | `sleep 20` 超时杀 → 若 `ps` 还有 sleep，红 | 【测】 |
| 15 | P6 时长 | 退出 | 超时/被杀/自杀可分 | **不可分**：`kill -9`→9、`exit 9`→9，`signal` 恒 `null`；`exit 137`→137 | 9/15/2 三类歧义 | 用 code 9 判定“被 OOM 杀” → 红 | 【红】 |
| 16 | P7 并发 | 时序 | 两路 exec 互不串帧 | 两路同时（各 `sleep 0.4`）→ A/B 各自干净，734 ms，均 code 0 | 无交错 | 两路并发 → 任何一路读到对方字节，红 | 【测】 |
| 17 | P7 并发 | 错误 | 杀一路不影响另一路 | 两路并发，杀掉其中一路 → 被杀方 SIGKILL、无输出；另一路正常跑完 other、code 0 | 互不倒连 | 杀一路导致另一路失败，红 | 【测】 |
| 18 | P8 权限 | 错误 | 用户不存在时具名失败 | `--user nope_9c1f` → code **4294967295**，`WSL_E_USER_NOT_FOUND` 在 **stdout 的 UTF-16LE**，stderr 另有 87 字节 | 与 B5 #3 同一形状 | 只读 stderr 判断 → 红 | 【测】 |
| 19 | P8 权限 | 路径 | 权限改变结果，但不改变路径语义 | 同一路径：`--user root` 读到内容；默认用户 code 1 + stderr `Permission denied` | 不会静默回退 | 把 code 1 当成“文件不存在” → 红 | 【测】 |
| 20 | P9 环境 | 编码 | 只有被点名的变量可见 | 裸传 `FOO=bar` → `[]`；`WSLENV=FOO` → `[bar]` | 点名制 | 裸传可见即红 | 【测】 |
| 21 | P9 环境 | 路径 | `/p` 才翻译路径 | `BAR=C:\Temp` + `BAR/p` → `/mnt/c/Temp` | 缺 `/p` 不翻译 | 不写 `/p` 却期望 `/mnt/c`，红 | 【测】 |

## 4. B2 持久管道 shell（`bash --norc -i` + 帧协议）

| # | 货形 | 条款 | 性质 | 契约允许（测于） | 边界 | 必红样本 | 状态 |
|---|---|---|---|---|---|---|---|
| 1 | P1 帧长 | 分帧 | 任意命令长度仍是一帧一行 | 200 kB 命令 → 帧 **267372 字节**，564–644 ms | 无已知上限；真正的限在管道 | 200 kB 命令 → 帧里出现 `\n` 即红 | 【测】 |
| 2 | P1 帧长 | 上限 | 超长命令要么跑完要么具名失败 | **1 MiB 命令**：行 1398804 字节，2856 ms，status 0，输出 1048576，回显 1400556 字节 | 上限 >1 MiB 未找到；但见 §10 的死锁条件 | 1 MiB 命令 → 若静默截断，红 | 【测】 |
| 3 | P2 内容 | 分帧 | 命令可多行，帧必须一行 | `echo one\necho two\nfalse` → 两行都跑，status **1** | base64 内可含 LF | 多行命令 → 若只跑第一行，红 | 【测】 |
| 4 | P2 内容 | 错误 | shell 自己的回显不进结果 | bash 把**整行**回显到 stderr：帧 688 字节，回显 689 字节 | 头部可见 `eval "$(printf %s '…'`，尾部带 `# __DSH_WSL_BASH_REC` | 不摘回显 → 模型看到自己的帧，红 | 【测】 |
| 5 | P2 内容 | 错误 | 回显被截断时也要认得出 | 管道下回显是**整行**：帧 688 字节，回显 689 字节（多一个 `\n`）；头部 `eval "$(printf %s '…'`，尾部 `# __DSH_WSL_BASH_REC` | 仓库注释记的 79 字节尾巴是 **pty** 形状，本机管道未复现 | 只按 79 字节尾巴匹配 → 管道下整行回显，红 | 【测】 |
| 6 | P3 名字字符 | 路径 | 命令里的路径不经二次解释 | base64 解码后交给 `eval`，路径字符不受影响 | 命令内 NUL 不可能（JS 字符串） | 命令里含反斜杠/引号 → 若被 shell 再解释，红 | 【测】 |
| 7 | P4 stdin | 上限 | stdin 走文件，不占管道 | 帧内 stdin 用 `mktemp` 落盘后重定向；`cat` 收到完整两行 | 上限仍是 32768（B1 的护栏） | stdin 若从管道读 → 会吃掉协议字节，红 | 【测】 |
| 8 | P4 stdin | 编码 | stdin 与命令同一编码策略 | 均 base64 | — | 非 ASCII stdin → 若乱码，红 | 【测】 |
| 9 | P6 时长 | 时序 | bootstrap 有界 | bootstrap **272–842 ms**（两次），状态记录 4614 字节 | 冷启动另计（B1 首次 3.5 s） | bootstrap 无超时 → 挂死即红 | 【测】 |
| 10 | P6 时长 | 退出 | 命令杀掉 shell 时仍能给出结果 | `exit 3` → 子进程退出码 **3**，**没有帧回来** | 只能靠进程退出码兜底 | 只等记录 → 永远等不到，红 | 【红】 |
| 11 | P7 并发 | 时序 | 两帧串行，不交错 | 连写两帧（第一帧未读）→ 两条记录都在，顺序正确，各 status 0，输出 `one` / `two` | 记录边界由 NUL 与 nonce 唯一 | 连写两帧 → 若记录被吞或错位，红 | 【测】 |
| 12 | P8 权限 | 错误 | 会话用户固定 | `--user root` 会话里 `id -un; id -u` → `root 0`；默认会话 → `ruler 1000`（B1 #18） | 用户由 argv 定，不由帧改 | 帧里的用户与 `-u` 不符即红 | 【测】 |
| 13 | P10 输出 | 编码 | 记录按字节定位，不按字符 | `printf 'a\0b'` → 3 字节，NUL 存活 | 记录头是 `\0TAG\0nonce\0` | 按字符数算偏移 → 红 | 【测】 |

## 5. B3 会话自带短命进程（探测/清理）

| # | 货形 | 条款 | 性质 | 契约 | 边界 | 必红样本 | 状态 |
|---|---|---|---|---|---|---|---|
| 1 | 脚本长度 | 分帧 | 脚本是**一个 argv 元素**，可含换行 | 含真 LF 的 argv 元素被完整保留：`[a\nb]` | 与 B1 #7 同一机制 | 脚本若被拆成多个参数，红 | 【测】 |
| 2 | 目录 | 路径 | 会话 cwd 不存在时具名失败 | 新的 `wsl.exe` 进程用不存在的 Windows cwd 启动 → **`spawn wsl.exe ENOENT`**（伪装成“可执行文件不存在”） | 报错文字与“没装 WSL”同形 | 给出不存在的 cwd → 若报错读起来像“wsl.exe 缺失”，红 | 【红】 |
| 3 | 时长 | 时序 | 探测/清理有界 | 探测脚本 813 字节单行，一次 314–412 ms，哨兵 `DSH_PROBE_DONE` 到位、3 行样本；清理脚本 298 ms | 远低于 2 s 的慢探针阈值 | 探测挂起即红 | 【测】 |
| 4 | 权限 | 错误 | 清理只杀带本会话 token 的进程 | 两个 `sleep 60`（一个带 `DSH_WSL_SESSION`、一个不带）→ `REAPED=1`，不带 token 的那个**存活**，存活者 environ 里 token 计数 0 | 按 `/proc/<pid>/environ` 里的 token 匹配，不按命令名 | 改按命令名杀 → 会杀掉用户自己的 `sleep`，红 | 【测】 |

## 6. B4 execFile 探测

| # | 货形 | 条款 | 性质 | 契约允许（测于） | 边界 | 必红样本 | 状态 |
|---|---|---|---|---|---|---|---|
| 1 | 时长 | 时序 | 超时必须可识别 | `timeout: 500` → **code 0**、`killed: true`、`SIGTERM`、564 ms | 只看 code 会当成成功 | 用 `error.code === 'ETIMEDOUT'` 判定 → 红（本机 code 是 0） | 【红】 |
| 2 | 输出量 | 上限 | 超 maxBuffer 必须报错 | `maxBuffer: 1024` + 400 kB → `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`，**只拿到 1024 字节** | 截断已发生 | 不检查该错误 → 静默丢字节，红 | 【测】 |
| 3 | 可执行名 | 错误 | 找不到可执行文件可识别 | `ENOENT`，5 ms | — | 把 ENOENT 当“命令失败” → 红 | 【测】 |
| 4 | 目录 | 路径 | cwd 可以是 UNC | `execFile(cwd: '\\wsl.localhost\Ubuntu\tmp')` → code 0，`ok` | 本机 Node 接受 | UNC cwd 被拒则红 | 【测】 |
| 5 | 环境 | 编码 | 继承宿主环境，跨界由 `WSLENV` 决定 | 同一 `execFile`：`WSLENV=FOO` → `[bar]`；`WSLENV=''` → `[]` | 与 B1 #20 同一规则 | 裸传可见即红 | 【测】 |

## 7. B5 发行版查询

| # | 货形 | 条款 | 性质 | 契约允许（测于） | 边界 | 必红样本 | 状态 |
|---|---|---|---|---|---|---|---|
| 1 | 输出编码 | 编码 | `wsl -l -q` 是 UTF-16LE | 48 字节，头 `55 00 62 00`（U\0b\0），195 ms | 结构判定（奇偶 NUL 规律） | 按 UTF-8 解码 → 得到 `U\0b\0u\0n\0t\0u\0`，红 | 【测】 |
| 2 | reg 输出 | 编码 | `reg.exe` 可能是 UTF-8，也可能是 UTF-16LE | 本机 147 字节，头 `0d 0a 48 4b`（**UTF-8**，带 CRLF） | **同一产品里两种编码** | 只按 UTF-16LE 解 → 红 | 【测】 |
| 3 | 不存在的发行版 | 退出 | 失败可识别 | `-d NoSuchDistro` → code **4294967295**、输出在 **stdout**（258 字节）、stderr 空、UTF-16LE | 错误不在 stderr | 只看 stderr → 红 | 【测】 |
| 4 | 时长 | 时序 | 查询有界 | 195 ms / 50 ms | — | 无超时即红 | 【测】 |
| 5 | PATH | 错误 | 裸名找不到时有绝对路径兜底 | PATH 清空、`SystemRoot` 仍在 → 仍然列出 `["Ubuntu","docker-desktop"]` | 兜底路径 `%SystemRoot%\System32\wsl.exe` | 无兜底时此处会报“WSL 未安装”，红 | 【测】 |

## 8. B6 UNC 文件共享

| # | 货形 | 条款 | 性质 | 契约允许（测于） | 边界 | 必红样本 | 状态 |
|---|---|---|---|---|---|---|---|
| 1 | 尾空格 | 路径 | 尾空格名字可读 | `trail .txt` → 读到 `S` | 保留尾空格 | 若被 trim，红 | 【测】 |
| 2 | 反斜杠 | 路径 | 含 `\` 的 Linux 名经 UNC **不可达** | 文件存在（`ls` 可见），UNC 读 → `ENOENT` | 无转义办法 | 试图“转义” `\` 去读它 → 永远 ENOENT | 【红】 |
| 3 | 换行 | 路径 | 含 `\n` 的名字**可**经 Node 读 | `multi\nline.txt` → 读到 `N` | 但要经 `cmd.exe` 就不可达 | 假设“换行名不可读” → 红 | 【测】 |
| 4 | 制表符 | 路径 | 含 `\t` 的名字可读 | `tab\there.txt` → `T` | — | — | 【测】 |
| 5 | 大小写 | 路径 | 文件名**区分**大小写，发行版名**不区分** | `PLAIN.TXT` → ENOENT；`\\wsl.localhost\UBUNTU\…` → 可读 | 两段两套规则 | 统一按 Windows 不区分大小写处理 → 红 | 【红】 |
| 6 | NUL | 路径 | NUL 名在我们这层被拒 | Node：`ERR_INVALID_ARG_VALUE`；POSIX：NUL 终止名字 | 拒在 fs 之前 | 直接把含 NUL 的路径交给 fs → 红 | 【测】 |
| 7 | 不存在 | 错误 | 不存在可识别 | `ENOENT` | — | 当成空文件 → 红 | 【测】 |

## 9. B7 DSH 服务（23 处 `ctx.get`，15 类服务）

不是「测」，是**静态审**：每一处都读一遍「服务缺席时会发生什么」。审法是 §17 的义务落点。

| # | 服务 | 位置 | 缺席时的行为 | 必红样本 | 状态 |
|---|---|---|---|---|---|
| 1 | `subprocess` | `index.ts:953` | 轮询 20 次后返回 `undefined`，由调用方决定 | 宿主不提供 → 若装载期崩，红 | 【审】 |
| 2 | `subprocess` | `wsl-bash-tool.ts:474` | 具名抛错（“no subprocess service”） | 同上 | 【审】 |
| 3 | `tools` | `wsl-bash-tool.ts:461`、`wsl-image-tool.ts:230`、`wsl-search.ts:984`、`wsl-terminal-tool.ts:256`、`wsl-jobs.ts:297` | 五处都是 `tools?.register === undefined` → 直接返回，不注册 | 无 `tools` → 若崩在注册，红 | 【审】 |
| 4 | `logger` | `wsl-bash-tool.ts:466` | `logging?.debug?.()` 可选调用 | 无 `logger` → 若丢调用，红 | 【审】 |
| 5 | `agentPresets` | `index.ts:1225` | 有则挂 effect，无则跳过 | 无 `agentPresets` → 若装载崩，红 | 【审】 |
| 6 | `skills` | `index.ts:1367` | `!== undefined && typeof registerProvider === 'function'` | 服务存在但形状不同 → 若崩，红 | 【审】 |
| 7 | `shellEnv` | `index.ts:1381`、`wsl-jobs.ts:238` | 有则注册 / `typeof shellEnv?.collect === 'function'` | 无 `shellEnv` → 若丢环境事实，红 | 【审】 |
| 8 | **`webServer`** | `index.ts:1418` | **没有缺席分支**：`ctx.get('webServer')` 不判空，紧接着 `webServer.register(...)` | 宿主不提供 `webServer` → 装载期抛错，红 | 【审·疑似 bug】 |
| 9 | `llm` | `wsl-image-tool.ts:183` | 具名抛错（模型路由解析不出） | 无 `llm` → 若给出空图，红 | 【审】 |
| 10 | `fs` | `wsl-image-tool.ts:307` | 具名抛错（“mounts no filesystem backend”） | 无 `fs` → 若读到空字节，红 | 【审】 |
| 11 | `attachments` | `wsl-image-tool.ts:309` | 具名抛错（“no attachment service”） | 无 `attachments` → 若返回裸路径，红 | 【审】 |
| 12 | `jobs` | `wsl-jobs.ts:225` | 具名抛错（指出要装哪两个包） | 无 `jobs` → 若静默不返回 job id，红 | 【审】 |
| 13 | `shell` | `wsl-jobs.ts:229` | 形状检查（`start`/`resolve` 是否函数）+ 具名抛错 | 有服务没方法 → 若崩在调用点，红 | 【审】 |
| 14 | `systemPrompt` | `wsl-search.ts:1201` | `!== undefined && typeof section === 'function'` | 无 `systemPrompt` → 若丢工具说明，红 | 【审】 |
| 15 | `terminals` | `wsl-terminal-tool.ts:260` | 形状检查 + 具名抛错 | 无 `terminals`（无 pty 世界）→ 若崩，红 | 【审】 |
| 16 | `sandboxPolicy` | `fs.ts:300`、`wsl-run-code-guard.ts:106` | `resolve` 存在才用 / `policy === undefined ? undefined : …` | 无 `sandboxPolicy` → 若误判可写，红 | 【审】 |

**结论：15 类里 14 类有缺席分支，1 类（`webServer`）没有。** 但 2026-12-10 的空宿主挂载把这条读得更准了：

- `inject = ['webServer']` **生效**：没有该服务时 Cordis 把 `apply` 整个**推迟**（实测 `applyRan=false`），插件根本不装载；
- 只有 loader 丢掉 module-level `inject` 时（`wsl-bash-tool.ts:90` 记录过这个坑），`apply` 才会跑到那条无分支的路径上（实测 `applyRan=true`）——本表的守卫覆盖的正是这一种。

所以它不是“无条件崩”，是“依赖 loader 行为的条件缺陷”。空宿主挂载（`applyRan=true`、600 ms、无抛错）同时说明另外 14 条缺席分支在**真 Cordis 上下文**里成立，而不只是读起来成立。

## 9.5 B8 宿主 HTTP 路由（`POST /wsl-workspace/api`）

客户端 → 宿主的那一面。body 读取器 `readBody` 是 `index.ts` 里一个自包含函数，探针直接把它从源文件里取出来跑（同 B3 的取法），所以测的是发布的那份文本。

| # | 货形 | 条款 | 性质 | 契约允许（测于 2026-12-09） | 边界 | 必红样本 | 状态 |
|---|---|---|---|---|---|---|---|
| 1 | body 大小 | 上限 | 1 MiB 允许，超一字节具名拒绝 | 恰好 1048576 字节 → 接受；1048577 → `request body is too large`（→ 400） | 上限 `MAX_BODY_BYTES = 1024 * 1024` | 发 1 MiB+1 → 若被接受，红 | 【测】 |
| 2 | body 编码 | 编码 | 上限按**字节**不按字符 | 349526 个 CJK 字符（1048629 字节）→ 拒绝 | 字符数低于上限、字节数超了 | 按字符数判 → 这批会放行，红 | 【测】 |
| 3 | body 分块 | 分帧 | 分块到达按整条流计数 | 1 MiB 拆两块 → 接受 | 计数跨 chunk 累加 | 按单块判 → 红 | 【测】 |
| 4 | body 形状 | 错误 | 只接受 JSON 对象 | 数组 / `null` → `must be a JSON object`；坏 JSON 与空体 → `Unexpected end of JSON input` | 三类各有具名句子 | 放行数组 → 红 | 【测】 |
| 5 | 方法 | 错误 | 只接受 POST | 真 handler 跑 GET → **405** `method not allowed` | — | GET 被当成查询执行 → 红 | 【测】 |
| 6 | 来源 | 错误 | 只答 loopback，两条判据都要过 | socket `10.0.0.7` → 403；`Host: evil.example.com` → 403；`Host: [::1]:3586` → 200 | 地址与 Host 分开判 | 去掉 Host 判据 → DNS rebinding 可打，红 | 【测】 |
| 7 | content-type | 错误 | `wslConnectionCheck` 要求 `application/json` | `text/plain` + `wslConnectionCheck` → **403** `application/json required` | 只对这一种 method 严 | 放宽到任意 content-type → 红 | 【测】 |
| 8 | 信封 | 编码 | `{ method, params }`；未知 method 交给 `dispatch` | `params` 为数组 → 400 `params must be an object`；`method:"nope"` 原样到达 `dispatch` | 未知名的拒绝属于 `dispatch`，不在这段 | 未知 method 静默成功 → 红 | 【测】 |

## 10. 已经红过的必红样本

| 必红样本 | 打红了哪条 | 读数 |
|---|---|---|
| `bash -c 'echo one\necho two\nexit 7'` | B1 #4——**打红的是一条原本要写的性质** | 两行都执行 →“禁止载荷含 LF”这条从草案带来的性质被推翻，已删（见 §19） |
| `--cd /nope` | B1 #12「目录不存在必须拦下」 | 退出 0、实际在 `/` |
| `--cd C:\nope` | B1 #13「目录错误可区分」 | 4294967295 + stdout UTF-16LE |
| `kill -9 $$` vs `exit 9` | B1 #15「信号与退出码可分」 | 同为 9，signal null |
| `exit 3` 送到持久 shell | B2 #10「杀 shell 也有结果」 | 无帧，只能靠进程退出码 |
| `trail .txt` / `back\slash.txt` | B6 #1 #2 | 可读 / 永远 ENOENT |
| `PLAIN.TXT` vs `UBUNTU` | B6 #5「大小写」 | 文件区分、发行版不区分 |
| `execFile(timeout:500)` 的 `code` | B4 #1「超时可识别」 | code 是 0，不是 ETIMEDOUT |
| 400 kB 帧 + 不读 stderr | B2 #4「回显是协议，读侧必须排空」 | 20 s 无应答（死锁）；同一帧读 stderr 时 267 kB/564 ms、1 MiB/2856 ms 都正常 |
| 不存在的 Windows cwd 启动新 `wsl.exe` | B3 #2「目录错误要具名」 | `spawn wsl.exe ENOENT`——读起来像“没装 WSL” |

## 11. 还没做实测的部分

| 部分 | 现状 |
|---|---|
| 取消（§20） | 2026-12-10 补测完：4 格实测，飞行中取消也测了 |
| B8 handler 侧（§9.5 5–8） | 用请求/响应替身驱动真 handler 文本，5–8 已从“审”变“测” |
| B7 装载期缺席分支 | 2026-12-10 空宿主挂载实测：`apply` 跑通、不抛错（14 条分支在真 Cordis 上下文里成立） |
| **B7 调用期分支**（形状检查、并发） | **仍只有静态审**：要真的调用那些工具，缺宿主 |

## 12. 这次实测的读数（原件在 `probes/*.out.txt`）

- 一次性 exec：argv **12 形**守恒（含 LF）；stdin 4 尺寸无截断；退出码折叠；`--cd` 两种坏法；超时 0 活口；两路并发互不串；杀一路不影响另一路；未读 stdin 与读走同量级。
- **一个伪读数及其更正**：第一次读到“256 kB 未读 stdin 花 3698 ms”，重跑 3 次是 320/317/309 ms —— 那是冷启动，不是成本。任何单次读数都要再跑一次才进表（本表已按此规则改过一次）。
- 持久 shell：bootstrap 272–842 ms / 状态 4614 B；帧 267 kB / 564–644 ms、**1 MiB / 2856 ms**；整行回显 689 B；多行命令 status 1；`exit 3` 无帧；连写两帧顺序正确；**不排空 stderr 时 400 kB 帧 20 s 死锁**。
- 权限：root→0、默认→1000、不存在→4294967295（错误在 stdout 的 UTF-16LE）；同一路径 root 可读、默认用户 `Permission denied`。
- 发现：`wsl -l -q` UTF-16LE、`reg.exe` UTF-8、不存在的发行版/用户的错误都在 stdout；PATH 清空后绝对路径兜底仍能列出发行版。
- 共享：尾空格/换行/制表符可读，`\` 不可达，文件名区分大小写、发行版名不区分。

## 13. 下一轮

1. 建取消夹具（`AbortSignal` 中途撤销），补「取消」这条未接入的维度；
2. 给 webServer 缺席分支补一个宿主桩测试（现在只有 tsc 通过，没有跑过）；
3. B8 的 handler 侧（loopback/405/JSON 类型）目前只有静态审，需要挂一个真 `http.Server` 才能跑。

## 14. 自查

| 判定 | 现状 | 结论 |
|---|---|---|
| 物质表无空格 | P1–P11 每维都写了取值区间与“为什么改变结果” | ✓ |
| 调用点表无空格 | B1–B8 都列了位置与触发；`src/` 里 7 个口岸各有 `// @boundary`（B8 待补） | ✓ |
| 模态表无空格 | 每格有性质；不适用处写 `none:`；未测处写理由 | ✓ |
| 每格可核 | 已测格有读数与“测于”；审过的写明“静态审” | ✓ |
| 每格有必红样本 | 每行都有；已证明能红的有 9 条（§10） | ✓ |

## 15. 等价类：抽样能推到哪

同结果的不再穷举；**真正的边界是“结果分叉的地方”，不是“数字变大的地方”**。

| 维 | 类 | 代表 | 类间边界 | 结论 |
|---|---|---|---|---|
| argv 名字字符 | 1 类：守恒 | `"a b"` | 空串（唯一特殊值） | 12 形同属一类，3 个代表就够 |
| 目录拼写 | 3 类落点 + 2 类坏法 | `/tmp`、`C:\`、UNC；`/nope`、`C:\nope` | 存在↔不存在；Linux 拼写↔盘符拼写 | 5 类全测 |
| stdin 尺寸 | 1 类：完整到达 | 32768 | 32768 是我们画的线，不是契约线 | 契约层只需 1 类 |
| 载荷内容 | 3 类：ASCII / 多字节 / 含 NUL | `echo`、`中`、`a\0b` | NUL 与 CJK 是两个分叉 | 分叉已测 |
| 退出 | 2 类：数字码 / 无回应 | `exit 9`；`exit 3` 杀 shell | `signal` 恒 `null`，没有第三类 | “折叠”本身就是边界 |
| 输出编码 | 2 类：UTF-8 / UTF-16LE | `reg.exe` / `wsl -l -q` | NUL 的奇偶与密度 | 边界在启发式阈值 |
| UNC 名字 | 2 类：可达 / 不可达 | `trail .txt` / `back\slash.txt` | 含 `\`，或大小写不符 | 已测 |
| 帧长 | 1 类，到 1 MiB | 267 kB、1 MiB | 不是长度，是**读端是否排空 stderr** | 边界在读端 |

## 16. 用户可达面（外层边界）

表外的空白无限，但**手能伸到的入口有限**：

| 入口 | 位置 | 覆盖它的口岸 |
|---|---|---|
| `bash` 工具 | `src/host/wsl-bash-tool.ts` | B1 / B2 |
| `wsl_terminal` 工具 | `wsl-terminal-tool.ts` | B7（`terminals`） |
| `grep` / `glob` | `wsl-search.ts` | B2 / B6 |
| `read_image` | `wsl-image-tool.ts` | B6 / B7 |
| `job_start` / `job_output` / `job_kill` | `wsl-jobs.ts` | B1 / B7 |
| `run_code` 守卫 | `wsl-run-code-guard.ts` | B7（`sandboxPolicy`） |
| `POST /wsl-workspace/api` | `index.ts:1418` | **B8**（本轮补上） |
| 客户端四个入口 | `src/client/*.ts` | B8（走同一条路由） |
| 宿主注入点五个 | `agentPresets` / `skills` / `shellEnv` / `subprocess` / `fs` | B7 |

## 17. 义务落点（点不红的时候怎么处置）

| 性质 | 落点 | 判定 |
|---|---|---|
| stdin 不截断、超限具名 | `shared/wsl-stdin.ts:26,33` `stdinRefusal` | 有 |
| 发行版名 / NUL 名拼不进 UNC | `shared/paths.ts:105` `joinUnc` | 有 |
| 服务缺席要具名 | 23 处 `ctx.get` 里 22 处 | 有 |
| `webServer` 缺席 | `index.ts:1419` | **本轮已修**；触发条件是 loader 丢掉 module-level `inject`（§9 实测） |
| 帧恰好一行 | `wsl-bash-protocol.ts:52`：Node 的 base64 字母表里没有 LF | 由**构造**保证，写不出必红样本 → 记 `none: 构造`；留一条变异测试（把编码换成 `base64 -w76`）备查 |
| stderr 必须被持续排空 | `wsl-bash-session.ts:405` 监听器 | 有 |
| 清理只杀带 token 的进程 | `wsl-bash-session.ts:965` | 有 |
| 未知编码要解对 | `shared/wsl.ts:146` `decodeWslOutput` | 有 |
| stdin 上限（一次性 exec 那条路） | `shell.ts:369` 处写明的**产品约束**：这条路径不设上限，大小由调用方负责 | 按约束处理（2026-12-10 决定），并写进注释 |
| `--cd` 目录存在性 | `shell.ts` `assertLinuxCwdExists`（仅 `loginShell: false` 那条路） | **本轮已修**（登录 shell 那条路本来就有 `cd … &&` 兜底；两条路现在都会响） |
| 取消与超时的归因 | `shell.ts:565-566` | 有，但对调用顺序敏感（见 §20 #4） |

**处置结果**：一条 bug（`webServer` 缺席）已修；一条性质（禁止含 LF）被证伪后**删掉**；一条（帧一行）判「由构造保证、无可红输入」，不设断言，只留变异测试。这就是「点不红」的三种归宿，一条都没留成空话。

## 18. 这一轮补上的

- **B3 四格**：探测脚本 813 字节单行、314–412 ms、哨兵到位；清理脚本 298 ms、`REAPED=1`、自带 token 的进程被杀、无 token 的存活；坏 cwd → `spawn wsl.exe ENOENT`（伪装成“可执行文件不存在”）。
- **B7**：23 处 `ctx.get` 静态审完，15 类服务里 14 类有缺席分支，`webServer` 没有。
- **B8**：新口岸。1 MiB 恰好接受、+1 字节拒绝；349526 个 CJK 字符（1048629 字节）被拒 → 上限按**字节**；分块到达按整条流计；数组 / `null` / 坏 JSON / 空体各自具名拒绝。
- **等价类**（§15）把「12 形 argv」这类浪费砍掉，把「stderr 是否排空」这类真正的边界留出来。

## 19. 这一轮动手改的、删的、判构造的

**改（bug）**：`src/index.ts:1419` 加 `if (webServer === undefined) return` —— 宿主不挂 web 路由时不再在装载期抛错。改前改后各跑一次 `tsc -p tsconfig.json --noEmit`，都是 exit 0（依赖用 junction 指向仓库根的 `node_modules`）。

**删（被证伪的性质）**：「禁止载荷含 LF」。`shell.ts:281` 把命令作为 `bash -c` 的**一个 argv 元素**传下去，多行是一个脚本、不是多次调用；草案里这条来自“base64 每 76 列换行”的另一种编码方案，发布代码用的是不折行的 base64，那条约束在这里不存在。

**判构造（写不出必红样本）**：帧恰好一行。行由 base64（字母表无 LF）加固定文本拼成，除非 Node 改掉 `toString('base64')` 的行为，否则红不了。记 `none: 由构造保证`，只留一条变异测试备查。

**环境事故（如实记）**：2026-12-09 22:20 起 WSL 拒绝启动（`CreateVm/HCS/ERROR_NO_SYSTEM_RESOURCES`），`session-internals` 的重跑失败。**2026-12-10 上午 WSL 恢复后已复验**：探测 812 B / 365 ms / 3 行样本 / 哨兵到位；清理 `REAPED=1`、无 token 者存活；坏 cwd 仍是 `spawn wsl.exe ENOENT`。失败产物已删除，成功读数在 `probes/session-internals.out.txt`。

## 20. 取消（`AbortSignal`）：夹具已建

夹具 `probes/cancel.mjs` 分两层：第一层只碰 `@deepseek-ai/dsh-timeout`（产品真正 import 的那个包），第二层要 WSL。第一层已跑，第二层在 WSL 起不来时**报 skipped，不报 pass**。

| # | 货形 | 条款 | 性质 | 读数（测于 2026-12-09，0.2.2-rc.5） | 边界 | 必红样本 | 状态 |
|---|---|---|---|---|---|---|---|
| 1 | 纯超时 | 时序 | 超时以 `TimeoutReason` 结束，code 可辨 | `reason=TimeoutReason`、`code=WSL_BASH_TIMEOUT`；换别的 code 认不出 | 60 ms 与 120 ms 都如期 | 用普通 `Error` 判超时 → 红 | 【测】 |
| 2 | 调用方取消 | 错误 | 取消不带超时码 → 归类为 `aborted` | reason 是调用方给的 `Error`，`timeoutOf` 认不出 | 同步生效 | 把取消记成 `timedOut` → 红 | 【测】 |
| 3 | 上游已取消 | 时序 | 建 deadline 时即已 aborted，不等超时 | `immediate=true`、0 ms | 时长不参与 | 等满 `timeoutMs` 才返回 → 红 | 【测】 |
| 4 | 超时后取消 | 错误 | 归因取决于 `.signal` 首次被读的时刻 | 同一进程两种形态各测一次：**先读**（spawn 前）→ `TimeoutReason`、`timedOut=true`；**后读**（取消之后才读）→ 调用方 reason、`timedOut=false` | 条件已定位：首次读在 abort 前还是后 | 延迟读 `.signal` → 归因翻转（已复现） | 【测】 |
| 5 | 飞行中取消 | 时序 | 杀掉后不留前台残留，已产生的输出保留 | 运行到 800 ms 时 SIGKILL → 退出 `SIGKILL`、stdout 保留 `before`、`ps` 里 0 个 `sleep` | 前台子进程随客户端死 | 有残留或丢输出 → 红 | 【测】 |

**#4 的机制**：`.signal` 第一次被读时才把上游信号与超时信号合成；若那一刻上游已经 abort，合成结果带着调用方的 reason，库自己的定时器再响也改不回来。产品在 spawn 时立刻读（`shell.ts:442`），所以**产品路径不受影响**；但任何“先建 deadline、晚点才用 signal”的调用方，都会把超时记成取消。两个变体都留在 `probes/cancel.mjs` 里，可复现。

## 21. 2026-12-10：收尾这一轮

1. **`--cd` 守卫**（`shell.ts` 新增 `assertLinuxCwdExists`）：只加在 `loginShell: false` 那条路上，因为默认的 `-lc` 路径本来就有 `cd '…' &&` 兜底。判定是单边的——只有确定 `ENOENT` 才拒，分享不可达等其它错误一律放行，免得把“9P 慢”误报成“工作区不存在”。改后 `tsc --noEmit` exit 0。
2. **stdin 按产品约束处理**：一次性 exec 不设上限，理由与责任写进 `shell.ts` 的 stdio 注释；`bash` 工具那条路的 32768 保留（它承载在帧里）。
3. **B3 复验**：WSL 恢复后重跑，读数与 12-09 一致（812 B / 365 ms / 3 行 / `REAPED=1` / 无 token 者存活）。
4. **取消飞行中**：800 ms 处 SIGKILL → 退出信号 `SIGKILL`、stdout 保留 `before`、0 个残留 `sleep`。
5. **B8 handler 侧**：把 `isLoopback`/`isLoopbackHost`/`json`/`readBody` 与 handler 文本从 `index.ts` 取出，用 Node 的 `stripTypeScriptTypes` 去类型后挂在请求/响应替身上跑：GET→405、非 loopback→403、`Host` 重绑定→403、`[::1]`→200、错 content-type→403、`params` 非对象→400、`method:"nope"` 原样到达 `dispatch`。
6. **cwd 守卫的集成实测**（`probes/integration.mjs`）：用 `loginShell: false` 建真 executor，把 subprocess 服务换成一个“一被 spawn 就抛 MARKER”的桩 —— 缺目录 → `refused`（spawn 没到）；存在的目录 → `spawn reached`；`loginShell: true` → 不检查（有 `cd` 兜底）。成本：分享已暖时首次 562 ms、稳定 1–2 ms；同步版首次曾量到 **10.3 s**（WSL 冷启动），这正是把守卫改成 async 的原因。
7. **空宿主挂载**（同一探针）：`ctx.plugin(...)` 在没有任何服务的真 Cordis 上下文里跑通，`applyRan=true`、不抛错；`inject` 生效时 `applyRan=false`（Cordis 推迟 apply）——把 §9 那条“疑似 bug”修正成“取决于 loader 是否保留 module-level `inject`”。

## 22. 链路覆盖（十条，按入口）

| # | 链路 | 状态 | 这一轮的读数 |
|---|---|---|---|
| 1 | `bash` → 持久 shell | **实测** | 帧、回显、stdin、退出、1 MiB、死锁边界（§3–§5、§20） |
| 2 | 后台 jobs | **实测（桩）** | 请求带 `onExpiry:'none'`、workdir 取自 session、`dshEnv` 透传、两条 output 源；`cancel()` 真的 kill；缺 jobs/shell 各有具名句子；预取消 → `AbortError` |
| 3 | `grep` / `glob` | **实测** | 真工具跑真脚本：文件名含换行仍是**一条**记录；坏正则 → `SearchError` 带 grep 原话；预取消 → “cancelled or timed out”；目录不存在 → 退出码 2 的分类 |
| 4 | `read_image` | **实测（桩）** | 字节上限 = `min(maxImageBytes, maxMessageImageBytes)` = 2 000 000；顺序是「服务 → MIME 白名单 → 路由能力 → resolve/stat/readBytes → 嗅探 → saveImage」；缺 fs / 缺 attachments 各有具名拒绝 |
| 5 | `wsl_terminal` | **实测（桩）** | `open` → `spawn(owner,{type:'wsl',cwd})`；`list` 空 → 提示；`send` 无会话会自己开一个；缺 terminals / 缺 owner 各有具名拒绝 |
| 6 | 宿主 shell | **实测** | 同 #1 的 spawn 层 + cwd 守卫（§21 #6） |
| 7 | 宿主 `fs` | **实测** | `WslFileSystem` 可构造；`resolve('a.txt')` → `/tmp/dsh-boundary-fs/a.txt`、`stat` 报 file / 9 字节、`readBytes` 读回 `hello fs`；不存在 → `stat` 返回 `undefined`（不抛）；`resolve('../../etc/hostname')` → `/etc/hostname`——**resolve 本身不做沙箱**，读边界由谁管不在这份文件里 |
| 8 | 客户端 → 路由 | **实测** | 挂真 handler + 真 `dispatch`：`describe` 返回完整 method 表；`check` 的存在/不存在/坏 distro/相对路径四种信封；`wslConnectionCheck` → connected；`listDir` 返回条目；未知 method → `unknown method "nope"`（11 个里已跑 7 个） |
| 9 | `run_code` 守卫 | **实测** | 9P 两种拼写 true、SMB/盘符 false；`workspace-write` + 9P 拒；`read-only`、盘符、别的工具都放行 |
| 10 | 装载 / 变体材料化 | **实测（两条底部都跑）** | 声明型宿主：`register({id:"wsl-standard", plugins:[2 rows]})`、不落盘、route 报 `state:"ok" produced:1 sources:1 failed:0`（坏 roster 条目被过滤掉）；目录型宿主：写入 `$DSH_HOME/.agent-presets/wsl-standard/agent.cordis.yml`，首段就是 WSL world 注释 |

**探针**：`chain2-jobs.mjs`、`chain3-9.mjs`、`chain4-5.mjs`；读数在同名 `.out.txt`。

## 23. L2 组合锁（2026-12-10）

单格测不出来的，只有把它们叠在一起才会现形。

| 组合 | 读数 | 结论 |
|---|---|---|
| A. 帧 × 取消：一帧在飞行中被杀，再开新会话 | 新会话 bootstrap `status 0`、`echo recovered` 正常 | 被杀的那一帧不会污染下一个会话 |
| B. stdin × 取消：带 stdin 的帧在命令执行中被杀 | 修复前 `/tmp` 文件 **15 → 16**；修复后：文件在命令执行时存在（1 个、`-rw-------`），`dispose()` 之后 **0** | 已修：临时文件名由 nonce 推导，会话杀 shell 时按名清理（§25） |
| C. 帧 × 帧 × 杀：两帧在飞行中，客户端被杀 | `sleep` 残留 **0** | 前台子进程随客户端一起走，两帧也不例外 |
| D. 路由 × body：非 loopback + 2 MiB body | **403** | loopback 判据先于 body 读取，超限请求不会先被读进来 |
| E. 超时 × 取消：同一 tick 内两者都到 | `reason=Error`、`timedOut=false`、`abortedFlag=true` | 谁先到由事件循环顺序定，**输的那一方完全不可见**（与 §20 #4 同一机制的另一面） |
| F. stdin × 超时：带 stdin 的帧超时被杀 | 修复后 `/tmp` 计数 0 → 0，`timedOut=true` | 超时不等同于杀 shell：帧自己的 `rm -f` 仍跑完，不泄漏 |

**B 是这一轮唯一的真问题**：L1 里“stdin 走临时文件”和“取消不留残留”各自都是绿的，叠起来就漏一个文件。修法有两种——会话自己记住 `mktemp` 路径、杀进程时删；或者把 stdin 改成不需要落盘的方式。前者要改帧协议之外的清理路径，后者要改协议，都得单独决定。

## 24. 落点审计：义务都接上了吗

对着 §17 和 §23 的每一条性质，找它在代码里的执行点。

| 性质 | 落点 | 接上了吗 |
|---|---|---|
| stdin 上限（bash 工具） | `shared/wsl-stdin.ts:26,33` | ✅ |
| stdin 上限（一次性 exec） | 产品约束，注释在 `shell.ts` stdio 处 | ✅（按决策） |
| 帧内 stdin 临时文件 | `wsl-bash-protocol.ts` 确定性路径 + `wsl-bash-session.ts` 的 `removeStagedStdin` | ✅ **已修（§25 实测）** |
| 帧恰好一行 | `encodeFrame` 出口断言（`line.slice(0,-1)` 不含 LF） | ✅ 有断言（仍由 base64 保证，断言防未来改动） |
| stderr 必须排空 | `wsl-bash-session.ts:405` 监听 | ✅ |
| 清理只杀带 token 的进程 | `wsl-bash-session.ts:965` | ✅ |
| `--cd` 目录存在（裸 `-c`） | `shell.ts` `assertLinuxCwdExists` | ✅ |
| `--cd` 目录存在（后台 `start()`） | `WslShellExecutor.checkWorkdir` + `wsl-jobs.ts` 在 `shell.start()` 前 await 它 | ✅ **已修（§25 末段）** |
| 取消/超时归因 | `shell.ts:565-566` | ✅（但对首次读 `.signal` 的时机敏感，§20 #4） |
| 服务缺席具名 | 23 处 `ctx.get` 里 22 处 + `webServer` 已修 | ✅ |
| 发行版名 / NUL 拼不进 UNC | `shared/paths.ts:105` | ✅ |
| 未知编码解对 | `shared/wsl.ts:146` | ✅ |
| 路由只答 loopback | `index.ts:1424`（先于 body） | ✅（§23 D 证实顺序） |
| 路由 body 上限 1 MiB 按字节 | `index.ts:152,215` | ✅ |
| 图像字节上限 = min(两个配置) | `wsl-image-tool.ts:331` | ✅ |
| grep 取消 | `wsl-search.ts:890` `signal` + `SIGKILL` | ✅（§22 #3） |
| 后台 job 不设超时 | `wsl-jobs.ts:251` `onExpiry:'none'` | ✅ |

**16 条全部接上。** 上一轮开着的三条：临时文件已修、帧一行已加断言、后台 `start()` 的 cwd 由 `checkWorkdir` 加 jobs 工具在起 job 前 await 兜住（同步 API 不动）。

## 25. 修掉 §23 B：确定性 stdin 路径 + 杀进程时清理

**改法**：帧内的 stdin 文件名从 `mktemp` 换成由 nonce 推导的 `/tmp/dsh-stdin-<nonce>`；`encodeFrame` 把它作为 `CommandFrame.stdinPath` 交出来；会话在发帧时记进 `pendingStdinPaths`，正常结算（读到完成记录）时删掉，`kill()` 时对剩下的一次性 `rm -f`。

**两个细节**：

- **权限**：`mktemp` 给的是 0600，确定性路径按默认 umask 会变 0644。setup 改成 `(umask 077; printf … > '<path>')`——子 shell 的 umask 不污染会话；
- **等待**：清理是 `Promise.race([handle.done, graceMs])`，不是纯 fire-and-forget。`dispose()` 应该意味着“清完了，或者给了和 seam 一样的宽限”，而不是“启动了一个东西”。

**验证**（`probes/L2-stdin-cleanup.mjs`，驱动真 `WslBashSession`，subprocess 适配器真实 spawn）：

| 用例 | 读数 |
|---|---|
| 正常 stdin 调用 | stdout `hello-normal`，`/tmp` 计数 0 → 0 |
| 带 stdin 的帧在 `cat; sleep 12` 中途被杀 | 执行中 1 个、`-rw-------`；`dispose()` 后 **0**；`leaked:false` |
| 断言 | `tsc --noEmit` exit 0（改前改后各一次） |

**顺带补上的断言**：`encodeFrame` 出口检查 `line.slice(0,-1)` 不含 LF——这行本来是“由构造保证、无断言”，现在有断言兜未来改动。

**最后一条落点（后台 `start()` 的 cwd）**：`start()` 仍然同步；新增 `WslShellExecutor.checkWorkdir(workdir, dshEnv)`，`startBackgroundJob` 改成 async，在 `shell.start()` 之前 `await` 它（服务上没有这个方法时跳过，向后兼容）。实测：缺目录 → 抛具名句子、`jobsCreated:0`；存在目录 → 放行；对真 executor 直接调 `checkWorkdir('/tmp')` 通过、`checkWorkdir('/dsh-boundary-missing-9c1f')` 抛。

## 26. 回归锁：探针不再只打印

之前的 21 个探针只打印读数，**一条都不会失败**——那是体检报告，不是机器。现在：

- `probes/checks.mjs`：每个探针的每条读数该是什么，写成断言（精确值 / 正则 / 范围 / 必须存在）；
- `probes/run-all.mjs`：一条命令跑完，逐条判定，**红一条就 exit 1**；
- `probes/contract.json`：记录判定时的契约版本（`wsl --version` 第一行 + 内核 + node）。下次跑若版本变了，先打一行 `WARN contract drift`，提醒“所有在旧契约下测的格要重读”。

**规模**：15 个探针、**87 条断言**、全跑 **37 秒**、15/15 绿。

```
node probes/run-all.mjs            # 全跑
node probes/run-all.mjs --only=chain2
node probes/run-all.mjs --from-files   # 只判已录读数，不重跑
```

**锁真的会咬人吗——变异测试**：

| 拔掉的东西 | 结果 |
|---|---|
| `guardCwd` 里的 cwd 检查 | `integration` 红：`guard-missing.outcome: expected "refused", got "spawn reached"` ✅ |
| `kill()` 里的 `removeStagedStdin` | `L2-stdin-cleanup` 红：`killed-stdin.leaked: expected false, got true` ✅ |
| `webServer` 的缺席守卫 | **仍然绿** ❌ —— 失败发生在 `ctx.effect` 的回调里，被 Cordis 兜住，探针看不见 |

最后一条是**已知弱锁**：`webServer` 那条守卫目前没有能咬住它的断言。要么给 mount 探针加一个“effect 里不许有错”的观测，要么承认它只有代码审。记在这里，不装作它已锁上。

## 27. L3：真宿主、真路由、真发行版

`probes/L3-host.mjs` 打的是**正在运行的那个宿主**（127.0.0.1:3586）——它的 webServer、它挂的那份插件、它下面的 `wsl.exe`，没有桩。

| 读数 | 值 |
|---|---|
| 宿主 | `ok:true`，插件 appliedAt `2026-12-10T00:55` |
| `describe` | **版本 0.7.12、10 个 method** |
| `variantStatus` | `state:ok`，**produced 4 / sources 4** |
| roster | `wsl-standard`、`wsl-ptc`、`wsl-minimal`、`wsl-cordis` 四条都在 |
| `listDistros` | 含 Ubuntu |
| `check` | `/tmp` → exists true；`/dsh-boundary-absent-9c1f` → false |
| `listDir` | `/tmp` → 182 条 |
| sessions 门 | 403 `disabled` |

**它抓到了一件 L1/L2 抓不到的事**：部署的是 **0.7.12**，而本分支是 **0.7.13**；本分支新加的 `wslConnectionCheck` 在部署上返回 `unknown method`。也就是说——**真机跑的永远不是你的分支，除非你部署它**。这条必须写在最显眼的地方，否则“L3 绿了”会被读成“我的改动没问题”。

**工具级 L3（`probes/L3-tools.mjs`）**：backroom 的门和测试桥默认打开后，`dispatchTool` 走的是宿主自己的 `tools.execute`——也就是模型工具调用同一条路：\n\n| 读数 | 值 |\n|---|---|\n| createSession | `wsl-standard`，cwd `//wsl.localhost/Ubuntu/home/ruler`（复用已有会话，避免 3 枚/小时的名额） |\n| `bash` `pwd; uname -s` | `/mnt/d/MyProject/dsh-wsl-workspace` + `Linux`——真的在发行版里 |\n| 持久 shell | 上一发 `export L3_MARK`，下一发 `echo` 回 `l3-ok` |\n| stdin | `cat` 收到 `hello-l3` |\n| 取消（signalMs 1500） | `ok:false` + `TIMEOUT operation exceeded 1500ms` |\n| `grep` | 真 WSL grep 回 `root` 命中 |\n| `wsl_terminal` / `read_image` | `TOOL_NOT_ALLOWED`——桥的白名单只有 `terminal`，而 WSL 世界里工具叫 `wsl_terminal` |\n\n**桥的三个坑**（都实测过）：请求体是 `{op, params:{...}}`（参数不在顶层，放顶层会回 `CWD_INVALID`）；`bash` 工具要求 `description`，缺了就 `INVALID_ARGS`；建会话 3 枚/小时，探针先读 owned 账本复用，拿不到才新建，429 就具名跳过。\n\n**仍然没覆盖**：无——`wsl_terminal` 与 `read_image` 已由 §27.1 的会话路径覆盖。桥的白名单仍只认 `terminal`，但那不再是缺口。

### 27.1 最后两个工具：会话 + 真模型（`probes/L3-session-tools.mjs`）

桥的白名单放不出 `wsl_terminal`/`read_image`，所以走用户真正走的那条：建一个 `wsl-standard` 会话，发一条 prompt，**从模型之外验证副作用**。

| 读数 | 值 |
|---|---|
| prompt | `ended:true`、`assistantResponded:true`、13.1 s |
| `wsl_terminal` | 模型打字进终端 → 发行版里出现 `/tmp/l3-terminal-marker`，内容 `l3-terminal-ok` |
| `read_image` | 2×2 PNG → 模型把答案写进 `/tmp/l3-image-answer.txt`，内容 **`2x2`** |

验证是外部证据优先：marker 只有真被终端敲进去才会出现；图片尺寸只有真读过图才写得对。模型自己的话只当旁证（这条路线拿不到回复正文，只给字符数）。

**成本控制**（这一轮踩出来的）：桥的建会话是 3 枚/小时、prompt 预算是 60k token/进程——第一版探针每次跑都新建会话、每次都发 prompt，几轮就把两个额度烧光，逼出两次没必要的宿主重启。现在：两个 L3 探针共用一个记在 `probes/.l3-session.json` 的会话；会话探针把「这一代宿主已经证明过」记在 `probes/.l3-proof.json`，同一代宿主重跑只复核文件、不再花 token（846 ms）。

## 28. 失败分三类 + 前置探针

以前红了只能靠人判断“是我们的 bug 还是机器不对”。现在：

- `probes/preconditions.mjs` 先跑四条 `P-`：`P-WSL-UP`、`P-UNC`、`P-GNU-GREP`、`P-HOST-UP`；
- 依赖它们的探针在建表时声明 `REQUIRES`，前置不成立就**具名跳过**，不是记红；
- **退出码三分**：`0` 全绿 / `1` 我们的锁红了 / `2` 机器或契约变了（前置失败或 `wsl --version` 漂移），并打印分类句。

**顺带把那条弱锁修好了**：`webServer` 缺席分支加了一行 `console.warn`。原来“有不守卫”和“没有守卫”在探针看来一模一样，因为 Cordis 把 effect 回调里的抛错吞掉了；现在这条分支有可观测的痕迹，`integration` 断言 `warns:1`。变异测试：删掉守卫 → `mount-inject-dropped.warns: expected 1, got 0`，红。

## 29. L2 扩到「出事之后」

L2 原来只问「叠在一起时会不会坏」，这一轮补了三个**恢复类**组合（`probes/L2-extended.mjs`）：

| 组合 | 读数 |
|---|---|
| 取消一个在飞的帧 → 复用同一会话 | `aborted:true`，下一发 `echo after-cancel` → `after-cancel`、exit 0 |
| 超时（800 ms）→ 复用同一会话 | `timedOut:true`，下一发 `echo after-timeout` → `after-timeout` |
| 两个会话各自带 stdin 并发 | 各自拿到 `session-A` / `session-B`；`dsh-stdin-*` 计数 0 → 0 → 0 |

第三条顺带证明了确定性路径没有串号：两个会话的 nonce 不同，文件不同，各自被自己的 `rm -f` 清掉。

**当前锁的总量**：18 个探针运行、**107 条断言**、全跑 **46.5 秒**、18/18 绿。

---

## 30. 输入域：P1–P11 的每一维都有三行读数（2026-12-10）

§3–§8 是**抽样**：每个口岸挑几个代表。这一节把 P1–P11 改成**输入域**：列出边界，测左侧、边界、右侧；测不出两侧的格写 `none: 理由`。探针是 `probes/domains.mjs`（22 条读数，18 条进锁，2 条 `none`），套内 **44.4 秒**，单独三遍 48.4–51.6 秒。

| 维 | 边界 | 左侧 | 边界 | 右侧 | 状态 |
|---|---|---|---|---|---|
| P1 | B1 命令长度 | 32725 B → 接受 | **32726 B → `spawn ENAMETOOLONG`** | 65536 B → 同错 | 【测·更正】 |
| P1 | B1 stdin | 1 MiB → 完整到达 | 262144 → 完整 | 找不到失败侧 | 【测】`none: 无上限` |
| P1 | B2 帧长 | 262144 B 命令 / 350204 B 帧 | 1048576 / 1398780 B | 1048577 / 1398780 B | 【测】 |
| P2 | argv 内容 | 10 形全守恒（含 LF/CR/BOM） | 空串守恒 | NUL → `ERR_INVALID_ARG_VALUE`；128k 单参数 → `ENAMETOOLONG` | 【测】 |
| P2 | 帧内容 | 9 形全守恒 | — | **BOM 开头 → status 127 `Command '﻿printf' not found`** | 【测·分叉】 |
| P2 | 帧内 NUL | NUL 不进（JS 字符串可含，协议 base64 带得走） | `printf 'a\0b'` → stdout `ab`，**NUL 丢** | — | 【测】 |
| P3 | argv 名字 | 9 形全守恒（空格/空串/尾反斜杠/制表/LF/CR/#/尾空格/大小写） | 空串 | NUL 被 Node 拒 | 【测】 |
| P3 | UNC 名字 | 空格/制表/LF/CR/#/尾空格可读 | 尾反斜杠 → `ENOENT`；大小写不符 → `ENOENT`；空名 → `EISDIR` | NUL → `joinUnc` 先拒 + Node `ERR_INVALID_ARG_VALUE` | 【测】 |
| P4 | B1 stdin | 无 / 空 | 32768 / 32769 全到达 | 262144 全到达 | 【测·更正】 |
| P4 | B2 帧 stdin | 无 / 空 | 32768 / **32769 全到达** | 262144 全到达 | 【测·更正】 |
| P5 | 目录拼写 | `/tmp`→`/tmp`；`C:\Windows`→`/mnt/c/Windows`；UNC→`/tmp`；`/tmp/`→`/tmp` | `/nope`：guard 判不存在，但裸 `wsl.exe` 仍 **exit 0 落到 /** | `C:\nope` → **4294967295**；相对 `.`/`sub` → `plan()` 拒（`WSL_E_INVALIDARG`） | 【测·分叉】 |
| P6 | 时长档位 | 0 ms → 本探针自建 timer 也杀（54–86 ms）；**execFile 路径的 0 = 不设超时**（§31） | 800 ms → killed（851/866 ms） | 2000 ms → killed（2065/2097 ms） | 【测·分叉】 |
| P6 | 取消 | 200 ms abort → killed、SIGKILL | 0 live survivor | 残留 0 | 【测】 |
| P7 | 并发 | 1 路 | 2 路 | 3 路，各自输出、无串帧 | 【测】 |
| P7 | 两会话 | A 只读 A | B 只读 B | 3 路 exec 与两会话混合，无 crossTalk | 【测】 |
| P8 | 权限 | 默认 `ruler 1000` | root `root 0` | 不存在用户 → 4294967295、错误在 **stdout 的 UTF-16LE** | 【测】 |
| P9 | 环境 | 裸传不可见 `<unset><unset><unset>` | `WSLENV=FOO` → `<bar><unset><unset>` | `BAR/p` → `<unset></mnt/c/Temp><unset>` | 【测】 |
| P10 | 解码 | UTF-8 / CJK 正确 | 无 BOM UTF-16LE 正确 | UTF-8 `a\0b` **已修**：3 字节奇数长度按 UTF-8 解、NUL 保留；`a\0b\0`（4 字节）仍与 UTF-16LE 不可区分；UTF-16LE CJK 无 BOM 仍乱码 | 【测·已修一半】 |
| P10 | 真输出 | `wsl -l -q` UTF-16LE 无 BOM | `reg.exe` UTF-8 + CRLF | 同一函数两种编码都要解对 | 【测】 |
| P11 | 产品 `wsl_terminal` | 需要宿主 `terminals` 服务 + node-pty + owner | — | 探针进程没有这些 | 【未测】`none: 缺宿主服务` |
| P11 | `wrapForTty` 有/无 pty | 无 pty：`not a tty`、LF、无回显 | 有 pty：`/dev/pts/7`、`24 80`、CRLF、回显 | 行编辑**没有发生**：`^H` 原样回显 | 【测·分叉】 |

**这一节推翻的三条旧结论**（都写在 §3/§4 的“契约”列里，现在更正）：

1. **B1 不是“不设上限”**：`shell.ts` 不设，但 Windows `CreateProcess` 设。实测边界在一帧 **32726 字符**（`ENAMETOOLONG`），32725 通过。§3 #1 的“262144 字节全部完整到达”只对**stdin**成立，对**命令 argv** 不成立。
2. **帧内 stdin 的 32768 上限不存在**：32769 和 262144 都完整到达。32768 是 `bash` 工具自己画的护栏，不是帧协议的上限。
3. **“超时 0”在两条路径上不是一个意思**：`execFile` 的 `timeout: 0` 被 Node 读成“不设超时”（§31 的 `timeout:0ms` 跑满 1.4 s、`killed:false`）；域探针自己装的 timer 则把 0 当“到期”，54–86 ms 就 SIGKILL。另：1/5/50/100 ms 档在 `execFile` 路径上连 `wsl.exe` 都没启动完，100–200 ms 在负载下翻转，200 ms 起稳定真杀；`elapsed ≈ timeout + 开销` 只在 200 ms 以上近似成立（域探针斜率 0.265、截距 123 ms；等价类探针重负载下见过斜率 0.43）。

**P11 的 `none` 是真缺口，不是“通过”**：产品 pty 路径需要 `ctx.terminals`、`node-pty`、relay 解释器和 owner agent，四样都不在探针进程里。目前只能测 `wrapForTty` 这一层（它证明 pty 只解决“有没有终端”，不解决行编辑），产品 `wsl_terminal` 仍由 §27.1 的真会话覆盖。

## 31. 等价类的前提，逐条反证（2026-12-10）

§15 的 8 条外推里有 4 条是“看起来一样所以只测一个”。`probes/equivalence.mjs` 给每条写出**前提**，再造**能推翻前提的输入**。结论：**4 条前提全部被推翻**，所以没有一条可以原样保留；拆类如下。

| # | 原等价类 | 前提 | 反证输入 | 结论 / 拆成几类 |
|---|---|---|---|---|
| 1 | argv 名字字符 1 类 | “一个 argv 元素 = 对端一个元素，任意字符都守恒” | `a\0b`；32750 B 单参数；131072 B | **破**：NUL 在 spawn 前拒（`ERR_INVALID_ARG_VALUE`），单参数在 32725/32726 处分叉（`ENAMETOOLONG`）。拆 3 类：**安全字符**（18 形守恒）/ **NUL**（Node 层拒）/ **超长**（Windows 层拒） |
| 2 | 超时线性 | “elapsed ≈ timeout + 固定开销；0/小/大超时同形” | timeout=0/1/5/50/100/200/800/2000 | **破**：0 = 不设超时；<200 ms 命令根本没启动；斜率 0.265、截距 123 ms。拆 3 类：**未启动**（<200）/ **正常杀**（200–800）/ **长杀**（>800），且 `killed` 不是“超时”的同义词 |
| 3 | 编码按 NUL 奇偶 | “NUL 的奇偶/密度足以判定 UTF-16LE” | UTF-8 `a\0b`（3 字节，1 个 NUL，density 0.333） | **破，已修一半**：旧 guard 把它判成 UTF-16LE，解 `a` 丢 `b`；现在要求“偶数长度 + 奇位 NUL”，3 字节按 UTF-8 解、NUL 保留。仍不可区分：`a\0b\0`（4 字节，恰好像 UTF-16LE “ab”）与无 BOM 纯 CJK（密度 0）。拆 3 类：**BOM** / **高密度且偶数长度** / **零散或奇数长度** |
| 4 | 目录三种落点 | “落点由 wsl.exe 决定，三种拼写只是三种入口” | `--cd .`、`--cd sub`、`~`、`/nope` vs `C:\nope` | **破**：相对拼写没有落点（`WSL_E_INVALIDARG`）；`~` 多出 `/home/ruler` 这个未列出的落点；`/nope` 静默落 `/`（exit 0）而 `C:\nope` 硬错。拆 5 类：**存在-Linux** / **存在-盘符** / **存在-UNC** / **不存在-Linux（静默回落）** / **不存在-盘符（硬错）** + **相对（拒绝）** + **`~`（展开）** |

**前提成立的部分固化成前置**（`probes/preconditions.mjs` 新增）：

- `P-ARGV-LIMIT`：32700 B 的单参数仍能 spawn —— 这是“32725 通过”的基线，运行时变了就先报 exit 2，而不是把边界漂移记成代码红。
- `P-DECODE-NOBOM`：无 BOM 的 UTF-16LE 必须解成 `Ubuntu` —— 编码探针和 §7 的发行版发现都站在这条上。

**没有“看起来一样所以只测一个”了**：四条要么拆成多类并各自有读数，要么前提本身就是错的（0 ms 不是超时、相对路径没有落点）。§15 的旧表保留为“曾经的外推”，本节的表是它的判决书。

## 32. L3 补完：真客户端、skills、preset 正文、版本

### 32.1 客户端：beforeinput 事件链 + 侧栏/对话框/错误条

`probes/client-surface.mjs` 把**已提交的** `lib/client.js` 挂进 jsdom（真实 React 19.3.1，复用 `tests/client-dom.test.mjs` 的 host-entry 契约），一行一个读数，9 条锁：

| 链路 | 读数 | 结论 |
|---|---|---|
| 宽侧栏触发器 | `text: "WWSL工作区"`、`accessible_name: "添加 WSL 工作区…"` | 宽形态有字，不是孤零零的 W（#96 宽半） |
| 折叠 rail | `text: "W"`、`accessible_name: "添加 WSL 工作区…"` | rail 仍保留 W，但语义由 aria-label 承载；**这与 #96 的历史形态不同**，锁的是“有可访问名”而不是“没有 W” |
| 打开对话框 | `role: "dialog"`、标题 `添加 WSL 工作区`、按钮 `检查`/`取消`/`创建并打开`、触发器 `aria-hidden/tabindex=-1` | #52/#99 的容器面 |
| beforeinput | 事件送达 `#dww-path`、`defaultPrevented:false`、**客户端不消费**；native setter + `input` 后值 `/mnt/d/x`，点“检查”宿主收到 `/mnt/d/x` | `web-debug.mjs` 的 beforeinput-only 配方对 Lexical composer 有效，对普通 `<input>` **不等价**；这里如实记录，并用真实 React 受控路径完成冒烟 |
| 健康态错误条 | `drawn:false`、`text:null`、无 Retry | #99 健康态不画空条 |
| roster 失败 | `wsl-code` + `Cannot find module 'js-yaml'` + `5/6` + Retry | #52；roster-only 分支**按设计不带 n/m**（没有 generation record），读数分开记，不硬凑 |
| 空消息 | `preset_answer:""`、`drawn:false` | #99 的另一半 |
| Linux 引用 | `/mnt/d/x`→`D:\x`；`/etc/hosts`→UNC；已是 UNC 的不变；UNC 工作区内相对化 | #49 |

真机浏览器点击在本环境无法自动化，记为**视觉/交互债**，复现命令与“把 snippet 的 composer 选择器换成本 surface 入口”的改法写在 `client-surface.out.txt` 的同目录报告里。

### 32.2 skills：5 个历史缺陷各有锁，其中一条顺带修了

`probes/skills-surface.mjs` 用注入的假文件系统驱动真 `WslSkillsProvider`，不碰 WSL/UNC，14 条读数：

| 缺陷 | 锁 | 读数 |
|---|---|---|
| #10 扫描根 | `scan-root-git-ancestor` | 从 `…/nested/proj` 走到 `/repo` 的 `.git`，`firstWalked=/repo`，列出 `foo` |
| #25 缓存 | `cache-same-cwd` / `cache-distinct-cwd` | 第二次 list `readdirDelta=0`，两次命中返回不同数组，调用方改不坏缓存 |
| #12 block scalar | `frontmatter-block-scalars` | `|`、`>`、`|+`、`>-`、CRLF、BOM 7/7 |
| silent-catalog-truncation | `truncation-depth/visited/skill-roots/signal` | 三种预算都实测到截断；**修复前 `silent:true`、0 条信号**；现在 `discoverSkillRoots` 每次有界走查发一条 `console.warn`，`warningCalls:3`、`silent:false` |
| linked-project-ignored | `linked-project-resolve/unresolved` | `resolveLinks` 把 `/home/u/repo/proj` 解到真实项目，`linked-skill` 出现；悬空链接不抛、不误报 |

**修的是什么**：`discoverSkillRoots` 原来三个预算（depth/roots/visited）都是静默 `return`，目录被截断和“项目根本没有 skills”在模型看来一模一样。现在每次有界走查结束时发一条具名 `console.warn`（depth/roots/visited 三选多），并在 `truncation-signal` 上锁。这条不是新功能，是把 FOUND 缺陷的“沉默”变成可观测。

### 32.3 preset 正文：declarations 是权威，不再打 dump 探针

`probes/preset-surface.mjs` 先打 `GET /dsh-backroom/declarations`，再用纯函数把合成的四种 persona 形状跑一遍。14 条锁：

- **#22 三个 target 字段**：`prefix`/`text`/`suffix` 都能被追加；`complete: true` 的 minimal persona **按设计跳过**（`completeSkipped:true`，不是漏测）。
- **#87 占位符**：追加句子里 `{{…}}` = false；宿主的 `{{model}}` 原样保留。
- **#143 委派行窗口**：`hostLacksSubagentGate` 在 `0.2.1-rc.5`/`0.2.2-alpha.1` 为 true，在 `0.2.2-alpha.2`/`0.2.2-rc.5` 为 false；`transformPresetForWsl` 的 `drop` 开关对应保留/丢弃。
- **#144 发包宿主的识别**：`archiveCandidates` 从 argv 里认出 `…\app.asar\…`，`readArchiveMember` 在 Electron 里改用 `original-fs` 读档案；`hostFamilyVersion` 从真安装的 `app.asar` 读出 `0.2.2-rc.5`。
- **#89 裸导入**：`lib/*.js` 的 bare specifier 全在宿主闭包白名单里，`unknown: []`。
- **#47 依赖范围**：`js-yaml: ^4.3.2`，`pinnedTo4:true`。
- **#5 producer**：源里有 `tool-jobs` 才挂 `/x/jobs.js`，没有就不挂。
- **#105 重名**：四个 `wsl-*` 的 `duplicateEntries` 全 0、`read-image-wsl` 各 1。

**一个真机发现（#144 在 Desktop 上是活的），分两次才修完**：宿主日志本轮先打

```
dsh-wsl-workspace: host unidentified host; WSL variants drop their copied delegation row
```

而 `app.asar` 里的宿主是 **0.2.2-rc.5**（`>= 0.2.2-alpha.2`，应该保留委派行），`declarations` 显示四个 `wsl-*` 都丢了 `tool-subagent`。**第一半**：旧探针只从 `process.resourcesPath`/`execPath` 找 `app.asar`，plain-node 后端这两处都不指向安装目录；改成也扫 `argv`/`execArgv` 里的 `…\app.asar\…`。重启后**仍是 `unidentified`**——**第二半**：Electron 把 `app.asar` 当**虚拟目录**，`statSync(archive).isFile()` 为 false、`openSync(archive)` 报 `ENOENT`（在真 Electron 里实测：`stat false/true`、`open fail ENOENT`），只有 `original-fs` 能看到真实文件。于是 `readArchiveMember` 改用 `original-fs`，并去掉 `isFile()` 门、用 `fstatSync(fd).size`。

**部署后实测（2026-12-10 16:44:08 重启，`probes/verify-144.mjs`，证据 `probes/.l3-144-proof.json`）**：

| 读数 | 值 |
|---|---|
| 日志 | `host 0.2.2-rc.5; WSL variants keep their copied delegation row (upstream gate present, see #144)` |
| `describe.version` | `0.7.13 == package.json 0.7.13` |
| `delegationRows` | `wsl-standard:3`、`wsl-ptc:3`、`wsl-minimal:0`、`wsl-cordis:3` |
| 与各 source 对比 | 四条全部相等（`delegationMatchesSource` 全 true） |

`wsl-minimal` 的 0 是**正确**的：源 `minimal` 本身没有委派行；不能把“四个都 3”当断言。

### 32.4 版本断言

`L3-host.mjs` 新增：`describe.version` 必须等于工作树 `package.json` 的 `version`。本轮读数 `0.7.13 == 0.7.13`、`versionMatchesWorktree:true`。它抓的是“真机跑的不是你的分支”这一类——4bb 之前部署 0.7.12 而分支 0.7.13 就是被这条抓住的。

## 33. 过程控制：改动映射、状态累积、29 条客诉闭环

### 33.1 改了它要重跑哪些探针

| src 文件（关键函数） | 要重跑的探针 |
|---|---|
| `shell.ts`（`resolve`/`run`/`start`/`checkWorkdir`/`assertLinuxCwdExists`） | `exec-boundary`、`gaps`、`integration`、`domains`、`equivalence`、`state-accumulation`、`L2-*` |
| `host/wsl-bash-session.ts`（帧、kill、dispose、staged stdin） | `session-frame`、`L2-stdin-cleanup`、`L2-stdin-timeout`、`L2-extended`、`state-accumulation`、`domains` |
| `host/wsl-bash-protocol.ts`（`encodeFrame`/解码） | `session-frame`、`L2-stdin-cleanup`、`domains`（P2 帧） |
| `shared/wsl-stdin.ts`（`stdinRefusal`） | `session-frame`、`domains`（P4） |
| `shared/wsl.ts`（`decodeWslOutput`、发行版列表、execFile 超时） | `discovery-share`、`domains`（P10）、`equivalence`、`gaps` |
| `shared/paths.ts`（`joinUnc`/`uncToLinux`） | `unc-names`、`chain3-9`、`skills-surface`、`domains`（P3） |
| `index.ts`（路由、`readBody`、dispatch、materialize） | `chain8-dispatch`、`chain10-materialize`、`preset-surface`、`L3-host` |
| `host/variants.ts`（persona/委派/world） | `preset-surface`、`chain10-materialize` |
| `host/host-version.ts`（宿主版本探针） | `preset-surface`、`L3-host` |
| `host/wsl-skills.ts`（扫描/缓存/frontmatter/预算） | `skills-surface`、`L3-session-tools`（skills 面） |
| `host/wsl-search.ts` | `chain3-9`、`L3-tools` |
| `host/wsl-image-tool.ts` | `chain4-5`、`L3-session-tools` |
| `host/wsl-jobs.ts` | `chain2-jobs`、`L3-tools` |
| `host/wsl-terminal-tool.ts` | `chain4-5`、`L3-session-tools`、`domains`（P11 none） |
| `host/wsl-run-code-guard.ts` | `chain3-9` |
| `src/fs.ts` | `chain7-10`、`L3-session-tools` |
| `client/AddWslWorkspace.tsx` / `client/index.ts` / `client/references.ts` | `client-surface` |
| `host/wsl-bash-tty.ts` / `pty-readiness.ts` / `shared/relay-node.ts` | `domains`（P11）、`session-frame`、`L3-tools` |

### 33.2 长跑后的句柄、临时文件、内存

`probes/state-accumulation.mjs`：一条持久会话连跑 **200 条帧**，再连开 **20 个短会话**。

| 读数 | 值 |
|---|---|
| 200 帧 | `failures:0`、`mismatches:0`、4.5 s |
| staged stdin | `stagedBefore:0 → stagedAfter:0` |
| 句柄 | `handlesBefore:2 → during:5 → after:2`（`handlesBounded:true`） |
| RSS | `rssMbBefore:57 → rssMbAfter:62`（`rssBounded:true`，阈值 64 MiB） |
| 20 个短会话 | `failures:0`、`leaked:0`、`handlesBefore:4 → after:4`、`handlesBounded:true` |

10 分钟长跑用 `node probes/state-accumulation.mjs --long`（每秒一帧，600 s）：**587 帧、0 失败、600.5 s、staged stdin 0 → 0、RSS 62 → 64 MiB**。那一版的句柄读数是在会话仍开着时取的（5 个里 3 个是它的 stdio）；现在探针改成先 `dispose()` 再回读，200 帧档已证明回到 +0。长跑**不进 run-all**（套件预算 155 s），读数单独记。

### 33.3 29 条历史缺陷 → 锁

口径是 `docs/issue-matrix-2026-11-29.md` 的 29 行（23 个 issue + 4 个 FOUND + #143/#144 计入）。`直接` = 删实现/改输入会让这条断言红；`间接` = 经过一条链路把结果打红；`无` = 写清为什么抓不到。

| # | 缺陷 | 锁 | 状态 |
|---|---|---|---|
| #20 | presets-namespace | `L3-host.presets` + `preset-surface.declarations` | 间接（服务读错 → 变体不生成 → 两处红） |
| #22 | persona-target-fields | `preset-surface.persona-fields` | 直接 |
| #35 | execfile-result-shape | `discovery-share.list-distros` | 间接 |
| #47 | js-yaml-unpinned | `preset-surface.package-deps` | 直接 |
| #56 | jobs-pull-sources | `chain2-jobs.job-request` | 直接 |
| #89 | undeclared-bare-import | `preset-surface.bare-imports` | 直接 |
| #5 | jobs-producer-without-tools | `preset-surface.jobs-producer` | 直接 |
| #12 | frontmatter-block-scalar | `skills-surface.frontmatter-block-scalars` | 直接 |
| #87 | persona-placeholder | `preset-surface.persona-placeholder` | 直接 |
| #10 | skill-scan-root | `skills-surface.scan-root-git-ancestor` | 直接 |
| #25 | skill-cache-serve | `skills-surface.cache-same-cwd` | 直接 |
| #49 | reference-translation | `client-surface.reference-linux` | 直接 |
| #52 | roster-failure-anonymous | `client-surface.error-strip-roster` | 直接 |
| #54 | image-row-unmounted | `chain4-5.image-io` + `L3-session-tools.image-answer` + `preset-surface` imageRows | 直接 + 真机 |
| #78 | run-code-guard-shape | `chain3-9.guard-*` | 直接 |
| #86 | drive-cwd-refused | `chain3-9.guard-allow-drive` / `guard-root` | 直接 |
| #99 | empty-error-strip | `client-surface.error-strip-healthy` / `error-strip-blank` | 直接 |
| #36 | wsl-exe-path-fallback | `gaps.path-fallback` + `domains.p10.real` | 间接 |
| #40 | fallback-interpreter-demotes | `relay-surface.classify` / `persistent-shell` | 直接（纯函数：Electron 可执行被识别、`fallback:true` 必须降级） |
| #50 | shell-seam-and-tier | `session-frame` + `L3-tools.bash` | 间接（pipe 层 + 真宿主工具层） |
| #95 | stale-bundle-ships | `L3-host.describe.versionMatchesWorktree` + `install-surface.lib-source-sync` | 直接（版本 + 5 个源码常量在 `lib/` 里逐字比对；`lib-source-sync` 已移到纯探针，CI 会跑） |
| #96 | rail-letter-blank | `client-surface.sidebar-wide` / `sidebar-rail` | 直接（宽形态必须有字；rail 有可访问名） |
| #105 | duplicate-tool-name | `preset-surface.wsl-variant.duplicateEntries` / `imageRows` | 直接 |
| FOUND | silent-catalog-truncation | `skills-surface.truncation-*` | 直接（已修） |
| #143 | delegation-row-window | `preset-surface.delegation-window` | 直接 |
| #144 | fail-closed-gate-detection | `preset-surface.host-identify` / `archive-candidates` | 直接（并抓到真机 unidentified） |
| FOUND | attachment-host-path-identity | `L3-session-tools.image-answer` + `chain4-5.image-io` | 真机 + 桩 |
| FOUND | skills-linked-project-ignored | `skills-surface.linked-project-*` | 直接 |
| FOUND | backslash-name-readdressed | `unc-names.read`（one-backslash ENOENT） | 直接 |

**29/29 都有锁**：#40 在本轮补上（`relay-surface` 的纯函数锁），#95 从“只锁版本”扩到“版本 + `lib/` 内容”。#95 仍不比对整份产物的每个字节（那是 `verify-artifact-identity` 的重建职责）。

## 34. 变异测试台：每条新锁都真的咬人

`probes/mutations.mjs` 是表，`probes/mutate.mjs` 是跑法：**删/改实现 → 只跑该探针 → 必须变红 → 原样还原**；`find` 不唯一或文件不干净会报 `INVALID`，不算抓住。

| # | 变异 | 变红的探针 | 结果 |
|---|---|---|---|
| #22 | `PERSONA_TARGET_FIELDS` 缩成 `['text']` | `preset-surface` | CAUGHT |
| #87 | 追加句子里塞回 `{{cwd}}` | `preset-surface` | CAUGHT |
| #143 | 委派门恒为“丢” | `preset-surface` | CAUGHT |
| #144 | `archiveCandidates` 不再看 argv | `preset-surface` | CAUGHT |
| #47 | `js-yaml` 范围改成 `*` | `preset-surface` | CAUGHT |
| #5 | producer 探测改成 `tool-jobs-none` | `preset-surface` | CAUGHT |
| #89 | `lib/` 里加 `js-yaml-safe` | `preset-surface` | CAUGHT |
| #10 | scanRoot 退回 cwd | `skills-surface` | CAUGHT |
| #25 | 命中缓存不再返回拷贝 | `skills-surface` | CAUGHT |
| #12 | block scalar 只接受 `>` | `skills-surface` | CAUGHT |
| FOUND | 删掉截断 `console.warn` | `skills-surface` | CAUGHT |
| FOUND | 不解析 symlink | `skills-surface` | CAUGHT |
| #96 | 宽触发器去掉文字 | `client-surface` | CAUGHT |
| #99 | 空串也画错误条 | `client-surface` | CAUGHT |
| #52 | 丢掉宿主原话 | `client-surface` | CAUGHT |
| #52 | 丢掉 5/6 计数 | `client-surface` | CAUGHT |
| #49 | 引用不翻译 | `client-surface` | CAUGHT |
| #36 | `decodeWslOutput` 恒 UTF-8 | `equivalence` | CAUGHT |
| #36 | 去掉“偶数长度”守卫（3 字节单 NUL 又按 UTF-16LE 解） | `equivalence` | CAUGHT |
| #20 | 把 bundle patch 的行 id 改掉 | `install-surface` | CAUGHT |

**22/22 CAUGHT**，每次还原后 `git diff` 为空。变异台默认不进 `run-all`（它要改源码，不能和全跑并发），单独 `node probes/mutate.mjs`。

**边界不是每一条都能“删实现”**：P1 的 `ENAMETOOLONG`、P2 的 NUL 拒绝、P6 的 timer 语义、P10 的奇偶阈值里，前三类是 Node/Windows/WSL 的边界，产品代码里没有一行可以删；这类锁用“读数在边界两侧分叉”固定，变异测试只适用于产品自己写的那一段（编码 sniff、`joinUnc`、stdin 护栏、cwd 守卫）。所以 18 条变异覆盖的是**每个新探针里由本仓实现决定的锁**，不是 81 条新断言逐一各有一条变异。

## 35. 剩余风险

1. **#40 / #95 已在本轮补锁**（§37）：#40 是纯函数锁，#95 是“版本 + 5 个源码常量在 `lib/` 里逐字比对”；仍不比对产物的每一个字节（重建比对是 `verify-artifact-identity` 的职责）。
2. **P11 产品 pty** 仍未在探针里构造：`none: 缺宿主 terminals/node-pty/owner`；只有 `wrapForTty` 层与 §27.1 真会话。
3. **真机客户端点击**：已补按需的 `probes/browser-smoke.mjs`（真 Chromium + CDP，见 §37），它不是 `run-all` 的一格，因为要一个带 token 的 `dsh web` 实例。
4. **#144 已真机验证，但只验过 0.2.2-rc.5 这一台**：重启后的日志、四变体 `delegationRows`、`describe.version` 都对上了（§32.3）。别的宿主版本仍走同一个纯函数谓词，版本窗口有锁，但“另一台 Desktop 也能读到 asar”没有第二台机器可验。
5. **契约漂移**：`run-all` 仍会在 WSL/内核变了时打 exit 2，旧读数要重读；本轮新增的日期/版本读数都带“测于”。

## 36. 这一轮的锁总量

| 指标 | 本轮之前 | 现在 |
|---|---|---|
| 探针运行 | 19 | **30** |
| 断言 | 114 | **222** |
| 全跑 | ~50 s | **166 s**（30/30 绿） |
| 前置 `P-` | 4 | **6**（+`P-ARGV-LIMIT`、`P-DECODE-NOBOM`） |
| 变异测试 | 3 条手测 | **23 条自动**（`node probes/mutate.mjs`，96 s，23/23 CAUGHT） |
| CI | — | `npm run test:probes:pure`（9 个无需 WSL/宿主的探针） |
| `none` 格 | 2 | **2**（B1 stdin 没有失败侧；P11 产品 pty 缺宿主服务） |

**四块各自的新章节**：§30 输入域（任务 1）、§31 等价类反证（任务 2）、§32 L3 补完（任务 3）、§33 过程控制（任务 4）。四块的新锁分别是 18 / 24 / 14+9+14 / 2+18 条，全部在 §34 的变异台里逐条咬过。

**一条真 bug、一条真缺口**：`silent-catalog-truncation` 已修（有 `console.warn` 痕迹）；`#144` 的 host 识别分两半修完（argv 候选 + `original-fs`），重启后真机日志与四个变体的委派行都已实测对上（`probes/.l3-144-proof.json`）。

## 37. 只做必要的：这一轮闭合的四格（2026-12-10）

按“先闭合可闭合的、不做防御性台账”的原则，这一轮只补了**有现实缺陷对应**的锁，没有新增风险表、没有加校验层。

| 闭合 | 探针 / 读数 | 变异 |
|---|---|---|
| **#40** relay fallback 把 Electron 当 PTY 解释器 | `relay-surface.classify`：`["24.21.0","44.7.0"]` 必须被判成 Electron；`persistent-shell`：`fallback:true` + probe 说 PTY 可用 → **false**（降级） | 删掉 `fallback !== true` → `persistent-shell` 红（CAUGHT） |
| **#95** 源码改了、`lib/` 还是旧字节 | `preset-surface.lib-source-sync`：从 `src/` 抽取 persona 句子、gate 版本、visited 预算、截断 warn 前缀、`archiveFs`，逐字在 `lib/index.js` 里找 | 给 `PERSONA_APPEND` 追加 `DRIFT` → `lib-source-sync` 红（CAUGHT） |
| **边界×边界**（不是新缺陷，是原来只有单维读数） | `pairwise.mjs` 7 对：32700 B argv × 1 MiB stdin、32700 B × 早/晚超时、BOM × 256 KiB stdin、NUL 输出 × NUL stdin、WSLENV × 256 KiB stdin、多行命令 × 128 KiB stdin、3 并发 × 取消中间一路 | 这一组量的是 Node/WSL/Windows 的接缝，产品代码里没有可删的一行；用“两侧读数都必须成立”固定 |
| **真浏览器点击**（按需，不进套件） | `browser-smoke.mjs`：真 Edge headless + CDP，点 `.dww-action` → 对话框 → `#dww-path` 的 `beforeinput` → 点“检查” → 宿主真的列出 `/tmp`（Ubuntu/docker-desktop、几十个目录），`.dww-error` 0 条 | 不适用（它是对已提交 `lib/client.js` 的端到端冒烟） |

**真浏览器冒烟怎么跑**（一次性，不常驻）：`dsh web` 实例必须带 token，且 profile 里要挂本插件。本轮的做法是给 web-debug 的临时 profile 加一个 `node_modules\dsh-wsl-workspace` junction，并把 `dsh-wsl-workspace` 加进 `dsh.profile.bundles`；然后 Edge `--headless=new --remote-debugging-port=9223`，最后

```
node probes/browser-smoke.mjs --url='http://127.0.0.1:3982/?token=…' --cdp=http://127.0.0.1:9223
```

**一条真实读数**：`beforeinput` 在真 Chromium 的普通 `<input>` 上**也不会**执行默认插入（`notCancelled:true`，值仍 `/home/`），所以 `client-surface` 里“客户端不消费 beforeinput”不是 jsdom 的假象；真实键盘输入会走默认动作，但这个客户端确实没有 beforeinput 处理器。随后用 native setter + `input` 把值改成 `/tmp`，点“检查”，对话框列出真实 `/tmp` 目录，无错误条。

**没做的，以及为什么**：

- **时序/状态的“全空间”**：仍然只能压预算（170 s 套件里 domains 44 s、equivalence 37 s 已经是最大两块），不做全调度枚举。
- **oracle/规范错**：不做台账，不假装能测；这条只能靠真实用户任务验收。
- **安装/升级/回滚面**：仍是 `tests/` 的 `install-shapes` 在管，`probes/` 没有对应探针；这一轮没开，因为它的验证需要打包/装 profile，成本高于当前收益。

套件现在是 **28 个探针运行、213 条断言、157 秒、28/28 绿；变异 22/22（136 秒）**；另有一个**按需**的真浏览器冒烟（`browser-smoke.mjs`）。这一轮没有新增风险表、没有新增校验层，新增的代码只有三个探针、一个读取器函数和两条变异。

## 38. 收尾这一轮：单 NUL、安装面、watch、五并发、CI

### 38.1 单 NUL UTF-8 是怎么丢字节的

输入是 `Buffer.from('a\0b', 'utf8')`，字节：

```
61 00 62        'a' NUL 'b'        3 字节
```

旧 `looksUtf16Le` 的判据只有两条：NUL 的**奇偶**（≥0.9）和**密度**（≥0.1）。这里只有 1 个 NUL，落在奇数下标 1：

```
parity  = 1 / 1        = 1.0     ≥ 0.9
density = 1 / 3        = 0.333   ≥ 0.1
```

于是被判成 UTF-16LE。`Buffer.toString('utf16le')` 按**两字节一个码元**读：`61 00` → `U+0061` = `a`，剩下 `62` 凑不满一个码元，被**静默丢弃**，结果是 `"a"`。没有异常、没有日志——调用方拿到的是“少了一个字节”的字符串。

**修法**：UTF-16LE 按定义是两个字节一个码元，**奇数长度不可能是完整的 UTF-16LE**。`looksUtf16Le` 先要求 `length % 2 === 0`；3 字节的 `a\0b` 落回 UTF-8，NUL 保留。加了三处锁：

- `tests/wsl-output-decode.test.ts`：`a\0b` 必须原样返回；
- `domains.p10.decode`：`utf8OneNul.correct:true, decoded:"a\0b"`；
- 变异 `decode-odd-length-utf16`：删掉偶数长度守卫 → 红。

**修不掉的那一半**：`a\0b\0`（4 字节）与 UTF-16LE 的 `"ab"`（`61 00 62 00`）**逐字节相同**，任何解码器都无法同时满足两者；无 BOM 的纯 CJK UTF-16LE（密度 0）也仍会按 UTF-8 解成乱码。这两条写进代码注释和 §31，不假装修了。

### 38.2 安装面

`probes/install-surface.mjs`（纯探针，进 CI）读了四件事：`files` 是否覆盖 `lib/` 与 `cordis.patch.yml`、bundle patch 是否恰好一行 `wsl-workspace`、`exports` 的目标是否在盘上、以及用临时 profile 的 `node_modules` junction 能否把包解析回本树。`#95` 的 `lib-source-sync` 从 `preset-surface`（要宿主）移到这里（纯），所以 CI 每次都会比对“源码常量 vs `lib/` 字节”。

升级/回滚没有做成探针：它需要两个真实产物和一个 profile 切换，属于部署流程，不是纯读取能覆盖的；`tests/install-shapes` 继续管形状。

### 38.3 watch timer 与五并发

- `skills-surface.watch-invalidate`：`refreshMs=40ms`，首次 list 后改技能文件，250 ms 内 `invalidate` 触发、下一次 list 看到新 `description`（`invalidations:1`）。
- `pairwise.concurrent-five`：5 路并发，取消第 2/4 路，其余三路各自拿到 `ONE/THREE/FIVE`，被取消的两路 `aborted:true`。

### 38.4 CI

`package.json` 新增 `test:probes:pure`，CI 的 `lint-build` 在 `npm ci` 后执行：

```
npm run test:probes:pure      # node probes/run-all.mjs --pure
```

`--pure` 只跑在裸 `npm ci` 上能解析的探针（4 个：install、relay、skills、client）。chain2/4/5/8/10 虽然逻辑是桩驱动，但 import 了 `@deepseek-ai/cordis`，CI 的 profile 不装这个宿主包，所以留在有宿主闭包的机器上，跳过前置与 `contract.json`（CI runner 没有 `wsl.exe`，拿它比契约只会制造假红）。WSL/宿主探针仍留在有那台机器的环境里跑，不进 GitHub runner。

## 39. 会诊摘要：把“不可穷举”降成“可审计”（外部模型建议，2026-12-07）

> 以下是外部只读模型的建议，采纳的是方法，不是结论；具体数字由本仓库按预算定。

**原则**：不要穷举输入，穷举**可区分的行为**。两个输入只有对当前 oracle、错误分类、资源边界和用户风险产生同一种可观察结果时，才能归为一类。

**降维顺序（按性价比）**

1. **先写一页行为契约**：成功/失败/超时/取消的互斥关系；输出与退出码规则；复用隔离规则；“清理完成”的定义；允许的时序区间；每类资源预算；B1–B8 哪些必须与 Windows DSH 一致。
2. **把 P1–P11 从“三行读数”升级成 5–10 个语义类**（每类带代表值、合并依据、触发路径、风险级），而不是继续加样例。
3. **约束表**：先排除不可达/不适用组合（pty×非交互、已完成后取消、timeout=0 单列等），并登记原因——不能既从分母删掉又声称全覆盖。
4. **风险加权 t-way**：P0（每口岸的正常/空/超时/取消/复用/失败/编码/释放/一路并发失败）每次发布；P1 对高风险维度做成对（长度×stdin、内容×编码、名字×路径、时序×并发、权限×环境、pty×stdin、关键维度×B1–B8）；P2 只对已知易交互的做 3-way（timeout×cancel×reuse、stdin×编码×分块、并发×权限×清理、pty×stdout/stderr×取消、路径×环境×子进程启动）。
5. **时序降成事件偏序**：start/spawn/stdin-open/stdin-close/output/timeout/cancel/child-exit/adapter-return/cleanup/reuse；断言不变量（返回后无可见输出、cleanup 后无子进程、复用不继承旧 stdin/env/cwd、取消一路不影响另一路），允许集合写 {completed, timed_out}，禁止“同时成功+超时”，不断言精确毫秒。
6. **小型 model-based**：Idle/Starting/Running/TimedOut/CancelRequested/Completed/Cleaning/Reusable/Poisoned，跑长度 3–6 的序列，覆盖状态与转移，而不是随机长序列。
7. **metamorphic**：无关环境变量不改变结果；stdin 分块与一次发送等价；路径拼写不同但同对象等价；并发两路等于分别执行；取消 A 不影响 B；复用不继承旧状态。

**残余空间的验收（六类数字）**

- 结构：11/11 维有语义类，高风险类 100%，B1–B8 均覆盖正常/失败/取消/清理。
- 交互：约束有效的高风险 pairwise ≥95%，剩余 5% 可逐条列举且不含未解释的高风险项；指定 3-way 100%。
- 时序：每个竞争点的两种主要顺序各跑 N 次（例如 100 次；零失败只说明“发生率高于阈值的缺陷”有检出把握，不是 0）；不变量违反 0；清理最终完成 100%。
- 资源：残留子进程 0、临时文件增量 0、句柄回到基线±噪声、长跑趋势斜率有阈值；给观察窗口。
- 稳定：P0 100%；P1 ≥99.9% 且无数据损坏/隔离失败/泄漏；偶发时间差不得改变结果分类；跨请求污染一票否决。
- 风险台账（最小版）：未覆盖项、风险级、为什么暂不覆盖、替代证据、触发重评条件——只给这五项，不写长文。

**自欺陷阱**：把“每维测过”当“交互覆盖”；把随机次数当覆盖率；把 pairwise 当时序充分条件；断言精确时间点；把“等价类被推翻”当成“不能抽象”；用平均成功率掩盖高严重度；只看最终状态不看中间事件；把“不适用”偷偷算进覆盖率；只测正常调度；把 10 分钟长跑当状态空间证明。

**据此的下一步（尚未做，按预算排序）**：① 冻结一页行为契约；② 把 P1–P11 落成语义类表（每维 5–10 类，带风险标签）；③ 补 6 组高风险 3-way（timeout×cancel×reuse、stdin×编码×分块、并发×权限×清理、pty×stdin×取消、路径×环境×子进程启动）；④ 给竞态定重复次数、给资源定上界与观察窗口；⑤ 最小风险台账只留五项字段。

## 40. 把会诊建议落成代码（2026-12-10）

上一节的五项已按“最小、只做必要”落地：

| 会诊建议 | 落地 |
|---|---|
| 一页行为契约 | 新 [behavior-contract.zh.md](behavior-contract.zh.md)：终止分类互斥、先后、复用；资源预算；B1–B8 一致性；P1–P11 语义类（5–10 类/维）；“不适用”清单；五项风险台账 |
| 高风险 3-way | 新 `probes/three-way.mjs`，7 条读数（见下） |
| 竞态重复次数 | 新 `probes/races.mjs`：100 次 timeout×cancel，`relabelled:0`、`neither:0`、两类都出现过（本次 42 超时 / 58 取消） |
| 资源上界与窗口 | 契约 §2 写死：前台子进程 0（2 s）、staged stdin 增量 0、句柄基线 +2（15 s）、RSS ≤+64 MiB |
| 最小台账 | 契约 §5 只留五项，每项带“替代证据/触发重评” |

**3-way 读数**（一次全跑 8.4 s）：

| 组合 | 读数 |
|---|---|
| timeout × cancel × reuse | `timedOut:true, aborted:false, both:false`，随后 `after-3way`、exit 0 |
| stdin × 编码 × 分块 | 11 B（`开头\0中\n`），在 `中` 的第 1 个字节处切开两次写；`bytes:"11"`、NUL 在、`complete:true` |
| 并发 × 权限 × 清理 | root `0/secret`，默认用户 `1/Permission denied`，staged stdin `0→0` |
| pty × stdin × cancel | `cancelled:true`，`script` 残留 `0` |
| dispose × detached child | `setsid bash -c 'sleep 20 # token' &` 后 dispose，残留 `0` |
| 路径 × 环境 × 子进程查找 | `bar|/tmp`，`FOO` 可见、cwd 正确、空 PATH 下 `command -v bash` 为空 |
| 编码 × 输出分块 | 一个“中”字跨两次 stdout 写，最终 `stdout:"中好"` |

**这一轮的一个“未采纳”**：曾给 `dispose()` 加 `await this.reapDetached()`，想清掉 pty 的 `script` 残留。变异测试删掉这行后，锁**仍然绿**——说明在这个路径上 `kill()` 已经带走了 `script`；`WSLENV` 里没有 `DSH_WSL_SESSION` 时的残留是探针没按生产 env 桥接造成的假象。**改动已回滚**，只保留 3-way 读数；不把“没被变异咬住”的代码留在产品里。

**CI 收窄**：`test:probes:pure` 从 9 个收窄到 **4 个**（install/relay/skills/client）。chain2/4/5/8/10 虽然逻辑是桩驱动，但 import 了 `@deepseek-ai/cordis`，裸 `npm ci` 的 CI profile 不装这个宿主包；把它们放进 CI 会在 runner 上以模块解析失败告红，属于假红。4 个纯探针本地 **4/4 绿、约 4 s**。

## 41. 更新记录 → 测试体系的检测矩阵

见 [changelog-detection.zh.md](changelog-detection.zh.md)：从 CHANGELOG 取有 issue 编号的修复，逐条映射到锁；新种了 #51 的接缝（已 CAUGHT）、#35 与 #86 的最小还原（**MISSED**，两条真缺口）。同时修掉一处 review 发现：`looksUtf16Le` 用 4 KiB 采样长度判断奇偶，>4096 的奇数长度 buffer 会漏过守卫；已改为 `buffer.length % 2` 并加 4097 字节回归。
