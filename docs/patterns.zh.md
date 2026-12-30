# 维护可执行的检查表

| 改动 | 同步维护 | 验证 |
| --- | --- | --- |
| 宿主包开始或停止使用某个服务 | [消费方清单](CONSUMER-COVERAGE.md)和[提取规则](../tests/support/consumer-ledger.mjs) | `node --experimental-strip-types --test tests/consumer-coverage.test.mjs` |
| Bash 的参数、结果字段或行为变化 | [Bash 差异表](bash-parity.md)与对应断言 | `npm run test:node` 中的声明检查，另在 WSL 跑 [bash-parity-real](../scripts/compatibility/bash-parity-real.mjs) |
| 帮助面板描述的行为或上限变化 | [中英文文案](../src/client/locales.ts)和[断言](../tests/parity/claims.mjs) | `npm run test:docs-claims`、`npm run test:unit` |
| 发布前需要复现的行为 | [发布行为矩阵](release-behaviour-matrix.zh.md)中的编号、命令、预期和证据 | `npm run test:matrix` 校验格式，实际结果取自同环境对照 |

## 新增或删除一行

1. 先找出触发差异的最小输入。记录宿主版本、操作系统和真实调用者，区分接口声明、调用和实际行为。
2. 对新增项验证缺行会失败，对消失项验证旧声明也会失败。若存在适用范围，覆盖范围两侧。更新规则和例子时保留一个独立的失败样例。
3. 断言需同时确认输入存在和结果符合预期。例如检查帮助文字时，先匹配对应语言的段落，再检查其中的限制。派生失败应明确报出缺少的字段。
4. 跨系统比较使用独立读数。文件写完再核对内容和长度，报告截断时检查完整输出。区分宿主默认行为和发行版原生命令语义。

## 排查 CI 的多项失败

从最早缺失的前置条件查起。查看同一提交各作业的步骤、返回码与上传日志。串行 `&&` 命令会在首个失败处停止，后续项要单独运行。需要定位平台差异时，保留同一输入、宿主版本、WSL 代际和加载的 `src` 或 `lib` 记录。
