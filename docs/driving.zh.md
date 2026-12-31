# 用隔离的 Web 配置验证插件

[English](driving.md) · [打开工作区](../README.zh.md)

## 1. 启动宿主

在新 PowerShell 窗口中使用已安装的 DSH CLI。为测试指定独立的空目录，在 `profiles\web` 之外执行。替换示例路径，选择空闲端口。

```powershell
$env:DSH_HOME = 'D:\path\to\scratch-home'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
dsh plugin --profile web add 'D:\path\to\plugin.tgz'
dsh web --no-open --host 127.0.0.1 --port 3981
```

用压缩包安装时，宿主会为该配置安装依赖。链接目录要能自行解析 `js-yaml` 等依赖。若手上只有解包后的发布目录，可在该目录运行 `npm pack --ignore-scripts` 重新打包。

若 Desktop 安装目录包含下面的 CLI 入口，可用它代替两条命令中的 `dsh`。安装时将 `web` 及其后参数换成上面的 `plugin` 命令参数。程序无输出就退出时，检查是否已清除 `ELECTRON_RUN_AS_NODE`。插件路由需要 Web 服务。

```powershell
$install = 'D:\path\to\install'
& "$install\DeepSeek Harness.exe" --expose-internals `
  "$install\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js" `
  web --no-open --host 127.0.0.1 --port 3981
```

## 2. 打开本地页面

在宿主终端找到 `dsh web: http…` 开头的登录地址，用浏览器打开。浏览器会处理跳转和会话 cookie。登录后的 303 跳转不会让已观察到的地址失效。进程存活期间要保护 `token=` 的值，不要把地址放进日志或截图。测试完成后停止实例。

没有打印地址时检查标准错误、端口和可执行文件路径。登录失败时确认使用的是当前实例打印的地址。

## 3. 检查插件是否加载

在同一台机器另开终端。默认路由只接受环回请求。改过路由时先查 Web 配置的 `cordis.patch.yml` 中的 `route`。随包界面使用默认路径。

```powershell
$url = 'http://127.0.0.1:3981/wsl-workspace/api'
$request = @{ Uri = $url; Method = 'Post'; ContentType = 'application/json' }
$info = Invoke-RestMethod @request -Body '{"method":"describe"}'
if (-not $info.ok) { throw $info.error }
$info.value.methods
Invoke-RestMethod @request -Body '{"method":"check","params":{"distro":"Ubuntu","path":"/home"}}'
```

将 `Ubuntu` 换成已安装的发行版。`describe` 返回版本、兼容性声明、路由、方法表、`installProof` 和 `driving`。标记 `wsl-workspace:methods-v1` 说明该构建支持枚举方法。要区分同版本的不同构建，需比较实际安装文件。

| 现象 | 下一步 |
| --- | --- |
| 找不到路由 | 确认端口、Web 配置和插件条目，再重启宿主。 |
| HTTP 403 | 连接来源与 Host 都要是环回地址。从本机进程或同源页面请求。 |
| HTTP 200 但 `ok: false` | 查看 `error`。`params` 应为对象，参数以方法表为准。 |
| 连接成功但会话异常 | `wslConnectionCheck` 只用 `distro` 和可选的 `username` 执行固定的只读命令。检查 `variantStatus`，再在目标会话运行 `pwd -P` 和 `id -un`。 |

## 4. 输入测试消息

打开测试工作区，选中会话并处理首次启动对话框。先确认模型，实际发送可能消耗额度。

Lexical 输入框就绪后，自动化测试可聚焦可编辑的 `[data-lexical-editor]`，只派发一次 `beforeinput`。再发一次 `input` 可能造成重复输入，`execCommand` 可能让正文保持为空。

```js
const editor = document.querySelector('[data-lexical-editor][contenteditable="true"]')
if (!editor || editor.textContent.trim()) throw Error('请先选中可编辑的空输入框')
editor.focus()
editor.dispatchEvent(new InputEvent('beforeinput', {
  inputType: 'insertText', data: '请回复 OK', bubbles: true, cancelable: true, composed: true,
}))
```

确认文字只出现一次。结合按钮可用状态和本地化的 `aria-label` 找到「发送消息」，发送一次。重试前核对会话记录。

## 5. 处理模型服务的 401

打开 `<DSH_HOME>/profiles/web/cordis.patch.yml`。在已有的 `llm-pi-ai` 配置中核对服务地址、模型 ID 和 `apiKeyEnv` 指定的变量名，通过宿主环境提供变量值。让 `agent-default-model` 指向同一服务及其已声明的模型。重启宿主后新建会话，旧会话需用模型选择器切换。
