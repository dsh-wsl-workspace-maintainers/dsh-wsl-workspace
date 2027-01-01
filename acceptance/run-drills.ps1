param([string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path)

# Authoritative detection-strength gate: D8 browser arm first, then D1-D7 mutation arms.
$ErrorActionPreference = 'Continue'
$resultsDir = Join-Path $Root 'acceptance\results'
New-Item -ItemType Directory -Force $resultsDir | Out-Null
$stamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH-mm-ss-fffZ')
$d8File = Join-Path $resultsDir "d8-$stamp.json"

try {
  & (Join-Path $Root 'acceptance/d8-arm.ps1') -Root $Root | Out-File -FilePath $d8File -Encoding utf8
  $d8Code = $LASTEXITCODE
  $d8 = Get-Content -LiteralPath $d8File -Raw | ConvertFrom-Json -ErrorAction Stop
  $d8 | Add-Member -NotePropertyName code -NotePropertyValue $d8Code
  $d8 | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $d8File -Encoding utf8
} catch { $d8 = $null }
if (-not $d8 -or $d8.verdict -notin @('CAUGHT', 'MISSED', 'HARNESS_ERROR')) {
  $d8 = [pscustomobject]@{id='D8'; verdict='HARNESS_ERROR'}
  $d8 | ConvertTo-Json | Set-Content -LiteralPath $d8File -Encoding utf8
}
"D8 arm: $($d8.verdict)"
if ($d8.verdict -ne 'CAUGHT') {
  Write-Host "::error title=D8 $($d8.verdict)::Check baseline, mutation and restore separately. D1-D7 will continue."
}
# Always collect the independent D1-D7 readings. The aggregate must still fail on D8.
$env:DSH_DRILL_ROOT = $Root
$env:DSH_DRILL_HOST_URL = ''
$env:DSH_DRILL_CDP = ''
& node (Join-Path $Root 'acceptance\drills.mjs') "--d8-from=$d8File" 2>&1
$drillRc = $LASTEXITCODE
exit $(if ($drillRc -eq 0 -and $d8.verdict -eq 'CAUGHT') { 0 } else { 1 })
