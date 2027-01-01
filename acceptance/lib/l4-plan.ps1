# The browser and the isolated subprocess arm share this plan and verdict.
function Get-L4Plan([string[]]$Only) {
  $probes = @(
    'p16-s1-normal.mjs', 'p16-s2-timeout.mjs', 'p16-s3-cancel.mjs', 'p16-s4-repeat.mjs',
    'p16-s5-truncation.mjs', 'p16-s6-isolation.mjs', 'p16-s7-tools.mjs'
  )
  if ($Only.Count) {
    $probes = @($probes | Where-Object { $Only -contains $_ })
    if ($probes.Count -ne $Only.Count) { throw 'Unknown or duplicate L4 scenario' }
  }
  return $probes
}

# Each fresh browser establishes the workspace first. S6 and S7 use
# different hosts so a late session in one cannot consume the other's turn.
function Get-L4Group([string]$Group) {
  $plan = @(Get-L4Plan)
  switch -CaseSensitive ($Group) {
    'S1-S2-S3-S7' { return $plan[0,1,2,6] }
    'S1-S4-S5-S6' { return $plan[0,3,4,5] }
    default { throw 'Unknown L4 group' }
  }
}

function Invoke-L4Plan([string[]]$Probes, [scriptblock]$RunProbe, [switch]$Annotate) {
  foreach ($p in $Probes) {
    $budget = if ($p -eq 'p16-s7-tools.mjs') { 320 } elseif ($p -eq 'p16-s6-isolation.mjs') { 280 } else { 150 }
    $reading = & $RunProbe $p $budget
    $expected = [IO.Path]::GetFileNameWithoutExtension($p).Substring(4).ToUpperInvariant()
    if ($reading -is [array] -or $reading.id -isnot [string] -or $reading.id -cne $expected -or $reading.ok -isnot [bool] -or $reading.skipped) {
      $reading = [pscustomobject]@{ id = $expected; ok = $false; error = 'Missing, skipped or mismatched L4 result' }
    }
    Write-Host "$expected | ok=$($reading.ok)"
    if ($Annotate -and !$reading.ok) { Write-Host "::error title=L4 $expected failed::Inspect the structured L4 report. Begin diagnosis now." }
    $reading
    # S1 establishes that the installed shell is in this workspace. Keep its
    # failed reading, then let the caller's finally block release the guest.
    if ($expected -eq 'S1-NORMAL' -and !$reading.ok) { break }
  }
}

function Test-L4Complete([object[]]$Results, [int]$Planned) {
  return $Planned -gt 0 -and $Results.Count -eq $Planned -and
    @($Results | Where-Object { $_.ok -is [bool] -and $_.ok -and !$_.skipped }).Count -eq $Planned
}

function Read-L4TerminalProgress([string]$Json) {
  $values = $Json | ConvertFrom-Json -ErrorAction Stop
  $elapsed = @{}
  foreach ($key in 'open','readable','send','marker','ui') {
    $value = $values.$key
    if ($value -is [long] -and $value -ge 0 -and $value -le 320000) { $elapsed[$key] = $value }
  }
  return @{ stage = 'outer-timeout'; elapsedMs = $elapsed }
}
