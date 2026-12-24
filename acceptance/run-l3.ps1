param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
  [switch]$PackagedRuntime
)

# L3 gate (real host + real WSL, no browser): P11A / P11 / P12 / P14.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\host-env.ps1')
. (Join-Path $PSScriptRoot 'lib\npm-host.ps1')
$port = (Get-FreeTcpPorts 1)[0]

$armHome = Join-Path $ScratchRoot ("dsh-l3-$([guid]::NewGuid().ToString('N').Substring(0,8))")
$bin = Join-Path $armHome 'bin'; $appdata = Join-Path $armHome 'appdata'
New-Item -ItemType Directory -Force $bin, $appdata | Out-Null

Push-Location $Root
try {
  npm pack --ignore-scripts --pack-destination "$armHome" 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'npm pack failed before L3' }
} finally { Pop-Location }
$tgz = (Get-ChildItem "$armHome" -Filter 'dsh-wsl-workspace-*.tgz' | Select-Object -First 1).FullName

if ($PackagedRuntime) {
  Install-AcceptancePnpmWrapper $bin | Out-Null
  $dshCli = Join-Path $Root 'ci\deps\node_modules\.bin\dsh.cmd'
  $env:PATH = "$bin;$env:PATH"; $env:DSH_HOME = $armHome
  Push-Location $armHome
  & $dshCli plugin --profile web add $tgz *> (Join-Path $armHome 'plugin-add-web.log')
  Pop-Location
  if ($LASTEXITCODE -ne 0) { throw 'Packaged profile plugin add failed' }
  $hostRun = Start-AcceptanceWebHost $script:RuntimeNode $script:HostCli $armHome $appdata $port $true $true
} else {
  $hostInfo = Get-AcceptanceNpmHost $Root
  Install-AcceptancePlugin $armHome $bin $hostInfo.Node $hostInfo.Cli $tgz | Out-Null
  $hostRun = Start-AcceptanceWebHost $hostInfo.Node $hostInfo.Cli $armHome $appdata $port $false $true
}

$results = @()
try {
  $url = Wait-AcceptanceWebUrl $hostRun $port
  $env:DSH_DRILL_ROOT = $Root
  $env:DSH_DRILL_HOST_URL = $url
  $env:DSH_DRILL_HOME = $armHome
  $probes = @('p11a-host-absence.mjs', 'p11-host-load.mjs', 'p12-workspace-state.mjs', 'p14-subprocess.mjs')
  $results = @()
  foreach ($p in $probes) {
    $reading = Invoke-AcceptanceProbe $script:RuntimeNode (Join-Path $Root "acceptance\probes\$p") 120 $Root
    $results += $reading
    "$($reading.id) | ok=$($reading.ok) | $(if($reading.ok){($reading.reading | ConvertTo-Json -Compress)}else{$reading.error})"
  }
} finally {
  Stop-AcceptanceProcessTree $hostRun.Process
  Stop-AcceptanceProcesses @($port)
  [Environment]::SetEnvironmentVariable('DSH_DRILL_HOST_URL', $null, 'Process')
  [Environment]::SetEnvironmentVariable('DSH_DRILL_HOME', $null, 'Process')
  [Environment]::SetEnvironmentVariable('DSH_DRILL_ROOT', $null, 'Process')
  if (Test-Path $armHome) {
    $keep = Join-Path $Root 'acceptance\results\last-l3-web.out'
    if (Test-Path $hostRun.StdOut) { Copy-Item $hostRun.StdOut $keep -Force -ErrorAction SilentlyContinue }
    if (Test-Path $hostRun.StdErr) { Copy-Item $hostRun.StdErr (Join-Path $Root 'acceptance\results\last-l3-web.err') -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $armHome -Recurse -Force -ErrorAction SilentlyContinue
  }
}

$resultsDir = Join-Path $Root 'acceptance\results'
New-Item -ItemType Directory -Force $resultsDir | Out-Null
$report = Join-Path $resultsDir ("l3-{0}.json" -f ((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH-mm-ss-fffZ')))
@{ at = (Get-Date).ToUniversalTime().ToString('o'); layer = 'L3'; runtime = $(if ($PackagedRuntime) { 'packaged' } else { 'npm' }); results = $results } | ConvertTo-Json -Depth 8 | Out-File -FilePath $report -Encoding utf8
$green = @($results | Where-Object { $_.ok -eq $true }).Count
"L3: $green/$($results.Count) green; report: $report"
exit $(if ($results.Count -gt 0 -and $green -eq $results.Count) { 0 } else { 1 })
