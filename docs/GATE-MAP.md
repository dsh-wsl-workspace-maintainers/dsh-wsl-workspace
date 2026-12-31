# 从失败现象选检查

先确认失败的是安装、测试执行还是结果判定。核对提交、宿主版本、系统和被加载的 `src` 或 `lib`。具体命令和前置条件见[检查目录](CHECK-CATALOG.md)。

| 现象 | 第一项检查 | 下一步 |
| --- | --- | --- |
| README 版本或包内链接失效 | `test:unit`，再检查解包目录 | 对照 `package.json` 中的兼容性声明、发布文件和实际打包结果 |
| 缺少服务、工具重复、提示词变量消失 | `test:contract`、`test:world` | 看 `test:node` 中的预设生成和装配结果。用 `test:host-seams` 从宿主调用方进入 |
| 消费方清单多行或少行 | 单跑 [consumer-coverage](../tests/consumer-coverage.test.mjs) | 核对宿主代码是否真实访问服务，再看版本范围和调用凭据 |
| 运行正常但类型不匹配 | `typecheck` | 对照新旧宿主的参数签名、可选字段和实际加载的依赖树 |
| 目录、账号、工作树或权限错误 | `test:worktree`、`test:win32` | 记录每次调用的 cwd 和用户，做 Windows 对照、受限写入和重启复测 |
| Bash 卡住、乱码、截断、进程残留 | [终端排障](tty-triage.md)、L2 | 从原生发行版取字节、退出状态、文件和进程读数。再到 L3 检查宿主装配 |
| 界面与真实状态不一致 | `test:client`、L4 | 核对磁盘和会话记录。Desktop 特有的焦点或空闲问题按[实测流程](../TESTING.md#idle-refresh-on-wsl2)验证 |
| 发布包与仓库行为不同 | L0、`test:install`、`verify:install` | 比较实际加载路径、依赖和打包文件。区分链接安装和复制安装 |
| 测试一直通过但用户仍能复现 | [验证调用路径](lessons.zh.md) | 让旧实现触发同一失败，检查用例是否执行、输入是否改变、结果是否取自独立来源 |

## 扩展检查

优先补在能复现故障的最小层，保留成功、拒绝和清理路径。跨层问题用[独立验收](cross-system-test-architecture.zh.md)验证。调整检测工具时查看 `npm run test:apparatus-size` 和 [ci/apparatus-size.json](../ci/apparatus-size.json)。
