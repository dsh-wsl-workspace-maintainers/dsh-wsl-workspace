param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
  [switch]$PackagedRuntime,
  [switch]$SubprocessRealm,
  [string[]]$Only = @()
)

# L4 GUI E2E gate: S1 normal / S2 timeout / S3 cancel / S4 repeat / S5 truncation /
# S6 isolation / S7 advanced tools (search + interactive PTY).
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\l4-plan.ps1')
$probes = @(Get-L4Plan $Only)
. (Join-Path $PSScriptRoot 'lib\host-env.ps1')
. (Join-Path $PSScriptRoot 'lib\npm-host.ps1')
$ports = Get-FreeTcpPorts 3
$stubPort = $ports[0]; $port = $ports[1]; $cdpPort = $ports[2]

$armHome = Join-Path $ScratchRoot ("dsh-l4-$([guid]::NewGuid().ToString('N'))")
$bin = Join-Path $armHome 'bin'; $appdata = Join-Path $armHome 'appdata'
New-Item -ItemType Directory -Force $bin, $appdata | Out-Null

Push-Location $Root
try {
  npm pack --ignore-scripts --pack-destination "$armHome" 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'npm pack failed before L4' }
} finally { Pop-Location }
$tgz = (Get-ChildItem "$armHome" -Filter 'dsh-wsl-workspace-*.tgz' | Select-Object -First 1).FullName

$stubLog = Join-Path $armHome 'stub.log'
[Environment]::SetEnvironmentVariable('DSH_L3_STUB_LOG', $stubLog, 'Process')
$nodeBin = (Get-Command node).Source
$stubProc = Start-Process -FilePath $nodeBin -ArgumentList @((Join-Path $Root 'acceptance\lib\model-stub.mjs'), "--port=$stubPort") -WorkingDirectory $armHome -PassThru -RedirectStandardOutput "$armHome\stub.out" -RedirectStandardError "$armHome\stub.err"
[Environment]::SetEnvironmentVariable('DSH_L3_STUB_LOG', $null, 'Process')

