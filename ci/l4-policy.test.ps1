# No host-env, WSL, browser or external services.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../acceptance/lib/l4-plan.ps1')
$all = @(Get-L4Plan)
$single = @(Get-L4Plan @('p16-s1-normal.mjs'))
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
