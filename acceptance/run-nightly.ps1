param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
  [switch]$WithHost
)

# Nightly extension: P1-P8 + P2B + P9/P10/P13/P15/P17 + races + contract drift,
# optionally full L3/L4 host arms. WSL1/WSL2 selection is the caller's job
# (acceptance-nightly.yml); this script records the version it actually ran on.
$ErrorActionPreference = 'Continue'
$env:DSH_DRILL_ROOT = $Root

$wslRaw = (wsl.exe --version 2>&1 | Out-String).Replace("`0", '')
$wslVersion = if ($wslRaw -match '(\d+\.\d+\.\d+\.\d+)') { $Matches[1] } else { 'unknown' }
"nightly WSL version: $wslVersion"

$plain = @(
  @{ id = 'DRIFT'; file = 'nightly-drift.mjs'; args = @() },
  @{ id = 'P1-ARGV-EXIT'; file = 'probes/p1-argv-exit.mjs'; args = @() },
  @{ id = 'P2-ENCODING'; file = 'probes/p2-encoding.mjs'; args = @() },
  @{ id = 'P2B-UTF8-ENV'; file = 'probes/p2b-utf8-env.mjs'; args = @() },
  @{ id = 'P3-TRUNCATION'; file = 'probes/p3-truncation.mjs'; args = @() },
  @{ id = 'P4-STDIN'; file = 'probes/p4-stdin.mjs'; args = @() },
  @{ id = 'P5-CWD'; file = 'probes/p5-cwd.mjs'; args = @() },
  @{ id = 'P6-TERMINATION'; file = 'probes/p6-termination.mjs'; args = @() },
  @{ id = 'P7-CLEANUP'; file = 'probes/p7-cleanup.mjs'; args = @() },
  @{ id = 'P8-ISOLATION'; file = 'probes/p8-isolation.mjs'; args = @() },
  @{ id = 'P9-DRIVE-CWD'; file = 'probes/p9-drive-cwd.mjs'; args = @() },
  @{ id = 'P10-SKILLS'; file = 'probes/p10-skills.mjs'; args = @() },
  @{ id = 'P13-JOBS'; file = 'probes/p13-jobs.mjs'; args = @() },
  @{ id = 'P15-WATCH'; file = 'probes/p15-watch.mjs'; args = @() },
  @{ id = 'P17-PTY-RELAY'; file = 'probes/p17-pty-relay.mjs'; args = @() },
  @{ id = 'RACES'; file = 'nightly-races.mjs'; args = @('--runs=60') },
  @{ id = 'RACES-DISPOSE'; file = 'nightly-races.mjs'; args = @('--runs=12', '--phase=dispose') }
)

$results = @()
foreach ($item in $plain) {
  $output = & node "$Root\acceptance\$($item.file)" @($item.args) 2>&1
  $nativeRc = $LASTEXITCODE
  $line = ($output | Where-Object { $_ -is [string] -and $_.TrimStart().StartsWith('{') } | Select-Object -Last 1)
  if ($line) {
    $reading = $line | ConvertFrom-Json
    $ok = ($reading.ok -eq $true) -and ($reading.skipped -ne $true) -and ($nativeRc -eq 0)
    $results += @{ id = $reading.id; ok = $ok; nativeRc = $nativeRc; error = $(if ($ok) { $null } else { $reading.error ?? "native exit $nativeRc" }); reading = $reading.reading }
    "$($reading.id) | ok=$ok | $(if($ok){'green'}else{$results[-1].error})"
  } else {
    $results += @{ id = $item.id; ok = $false; nativeRc = $nativeRc; error = ($output -join ' ').Trim() }
    "$($item.id) | ok=False | $output"
  }
}

$hostExit = 0
if ($WithHost) {
  & pwsh -NoProfile -File "$Root\acceptance\run-l3.ps1" -Root $Root 2>&1 | ForEach-Object { "$_" }
  $hostExit += $LASTEXITCODE
  & pwsh -NoProfile -File "$Root\acceptance\run-l4.ps1" -Root $Root 2>&1 | ForEach-Object { "$_" }
  $hostExit += $LASTEXITCODE
}

$resultsDir = "$Root\acceptance\results"
New-Item -ItemType Directory -Force $resultsDir | Out-Null
$report = "$resultsDir\nightly-wsl$wslVersion-$( (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH-mm-ss-fffZ') ).json"
@{ at = (Get-Date).ToUniversalTime().ToString('o'); wslVersion = $wslVersion; withHost = [bool]$WithHost; hostExit = $hostExit; results = $results } | ConvertTo-Json -Depth 8 | Out-File -FilePath $report -Encoding utf8
$green = ($results | Where-Object { $_.ok -eq $true }).Count
"nightly: $green/$($results.Count) green (wsl$wslVersion); hostExit=$hostExit; report: $report"
exit $(if ($green -eq $results.Count -and $hostExit -eq 0) { 0 } else { 1 })
