param([string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path)

# D8 self-contained arm on npm-pinned dsh web + headless Edge (works locally and on hosted runners).
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\host-env.ps1')
. (Join-Path $PSScriptRoot 'lib\npm-host.ps1')
$hostInfo = Get-AcceptanceNpmHost $Root
$probe = Join-Path $Root 'acceptance\probes\p16-client-e2e.mjs'
$nodeBin = (Get-Command node).Source

function Invoke-Arm($srcRoot, $port, $cdp, $tag) {
  $armHome = Join-Path $ScratchRoot ("dsh-d8-$tag-$([guid]::NewGuid().ToString('N').Substring(0,6))")
  $bin = Join-Path $armHome 'bin'; $appdata = Join-Path $armHome 'appdata'
  New-Item -ItemType Directory -Force $bin, $appdata | Out-Null
  [Console]::Error.WriteLine("D8 ${tag}: package and install")
  Push-Location $srcRoot
  try { npm pack --ignore-scripts --pack-destination $armHome 2>$null | Out-Null } finally { Pop-Location }
  $tgz = (Get-ChildItem $armHome -Filter 'dsh-wsl-workspace-*.tgz' | Select-Object -First 1).FullName
  if (-not $tgz) { throw "npm pack produced no tarball in $srcRoot" }
  Install-AcceptancePlugin $armHome $bin $hostInfo.Node $hostInfo.Cli $tgz | Out-Null
  [Console]::Error.WriteLine("D8 ${tag}: start web host")
  $hostRun = Start-AcceptanceWebHost $hostInfo.Node $hostInfo.Cli $armHome $appdata $port $false $false
  $edgeProc = $null
  $probeProc = $null
  try {
    $url = Wait-AcceptanceWebUrl $hostRun $port
    $edgeProc = Start-Process -WindowStyle Hidden -FilePath $EdgeExe -ArgumentList @('--headless=new', '--disable-gpu', '--disable-sync', '--no-first-run', "--remote-debugging-port=$cdp", "--user-data-dir=$armHome\edge", 'about:blank') -WorkingDirectory $armHome -PassThru -RedirectStandardOutput "$armHome\edge.out" -RedirectStandardError "$armHome\edge.err"
    for ($i = 0; $i -lt 40; $i++) {
      try { $v = Invoke-RestMethod -Uri "http://127.0.0.1:$cdp/json/version" -TimeoutSec 2; if ($v) { break } } catch {}
      Start-Sleep -Milliseconds 500
    }
    $env:DSH_DRILL_HOST_URL = $url
    $env:DSH_DRILL_CDP = "http://127.0.0.1:$cdp"
    $env:DSH_DRILL_ROOT = $srcRoot
    [Console]::Error.WriteLine("D8 ${tag}: browser probe")
    $out = Join-Path $armHome 'probe.out'
    $err = Join-Path $armHome 'probe.err'
    $probeProc = Start-Process -WindowStyle Hidden -FilePath $nodeBin -ArgumentList @('"' + $probe + '"') -WorkingDirectory $srcRoot -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
    if (-not $probeProc.WaitForExit(180000)) {
      return [pscustomobject]@{ id = 'P16-CLIENT-E2E'; ok = $false; code = $null; timedOut = $true; error = 'probe exceeded 180s' }
    }
    $probeProc.WaitForExit() # drain redirected output
    $lines = @(Get-Content -LiteralPath $out -Encoding utf8)
    if ($lines.Count -ne 1) { throw "D8 $tag expected one probe reading" }
    $reading = $lines[0] | ConvertFrom-Json -ErrorAction Stop
    $reading | Add-Member -NotePropertyName code -NotePropertyValue $probeProc.ExitCode
    return $reading
  } finally {
    Stop-AcceptanceProcessTree $probeProc
    [Console]::Error.WriteLine("D8 ${tag}: cleanup")
    Stop-AcceptanceProcessTree $edgeProc
    Stop-AcceptanceProcessTree $hostRun.Process
    Stop-AcceptanceProcesses @($port, $cdp)
    Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'msedge.exe' -and $_.CommandLine -match "--remote-debugging-port=$cdp" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    foreach ($name in @('DSH_DRILL_HOST_URL', 'DSH_DRILL_CDP', 'DSH_DRILL_ROOT')) {
      [Environment]::SetEnvironmentVariable($name, $null, 'Process')
    }
    Remove-Item -LiteralPath $armHome -Recurse -Force -ErrorAction SilentlyContinue
  }
}

$ports = Get-FreeTcpPorts 6
$baseline = Invoke-Arm $Root $ports[0] $ports[1] 'base'
$genErr = Join-Path $ScratchRoot "d8-copy-$PID.err"
$env:DSH_DRILL_ROOT = $Root
$mutatedCopy = ((& $nodeBin (Join-Path $Root 'acceptance\lib\make-mutated-copy.mjs') 2>$genErr) | Out-String).Trim()
$genRc = $LASTEXITCODE
[Environment]::SetEnvironmentVariable('DSH_DRILL_ROOT', $null, 'Process')
if ($genRc -ne 0 -or -not (Test-Path -LiteralPath $mutatedCopy -PathType Container)) {
  throw "mutation copy failed rc=$genRc path='$mutatedCopy': $(Get-Content $genErr -Raw -ErrorAction SilentlyContinue)"
}
try {
  $mutated = Invoke-Arm $mutatedCopy $ports[2] $ports[3] 'mut'
} finally {
  & $nodeBin (Join-Path $Root 'acceptance\lib\remove-copy.mjs') $mutatedCopy 2>&1 | Out-Null
  $copyRemoved = $LASTEXITCODE -eq 0 -and -not (Test-Path -LiteralPath $mutatedCopy)
}
$restored = Invoke-Arm $Root $ports[4] $ports[5] 'restored'
$observed = $mutated.reading.sawMarker -eq $true -and $mutated.reading.matched -gt 0
$verdict = if (-not $copyRemoved -or -not $baseline.ok -or $baseline.code -ne 0 -or -not $restored.ok -or $restored.code -ne 0 -or -not $observed) { 'HARNESS_ERROR' }
  elseif ($mutated.ok -eq $false -and $mutated.code -eq 1 -and $mutated.assertion -eq 'healthy-strip' -and $mutated.reading.healthyErrors -gt 0) { 'CAUGHT' }
  else { 'MISSED' }
[pscustomobject]@{ id = 'D8'; verdict = $verdict; copyRemoved = $copyRemoved; baseline = $baseline; mutated = $mutated; restored = $restored } | ConvertTo-Json -Depth 8
exit $(if ($verdict -eq 'CAUGHT') { 0 } else { 1 })
