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

function Invoke-L4Plan([string[]]$Probes, [scriptblock]$RunProbe) {
  foreach ($p in $Probes) {
    $budget = if ($p -eq 'p16-s7-tools.mjs') { 320 } elseif ($p -eq 'p16-s6-isolation.mjs') { 280 } else { 150 }
    $reading = & $RunProbe $p $budget
    $expected = [IO.Path]::GetFileNameWithoutExtension($p).Substring(4).ToUpperInvariant()
    if ($reading.id -cne $expected -or $reading.ok -isnot [bool] -or $reading.skipped) {
      $reading = [pscustomobject]@{ id = $expected; ok = $false; error = 'Missing, skipped or mismatched L4 result' }
    }
    Write-Host "$($reading.id) | ok=$($reading.ok) | $(if($reading.ok){($reading.reading | ConvertTo-Json -Compress)}else{$reading.error})"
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
