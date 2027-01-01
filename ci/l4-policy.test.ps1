# No host-env, WSL, browser or external services.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../acceptance/lib/l4-plan.ps1')
$all = @(Get-L4Plan)
$single = @(Get-L4Plan @('p16-s1-normal.mjs'))
$groups = @('S1-S2-S3-S7','S1-S4-S5-S6')
$coverage = foreach ($group in $groups) {
  $part = @(Get-L4Group $group)
  if ($part.Count -ne 4 -or $part[0] -ne $all[0]) { throw 'Each browser must start with S1' }
  if ((($part | ForEach-Object { $_.Substring(4,2).ToUpperInvariant() }) -join '-') -cne $group) { throw 'Browser group does not match its receipt' }
  Get-L4Plan $part
}
if (Compare-Object ($all + $all[0]) $coverage) { throw 'Missing or duplicate release scenario' }

if ($all.Count -ne 7 -or $single.Count -ne 1 -or $single[0] -ne $all[0]) { throw 'Incomplete scenario plan' }
foreach ($bad in 'wrong.mjs', $all[0]) {
  $rejected = $false
  try { Get-L4Plan @($all[0], $bad) } catch { $rejected = $_.Exception.Message -like 'Unknown or duplicate*' }
  if (!$rejected) { throw 'Invalid selection accepted' }
}
$ids = 'S1-NORMAL', 'S2-TIMEOUT', 'S3-CANCEL', 'S4-REPEAT', 'S5-TRUNCATION', 'S6-ISOLATION', 'S7-TOOLS'
$budgets = 150, 150, 150, 150, 150, 280, 320
$green = {
  param($file, $seconds)
  $index = [array]::IndexOf($all, $file)
  if ($index -lt 0 -or $seconds -ne $budgets[$index]) { throw 'Unexpected scenario or timeout' }
  [pscustomobject]@{ id = $ids[$index]; ok = $true }
}
$rows = @(Invoke-L4Plan $all $green)
if (!(Test-L4Complete $rows 7) -or (Test-L4Complete $rows 8) -or (Test-L4Complete @() 0)) { throw 'Invalid full verdict' }
if (!(Test-L4Complete @(Invoke-L4Plan $single $green) 1)) { throw 'Invalid isolated S1 verdict' }
foreach ($bad in @(
  @{id='S1-NORMAL';ok=$false}, @{id='S1-NORMAL';ok='true'}, @{id='S1-NORMAL';ok=$true;skipped=$true},
  @{id='S2-TIMEOUT';ok=$true}, @{}
)) {
  $red = @(Invoke-L4Plan $all { if ($args[0] -ne $all[0]) { throw 'Ran after failed S1' }; $bad })
  if ($red.Count -ne 1 -or (Test-L4Complete $red 1) -or (Test-L4Complete $red 7)) { throw 'S1 failure accepted' }
}
$later = @(Invoke-L4Plan $all {
  param($file, $seconds)
  $row = & $green $file $seconds
  if ($file -eq $all[2]) { $row.ok = $false }
  $row
})
if ($later.Count -ne 7 -or (Test-L4Complete $later 7)) { throw 'Lost cancellation failure or later diagnostics' }
'L4 offline plan passed'

. (Join-Path $PSScriptRoot '../acceptance/lib/d8-verdict.ps1')
$base = @{ id='P16-CLIENT-E2E'; ok=$true; code=0; reading=@{ sawMarker=$true; matched=1; healthyErrors=0; messages=0 } }
$target = @{ id='P16-CLIENT-E2E'; ok=$false; code=1; assertion='healthy-strip'
  reading=@{ sawMarker=$true; matched=1; healthyErrors=1; messages=0 } }
if ((Get-D8Verdict $base $target $base $true) -ne 'CAUGHT') { throw 'D8 target missed' }
if ((Get-D8Verdict $base $base $base $true) -ne 'MISSED') { throw 'D8 undetected mutation misclassified' }
foreach ($bad in @(@{}, ($target + @{timedOut=$true}), ($base + @{skipped=$true}), ($base + @{error='probe'}))) {
  if ((Get-D8Verdict $base $bad $base $true) -ne 'HARNESS_ERROR') { throw 'D8 harness failure misclassified' }
}
if ((Get-D8Verdict $base $target $base $false) -ne 'HARNESS_ERROR' -or
    (Get-D8Verdict $base $target $target $true) -ne 'HARNESS_ERROR') { throw 'D8 restoration ignored' }
$target.reading.messages = 1
if ((Get-D8Verdict $base $target $base $true) -ne 'HARNESS_ERROR') { throw 'D8 unrelated client error counted' }
$kept = Read-L4TerminalProgress '{"open":33,"readable":null,"send":-1,"marker":"text","ui":320001,"other":1}'
if ($kept.elapsedMs.Count -ne 1 -or $kept.elapsedMs.open -ne 33) { throw 'S7 timeout diagnostic filter' }
'Offline D8 and S7 policy passed'

# A ready sidebar can belong to a fallback preset. Start warming during
# installation, then require the real ready line before the host boots.
$runner = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../acceptance/run-l4.ps1')
$offset = -1
foreach ($phase in @('$guest = [System.Diagnostics.Process]::Start($start)',
    '$ready = $guest.StandardOutput.ReadLineAsync()', 'Install-AcceptancePlugin ',
    'if (!$ready.Wait(30000) -or $ready.Result -ne ''ready'' -or $guest.HasExited)',
    '$hostRun = Start-AcceptanceWebHost ', '$results = @(Invoke-L4Plan ', '$guest.StandardInput.Close()')) {
  $at = $runner.IndexOf($phase, [StringComparison]::Ordinal)
  if ($at -le $offset) { throw 'Guest startup, host boot and guest cleanup must be ordered' }
  $offset = $at
}
