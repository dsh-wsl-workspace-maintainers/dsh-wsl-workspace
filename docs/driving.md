# Run an isolated Web session

[中文](driving.zh.md) · [Workspace setup](../README.md)

## 1. Start the host

Use a new PowerShell window, an installed DSH CLI and a fresh directory outside your usual profile. Run from a working directory outside `profiles\web`. Replace the paths and choose a free local port.

```powershell
$env:DSH_HOME = 'D:\path\to\scratch-home'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
dsh plugin --profile web add 'D:\path\to\plugin.tgz'
dsh web --no-open --host 127.0.0.1 --port 3981
```

A tarball installs dependencies into the profile. A linked directory must resolve its own dependencies, including `js-yaml`. If you only have an unpacked release, run `npm pack --ignore-scripts` in it to create the tarball.

For a Desktop installation with the bundled CLI layout below, substitute this invocation for `dsh` in **both** commands, changing the arguments after the CLI path for installation. Clear `ELECTRON_RUN_AS_NODE` if the executable exits silently. The plugin needs the Web server.

```powershell
$install = 'D:\path\to\install'
& "$install\DeepSeek Harness.exe" --expose-internals `
  "$install\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js" `
  web --no-open --host 127.0.0.1 --port 3981
```

## 2. Open the local Web UI

Use the private login URL on the `dsh web: http…` line in the host terminal. The browser handles the redirect and session cookie. Treat the `token=` value as sensitive for the process lifetime. The observed 303 redirect does not invalidate the URL. Keep it out of logs and screenshots. Stop the test instance after use.

If the line never appears, check stderr, the port and the executable path. If login fails, use the URL printed by the running instance.

## 3. Check the plugin

Run in a second shell on the same machine. The default route is loopback-only. Use the configured `route` in the Web profile's `cordis.patch.yml` if it differs. The bundled UI expects the default path.

```powershell
$url = 'http://127.0.0.1:3981/wsl-workspace/api'
$request = @{ Uri = $url; Method = 'Post'; ContentType = 'application/json' }
$info = Invoke-RestMethod @request -Body '{"method":"describe"}'
if (-not $info.ok) { throw $info.error }
$info.value.methods
Invoke-RestMethod @request -Body '{"method":"check","params":{"distro":"Ubuntu","path":"/home"}}'
```

Replace `Ubuntu` with an installed distribution. `describe` returns the version, declared releases, route, methods, `installProof` and `driving`. The `wsl-workspace:methods-v1` marker identifies builds with method discovery. To distinguish two builds with the same version, compare the installed files.

| Symptom | Check |
| --- | --- |
| Route missing | Confirm the port, Web profile and plugin entry, then restart the host. |
| HTTP 403 | Both the socket address and Host must be loopback. Use a local process or the same origin. |
| HTTP 200 with `ok: false` | Read `error`. Supply an object for `params` and check the method schema. |
| Connection works but the session fails | `wslConnectionCheck` runs a fixed read-only command for `distro` and optional `username`. Check `variantStatus`, then run `pwd -P` and `id -un` in the selected session. |

## 4. Enter a test message

Open a scratch workspace and select a session. Dismiss onboarding dialogs and check the intended model. Sending a message can consume provider quota.

In a Lexical composer, target the editable `[data-lexical-editor]`. For a UI test, focus the empty editor and dispatch **one** `beforeinput` event. An additional `input` can duplicate the message. `execCommand` can silently leave it empty.

```js
const editor = document.querySelector('[data-lexical-editor][contenteditable="true"]')
if (!editor || editor.textContent.trim()) throw Error('Select an empty, editable composer')
editor.focus()
editor.dispatchEvent(new InputEvent('beforeinput', {
  inputType: 'insertText', data: 'Reply with OK', bubbles: true, cancelable: true, composed: true,
}))
```

Confirm the text appears once. Identify **Send** by the enabled button and its localized `aria-label`, then send once. Check the transcript before retrying.

## 5. Resolve a provider 401

Check `<DSH_HOME>/profiles/web/cordis.patch.yml`. In the existing `llm-pi-ai` configuration, confirm the provider endpoint, model ID and `apiKeyEnv` variable name. Supply its value through the host environment. In `agent-default-model` select that provider and one of its declared models. Restart the host and create a new session. An existing session retains its model until you change it in the picker.
