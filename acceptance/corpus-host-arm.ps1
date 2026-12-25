param([string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path)

# Self-contained npm-web host arm for corpus-drills.mjs. P12 (#129) needs a real
# host route, so the drill runs with the same host shape as D8/L3.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\host-env.ps1')
. (Join-Path $PSScriptRoot 'lib\npm-host.ps1')

$hostInfo = Get-AcceptanceNpmHost $Root
$armHome = Join-Path $ScratchRoot ("dsh-corpus-$([guid]::NewGuid().ToString('N').Substring(0,6))")
$bin = Join-Path $armHome 'bin'
$appdata = Join-Path $armHome 'appdata'
New-Item -ItemType Directory -Force $bin, $appdata | Out-Null
$port = (Get-FreeTcpPorts 1)[0]
$nodeBin = (Get-Command node).Source

Push-Location $Root
try { npm pack --ignore-scripts --pack-destination $armHome 2>$null | Out-Null } finally { Pop-Location }
$tgz = (Get-ChildItem $armHome -Filter 'dsh-wsl-workspace-*.tgz' | Select-Object -First 1).FullName
if (-not $tgz) { throw "npm pack produced no tarball in $Root" }
Install-AcceptancePlugin $armHome $bin $hostInfo.Node $hostInfo.Cli $tgz | Out-Null
$hostRun = $null
try {
  $hostRun = Start-AcceptanceWebHost $hostInfo.Node $hostInfo.Cli $armHome $appdata $port $false $false
  $url = Wait-AcceptanceWebUrl $hostRun $port
  $env:DSH_DRILL_HOST_URL = $url
  $env:DSH_DRILL_HOME = $armHome
  $env:DSH_DRILL_ROOT = $Root
  & $nodeBin (Join-Path $Root 'acceptance\corpus-drills.mjs') 2>&1
  $rc = $LASTEXITCODE
} finally {
  if ($hostRun) { Stop-AcceptanceProcessTree $hostRun.Process }
  Stop-AcceptanceProcesses @($port)
  foreach ($name in @('DSH_DRILL_HOST_URL', 'DSH_DRILL_HOME', 'DSH_DRILL_ROOT')) {
    [Environment]::SetEnvironmentVariable($name, $null, 'Process')
  }
  Remove-Item -LiteralPath $armHome -Recurse -Force -ErrorAction SilentlyContinue
}
exit $rc
