param(
  [string]$Distro = 'Ubuntu-24.04',
  [ValidateSet(1, 2)][int]$WslVersion = 2
)
# ASCII-only helper: Vampire/setup-wsl does not take wsl-version; pin and verify explicitly.
$ErrorActionPreference = 'Stop'

function Get-DistroWslVersion {
  $text = (wsl.exe -l -v | Out-String).Replace([string][char]0, '')
  $line = ($text -split "`r?`n") | Where-Object { $_ -like "*$Distro*" } | Select-Object -First 1
  if ($line -match '\s([12])\s*$') { return [int]$Matches[1] }
  return 0
}

$before = Get-DistroWslVersion
if ($before -ne $WslVersion) {
  wsl.exe --set-version $Distro "$WslVersion" 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "wsl --set-version $Distro $WslVersion failed with exit $LASTEXITCODE" }
}
wsl.exe --set-default $Distro | Out-Null
$after = Get-DistroWslVersion
if ($after -ne $WslVersion) {
  $raw = (wsl.exe -l -v | Out-String).Replace([string][char]0, '')
  throw "Distro $Distro is WSL$after, expected WSL$WslVersion. Raw list:`n$raw"
}
wsl.exe -d $Distro -- bash -c 'mkdir -p /tmp/dsh-wsl-compat /tmp/dsh-wsl-relay-ws; (nohup sleep 2400 >/dev/null 2>&1 & echo kept-alive)'
Write-Output "provision-wsl: $Distro verified as WSL$WslVersion and set default"
