# 行为契约（一页）

> 这份契约是 `probes/` 的“什么叫对”的来源。它不描述实现，只描述**可观察结果**与**预算**。
> 测于：2026-12-10，WSL 3.0.5.0 / Ubuntu 22.04 / DSH 0.2.2-rc.5。改这里等于改验收，必须同步 §38/§39。

## 1. 终止分类（互斥，恰好一个）

| 类别 | 定义 | 反例（必须红） |
|---|---|---|
| `completed` | 子进程正常退出，退出码是命令自己的 | 超时后仍报 completed |
| `rejected` | 输入在 spawn 前被拒（NUL 名、坏 distro、缺目录守卫、1 MiB+1 body） | 拒绝后仍产生子进程 |
| `timedOut` | deadline 先于正常退出生效，且 `timeoutOf(signal,'WSL_BASH_TIMEOUT')` 非空 | killed 但没有 timeout reason |
| `cancelled` | 调用方 abort 先于 deadline，reason 是调用方的 | 调用方 abort 被记成 timedOut |
| `childFailed` | 子进程退出码非 0 / 信号杀 / 编码丢失 / 输出截断 | 只按“有输出”判成功 |

**互斥**：`completed`、`timedOut`、`cancelled` 同一请求至多一个为真；`timedOut && cancelled` 一票否决。
**先后**：deadline 已触发后再 abort，归 `timedOut`；abort 已生效后 deadline 再响，归 `cancelled`（首次读 `.signal` 的时机决定，产品在 spawn 前读）。
**复用**：终态之后同一会话可复用；复用不得继承上一请求的 stdin、env、cwd、cancel 状态。

## 2. 资源预算（可测量，不是“没有明显增长”）

| 资源 | 预算 | 观察窗口 |
|---|---|---|
| 前台子进程（本会话） | 终态后 **0** | 2 s |
| staged stdin `/tmp/dsh-stdin-*` | 终态后增量 **0** | dispose 返回时 |
| 句柄（`getActiveResourcesInfo`） | 回到基线 **+2** 以内 | 15 s |
| RSS（200 帧后） | 增长 ≤ **64 MiB** | 单次长跑 |
| 临时文件（本探针自己的目录） | 增量 **0** | 探测结束 |

## 3. 端口一致性（B1–B8）

| 口岸 | 必须与 Windows DSH 一致 | 允许不同（有理由） |
|---|---|---|
| B1 一次性 exec | 退出码、stdout/stderr 字节、拒绝分类 | argv 上限由 Windows 决定（32726 B） |
| B2 持久 shell | 帧一行、回显剥离、stdin 完整、status | bootstrap 时长 |
| B3 会话短命进程 | 探测/清理有界、token 隔离 | 具体耗时 |
| B4 execFile 探测 | ENOENT/超时/maxBuffer 可识别 | — |
| B5 发行版查询 | 名称列表、失败可识别 | 两种编码（UTF-16LE / UTF-8） |
| B6 UNC 共享 | 名字可达性、大小写规则 | `\` 名不可达（9P 限制） |
| B7 服务缺席 | 具名拒绝，不崩装载 | `webServer` 条件性 |
| B8 路由 | 1 MiB 按字节、loopback、405、JSON 对象 | — |

## 4. 语义类别表（P1–P11；5–10 类/维）

风险级：**P0** 每次发布必跑；**P1** 高风险管理；**P2** 抽样/按需。

| 维 | 语义类（代表值） | 风险 |
|---|---|---|
| P1 载荷长度 | 空；小（1 B）；块边界（4 KiB/64 KiB）；协议边界（32726 argv、1 MiB 帧）；边界+1；预算内极大（1 MiB stdin） | P0 空/小/边界+1；P1 其余 |
| P2 内容 | 空/ASCII；CJK；NUL；LF/CRLF/混合；BOM；引号/`$`/`%`；反斜杠；超长单参数 | P0 NUL/LF/BOM；P1 其余 |
| P3 名字字符 | 普通；空格；尾空格/尾反斜杠；制表/LF/CR；`#`/引号；NUL；大小写；空名；超长 | P0 空格/NUL/大小写；P1 其余 |
| P4 stdin | 无；空；小；32768/32769；256 KiB/1 MiB；慢速/分块；含 NUL/BOM；提前关闭；读中取消 | P0 无/边界/取消；P1 慢速/分块 |
| P5 目录 | Linux 绝对；盘符；UNC；尾斜杠；相对/`~`/`.`；不存在-Linux；不存在-盘符；symlink；UNC 大小写 | P0 三种落点/两种坏法；P1 其余 |
| P6 时长 | 远小于；接近；恰好；刚超过；取消先于；超时先于；同时；终态后复用 | P0 超时/取消/复用；P1 同时 |
| P7 并发 | 1；2 隔离；3；5；一路取消；一路失败；同输入并发 | P0 2/5 隔离；P1 其余 |
| P8 权限 | 默认用户；root；不存在用户；只读文件；无目录权限；运行中变化 | P0 默认/root/不存在；P1 其余 |
| P9 环境 | 裸传；WSLENV 点名；`/p` 翻译；空值；PATH 清空；冲突值 | P0 裸传/点名/`/p`；P1 其余 |
| P10 编码 | UTF-8；UTF-8+NUL 奇数/偶数/对齐；BOM；UTF-16LE 无 BOM；CJK 无 BOM；非法 UTF-8；多字节被分块切断 | P0 通过/UTF-16LE/BOM；P1 NUL/分块 |
| P11 pty | 无 pty；有 pty；合并流；回显；窗口大小；pty 中取消；pty 不可用降级 | P0 无/有；P1 其余 |

**“不适用”单列，不算进分母**：pty×非交互、已完成后取消、timeout=0 当普通超时、纯二进制×文本编码 oracle。

## 5. 最小风险台账（只留五项）

| 项 | 风险 | 为什么暂不覆盖 | 替代证据 | 触发重评 |
|---|---|---|---|---|
| 4 字节对齐的单 NUL（`a\0b\0`）与 UTF-16LE 逐字节相同 | 低 | 解码器不可区分；选择 UTF-16LE 是当前契约 | `equivalence.encoding:utf8-nul-odd-aligned` | 出现真实用户数据被截断 |
| 无 BOM 纯 CJK UTF-16LE | 中 | 密度为 0，结构嗅探必然误判；BOM 才可靠 | `domains.p10.decode` | Windows 输出改为无 BOM |
| 产品 pty（`wsl_terminal`）的确定性探针 | 中 | 需要宿主 `terminals`、node-pty、owner；只能真会话 | `L3-session-tools` | 加 terminals 桩可构造 |
| 升级/回滚 | 中 | 需要两个真实产物 + profile 切换，属部署流程 | `tests/install-shapes`、`install-surface` 形状 | 发布流程改动 |
| 第二台宿主/WSL 版本 | 中 | 单机环境，按用户要求不做版本矩阵 | 纯函数谓词 + `contract.json` | 换机器/换宿主 |

> 台账刻意只留这五项；新增项必须同时给“替代证据”，否则不进表。