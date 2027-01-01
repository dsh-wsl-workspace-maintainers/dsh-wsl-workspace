# Only a clean negative control can mean the mutation was missed.
function Get-D8Verdict($Baseline, $Mutated, $Restored, [bool]$CopyRemoved) {
  if (!$CopyRemoved) { return 'HARNESS_ERROR' }
  foreach ($row in $Baseline, $Mutated, $Restored) {
    if ($row.id -cne 'P16-CLIENT-E2E' -or $row.skipped -or $row.timedOut -or $row.ok -isnot [bool] -or
        $row.reading.sawMarker -isnot [bool] -or !$row.reading.sawMarker -or $row.reading.matched -le 0 -or
        $row.reading.messages -ne 0) { return 'HARNESS_ERROR' }
  }
  foreach ($row in $Baseline, $Restored) {
    if (!$row.ok -or $row.code -ne 0 -or $row.reading.healthyErrors -ne 0 -or $row.assertion -or $row.error) {
      return 'HARNESS_ERROR'
    }
  }
  if (!$Mutated.ok -and $Mutated.code -eq 1 -and $Mutated.assertion -ceq 'healthy-strip' -and $Mutated.reading.healthyErrors -gt 0) {
    return 'CAUGHT'
  }
  if ($Mutated.ok -and $Mutated.code -eq 0 -and !$Mutated.assertion -and !$Mutated.error -and $Mutated.reading.healthyErrors -eq 0) {
    return 'MISSED'
  }
  return 'HARNESS_ERROR'
}
