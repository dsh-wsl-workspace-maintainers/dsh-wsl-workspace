param([string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path)

# M layer: real Electron Desktop shell in a real desktop session (not headless web).
# Isolated DSH_HOME + APPDATA + user-data-dir; CDP attached to the Electron window.
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'lib\host-env.ps1')
# Use the same manifest and JSON writer as the release check.
function Get-DesktopSnapshot {
  Push-Location $Root
  try {
    $value = & node acceptance/lib/desktop-evidence.mjs snapshot
    if ($LASTEXITCODE -ne 0) { throw 'Cannot bind Desktop report to a clean checkout' }
    return $value
  } finally { Pop-Location }
}
$before = Get-DesktopSnapshot
$dshCli = "$Root\ci\deps\node_modules\.bin\dsh.cmd"
$ports = Get-FreeTcpPorts 2
$stubPort = $ports[0]; $cdpPort = $ports[1]

$armHome = Join-Path $ScratchRoot ("dsh-m-$([guid]::NewGuid().ToString('N').Substring(0,8))")
$bin = "$armHome\bin"; $appdata = "$armHome\appdata"; $ud = "$armHome\user-data"
New-Item -ItemType Directory -Force $bin, $appdata, $ud | Out-Null
Set-Content -Encoding ascii -Path "$bin\pnpm.cmd" -Value "@echo off`r`n`"$RuntimeNode`" `"$RuntimePnpm`" %*`r`n"
$env:PATH = "$bin;$env:PATH"

# Build the desktop profile via the real plugin manager (the dsh CLI reserves
# 'desktop' for Electron), then mirror profiles/web with the desktop-host bundle
# inserted exactly as Desktop main.js's writeProfileBundles does.
Push-Location $Root
npm pack --ignore-scripts --pack-destination "$armHome" 2>$null | Out-Null
Pop-Location
$tgz = (Get-ChildItem "$armHome" -Filter 'dsh-wsl-workspace-*.tgz' | Select-Object -First 1).FullName
$env:DSH_HOME = $armHome
& $dshCli plugin --profile web add "$tgz" 2>&1 | Out-Null
if (-not (Test-Path "$armHome\profiles\web\package.json")) { throw 'web profile plugin install failed' }
$profDir = "$armHome\profiles\desktop"
New-Item -ItemType Directory -Force "$armHome\profiles" | Out-Null
& node -e "const fs=require('fs'); fs.cpSync(process.argv[1], process.argv[2], { recursive: true, verbatimSymlinks: true });" "$armHome\profiles\web" "$profDir"
$pkg = Get-Content "$profDir\package.json" -Raw | ConvertFrom-Json
$bundles = @($pkg.dsh.profile.bundles)
if ($bundles -notcontains '@deepseek-ai/dsh-desktop-host') {
  $idx = [Array]::LastIndexOf($bundles, '@deepseek-ai/dsh-web-app')
  if ($idx -lt 0) { $idx = $bundles.Count - 1 }
  $bundles = @($bundles[0..$idx]) + @('@deepseek-ai/dsh-desktop-host') + @($bundles[($idx + 1)..($bundles.Count - 1)])
}
$pkg.dsh.profile.bundles = $bundles
$pkg | ConvertTo-Json -Depth 10 | Set-Content "$profDir\package.json" -Encoding utf8
@"
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      l3stub:
        api: openai-completions
        baseURL: http://127.0.0.1:$stubPort/v1
        apiKeyEnv: DSH_L3_STUB_KEY
        models:
          - id: l3-stub
            contextWindow: 131072
            maxTokens: 8192
- id: agent-default-model
  name: '@deepseek-ai/dsh-agent-default-model'
  config:
    provider: l3stub
    model: l3-stub
- id: ui-settings-account
  name: '@deepseek-ai/dsh-client-ui-settings-account'
  config:
    version: 1
    step: done
"@ | Set-Content "$profDir\cordis.patch.yml" -Encoding utf8