$guest = $null; $savedTemp = $null; $hostRun = $null; $edgeProc = $null
try {
  if ($PackagedRuntime) {
    Install-AcceptancePnpmWrapper $bin | Out-Null
    $dshCli = Join-Path $Root 'ci\deps\node_modules\.bin\dsh.cmd'
    $env:PATH = "$bin;$env:PATH"; $env:DSH_HOME = $armHome
    Push-Location $armHome
    & $dshCli plugin --profile web add $tgz *> (Join-Path $armHome 'plugin-add-web.log')
    Pop-Location
    if ($LASTEXITCODE -ne 0) { throw 'Packaged profile plugin add failed' }
    $nodeExe = $script:RuntimeNode; $cliPath = $script:HostCli
  } else {
    $hostInfo = Get-AcceptanceNpmHost $Root
    Install-AcceptancePlugin $armHome $bin $hostInfo.Node $hostInfo.Cli $tgz | Out-Null
    $nodeExe = $hostInfo.Node; $cliPath = $hostInfo.Cli
  }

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
"@ | Set-Content -Path "$armHome\profiles\web\cordis.patch.yml" -Encoding utf8

  $trace = Join-Path $armHome 'session-launches.jsonl'
  # Keep host, Edge and probe scratch files private to this invocation.
  # Install first so the shared pnpm store stays warm between serial arms.
  $scratch = Join-Path $armHome 'tmp'
  New-Item -ItemType Directory -Path $scratch -ErrorAction Stop | Out-Null
  $savedTemp = @{ TEMP = $env:TEMP; TMP = $env:TMP; TMPDIR = $env:TMPDIR }
  $env:TEMP = $env:TMP = $env:TMPDIR = $scratch
  $hostRun = Start-AcceptanceWebHost $nodeExe $cliPath $armHome $appdata $port ([bool]$PackagedRuntime) ([bool]$SubprocessRealm) 'stub-key' $trace
  $url = Wait-AcceptanceWebUrl $hostRun $port

  $edgeProc = Start-Process -FilePath $EdgeExe -ArgumentList @('--headless=new', '--disable-gpu', '--disable-sync', '--no-first-run', "--remote-debugging-port=$cdpPort", "--user-data-dir=$armHome\edge", $url) -WorkingDirectory $armHome -PassThru -RedirectStandardOutput "$armHome\edge.out" -RedirectStandardError "$armHome\edge.err"
  for ($i = 0; $i -lt 40; $i++) {
    try { $v = Invoke-RestMethod -Uri "http://127.0.0.1:$cdpPort/json/version" -TimeoutSec 2; if ($v) { break } } catch {}
    Start-Sleep -Milliseconds 500
  }

  $env:DSH_DRILL_LAUNCHES = $trace
  $env:DSH_DRILL_EXPECT_REALM = if ($SubprocessRealm) { '1' } else { '0' }
  $env:DSH_DRILL_ROOT = $Root
  $env:DSH_DRILL_HOME = $armHome
  $env:DSH_DRILL_HOST_URL = $url
  $env:DSH_DRILL_CDP = "http://127.0.0.1:$cdpPort"
  $env:DSH_DRILL_STUB_URL = "http://127.0.0.1:$stubPort"
  # Keep /tmp fixtures alive across browser navigation and composer waits.
  # A detached warmup from another step may have ended before this suite.
  # This is a separate oracle process, never a launcher inside the web host.
  $start = [System.Diagnostics.ProcessStartInfo]::new('wsl.exe')
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  foreach ($arg in @('-d', ($env:DSH_DRILL_DISTRO ?? 'Ubuntu'), '-e', 'bash', '-c', 'echo ready; read -r -t 1800')) {
    $start.ArgumentList.Add($arg)
  }
  $guest = [System.Diagnostics.Process]::Start($start)
  $ready = $guest.StandardOutput.ReadLineAsync()
  if (!$ready.Wait(30000) -or $ready.Result -ne 'ready' -or $guest.HasExited) {
    throw 'L4 guest did not become active'
  }
  $results = @(Invoke-L4Plan $probes {
    param($file, $seconds)
    $row = Invoke-AcceptanceProbe $nodeBin (Join-Path $Root "acceptance\probes\$file") $seconds $Root
    if ($guest.HasExited) { throw "L4 guest exited during $file" }
    $row
  })
} finally {
  if ($savedTemp) {
    foreach ($key in $savedTemp.Keys) { [Environment]::SetEnvironmentVariable($key, $savedTemp[$key], 'Process') }
  }
  if ($guest) {
    $guest.StandardInput.Close()
    if (!$guest.WaitForExit(3000)) { Stop-AcceptanceProcessTree $guest }
    $guest.Dispose()
  }
  Stop-AcceptanceProcessTree $edgeProc
  Stop-AcceptanceProcessTree $hostRun.Process
  Stop-AcceptanceProcessTree $stubProc
  Stop-AcceptanceProcesses @($port, $stubPort, $cdpPort)
  Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'msedge.exe' -and $_.CommandLine -match "--remote-debugging-port=$cdpPort" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  foreach ($name in @('DSH_DRILL_LAUNCHES', 'DSH_DRILL_EXPECT_REALM', 'DSH_DRILL_HOME', 'DSH_DRILL_HOST_URL', 'DSH_DRILL_CDP', 'DSH_DRILL_STUB_URL', 'DSH_DRILL_ROOT')) {
    [Environment]::SetEnvironmentVariable($name, $null, 'Process')
  }
  # Upload only the structured report. Host logs can contain the disposable login URL.
  Remove-Item -LiteralPath $armHome -Recurse -Force -ErrorAction SilentlyContinue
}

$resultsDir = Join-Path $Root 'acceptance\results'
New-Item -ItemType Directory -Force $resultsDir | Out-Null
$report = Join-Path $resultsDir ("l4-{0}.json" -f ((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH-mm-ss-fffZ')))
@{ at = (Get-Date).ToUniversalTime().ToString('o'); layer = 'L4'; planned = $probes.Count; subprocessRealm = [bool]$SubprocessRealm; runtime = $(if ($PackagedRuntime) { 'packaged' } else { 'npm' }); results = $results } | ConvertTo-Json -Depth 8 | Out-File -FilePath $report -Encoding utf8
$green = @($results | Where-Object { $_.ok -eq $true }).Count
"L4: $green/$($probes.Count) green ($($results.Count) attempted); report: $report"
exit $(if (Test-L4Complete $results $probes.Count) { 0 } else { 1 })
