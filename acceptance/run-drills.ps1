param([string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path)

# Authoritative detection-strength gate: D8 browser arm first, then D1-D7 mutation arms.
$ErrorActionPreference = 'Continue'
$resultsDir = Join-Path $Root 'acceptance\results'
New-Item -ItemType Directory -Force $resultsDir | Out-Null
$stamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH-mm-ss-fffZ')
$d8File = Join-Path $resultsDir "d8-$stamp.json"

& "$Root\acceptance\d8-arm.ps1" -Root $Root | Out-File -FilePath $d8File -Encoding utf8
$d8Text = Get-Content $d8File -Raw
try { $d8 = $d8Text | ConvertFrom-Json } catch { $d8 = $null }
"D8 arm: $(if($d8){$d8.verdict}else{'HARNESS_ERROR'})"
if (-not $d8 -or $d8.verdict -ne 'CAUGHT') {
  Get-Content $d8File -Tail 30
  "D8 arm did not complete cleanly; refusing to run the remaining drills."
  exit 1
}
$env:DSH_DRILL_ROOT = $Root
$env:DSH_DRILL_HOST_URL = ''
$env:DSH_DRILL_CDP = ''
& node (Join-Path $Root 'acceptance\drills.mjs') "--d8-from=$d8File" 2>&1
$drillRc = $LASTEXITCODE
exit $(if ($drillRc -eq 0 -and $d8.verdict -eq 'CAUGHT') { 0 } else { 1 })
