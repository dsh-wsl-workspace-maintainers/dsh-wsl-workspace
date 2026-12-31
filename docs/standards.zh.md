# 提交检查

文档目录中的 S1–S8 编号、失败案例和已退役的清单见[原始规则](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f0f2efd68f88bd86a3c9bc0e95fd6aaba6ab7e4c/docs/standards.zh.md)。

1. **复现与断言。** 用同一输入验证修复前后的差异，保留正常对照。断言被测对象、调用次数和可观察的结果。跳过、空样本、探针自身失败分别记录。
2. **执行路径。** 在改动实际经过的入口运行一次。语法检查只覆盖解析。改安装流程时要走安装分支，改客户端状态时要看渲染结果。系统调用传独立参数，跨平台启动 npm 使用 [run-npm](../scripts/run-npm.mjs)。
3. **产物。** 改 `src/` 后运行 `npm run build`，将对应 `lib/` 一起暂存。再次构建，用 `git diff --exit-code -- lib` 和 `git status --short -- lib` 检查未暂存差异和新增文件。提交后运行 `node scripts/verify-lib-sync.mjs --check-only`。
4. **契约与类型。** 安装固定宿主依赖后运行 `node scripts/typecheck-gate.mjs --strict`。行为变更同步更新[相关断言或差异表](patterns.zh.md)。用独立样例验证检查器能识别失败，避免依赖某条真实缺陷一直存在。
5. **确认提交。** 先看 `git diff --cached --check` 和 `git diff --cached --stat`，再检查暂存的具体差异。测试按[改动范围](../TESTING.md)选择。不要提交本机配置、凭据、原始会话或临时结果。
6. **确认推送。** 对照 `git rev-parse HEAD` 和 `git ls-remote origin refs/heads/<分支>`。远端内容已一致时无需重推。检查对应提交的工作流触发条件及失败步骤，见[维护手册](runbook.zh.md)。