$stubJob = Start-Job -ArgumentList $Root, $stubPort -ScriptBlock { param($Root,$stubPort) & node "$Root\acceptance\lib\model-stub.mjs" "--port=$stubPort" 2>&1 | Out-Null }
$desktopOut = "$armHome\desktop.out"
$desktopJob = Start-Job -ArgumentList $HostExe, $armHome, $appdata, $ud, $cdpPort, $desktopOut -ScriptBlock {
  param($exe, $armHome, $appdata, $ud, $cdpPort, $desktopOut)
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  $env:DSH_HOME = $armHome; $env:APPDATA = $appdata; $env:DSH_L3_STUB_KEY = 'stub-key'
  & $exe "--remote-debugging-port=$cdpPort" "--user-data-dir=$ud" 2>&1 | Out-File -FilePath $desktopOut -Encoding utf8
}

$targets = $null
for ($i = 0; $i -lt 90 -and -not $targets; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $t = Invoke-RestMethod -Uri "http://127.0.0.1:$cdpPort/json/list" -TimeoutSec 2
    if ($t -and ($t | Where-Object { $_.type -eq 'page' -and $_.url.StartsWith('dsh-app://') })) { $targets = $t }
  } catch {}
}
if (-not $targets) {
  foreach ($j in @($desktopJob, $stubJob)) { if ($j) { Stop-Job $j -ErrorAction SilentlyContinue; Remove-Job $j -Force -ErrorAction SilentlyContinue } }
  Stop-AcceptanceProcesses @($stubPort, $cdpPort)
  throw "Desktop Electron shell did not expose dsh-app:// page; log: $(Get-Content $desktopOut -Tail 12)"
}

$results = @()
try {
  $env:DSH_DRILL_CDP = "http://127.0.0.1:$cdpPort"
  $env:DSH_DRILL_STUB_URL = "http://127.0.0.1:$stubPort"
  $env:DSH_DRILL_HOME = $armHome
  $env:DSH_DRILL_USER_DATA = $ud
  $env:DSH_DRILL_ROOT = $Root
  $line = & node "$Root\acceptance\probes\m-desktop-e2e.mjs" 2>&1 | Select-Object -Last 1
  $probeCode = $LASTEXITCODE
  $reading = $line | ConvertFrom-Json -ErrorAction Stop
  if ($probeCode -ne 0) { $reading.ok = $false }
  $results += $reading
  "$($reading.id) | ok=$($reading.ok) | $(if($reading.ok){($reading.reading | ConvertTo-Json -Compress)}else{$reading.error; ($reading.reading | ConvertTo-Json -Compress -Depth 5)})"
  if ($reading.ok -ne $true -and (Test-Path "$armHome\logs")) {
    $latest = Get-ChildItem "$armHome\logs" -Filter 'startup-*.log' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($latest) {
      "=== desktop host startup log (wsl-workspace / web / error) ==="
      Select-String -Path $latest.FullName -Pattern 'wsl-workspace|webServer|route|405|error' -CaseSensitive:$false | Select-Object -First 25 | ForEach-Object { $_.Line.Trim().Substring(0,[Math]::Min(220,$_.Line.Trim().Length)) }
    }
  }
} finally {
  foreach ($j in @($desktopJob, $stubJob)) { if ($j) { Stop-Job $j -ErrorAction SilentlyContinue; Remove-Job $j -Force -ErrorAction SilentlyContinue } }
  Stop-AcceptanceProcesses @($stubPort, $cdpPort)
  Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'DeepSeek Harness.exe' -and $_.CommandLine -match [regex]::Escape($ud) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Remove-Item -Recurse -Force $armHome -ErrorAction SilentlyContinue
}

$resultsDir = "$Root\acceptance\results"
New-Item -ItemType Directory -Force $resultsDir | Out-Null
$report = "$resultsDir\m-$( (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH-mm-ss-fffZ') ).json"
Push-Location $Root
try {
  $payload = @{ before = ($before | ConvertFrom-Json); results = $results } | ConvertTo-Json -Depth 12 -Compress -EscapeHandling EscapeNonAscii
  $payload | & node acceptance/lib/desktop-evidence.mjs report $report
  if ($LASTEXITCODE -ne 0) { throw 'Cannot write Desktop evidence' }
} finally { Pop-Location }
$green = ($results | Where-Object { $_.ok -eq $true }).Count
"M: $green/$($results.Count) green; report: $report"
exit $(if ($results.Count -gt 0 -and $green -eq $results.Count) { 0 } else { 1 })
