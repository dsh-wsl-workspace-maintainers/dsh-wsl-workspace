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
  # No pipe/redirect on wsl.exe: background WSL helpers can inherit stdout and hold EOF
  # forever. Start-Process -WaitForExit with no redirection waits only the child handle.
  $proc = Start-Process -FilePath wsl.exe -ArgumentList @('--set-version', $Distro, "$WslVersion") -PassThru
  if (-not $proc.WaitForExit(180000)) {
    & taskkill.exe /PID $proc.Id /T /F 2>$null | Out-Null
    throw "wsl --set-version $Distro $WslVersion exceeded 180s"
  }
  $proc.Refresh()
  if ($proc.ExitCode -ne 0) { throw "wsl --set-version $Distro $WslVersion failed with exit $($proc.ExitCode)" }
}
wsl.exe --set-default $Distro | Out-Null
$after = Get-DistroWslVersion
if ($after -ne $WslVersion) {
  $raw = (wsl.exe -l -v | Out-String).Replace([string][char]0, '')
  throw "Distro $Distro is WSL$after, expected WSL$WslVersion. Raw list:`n$raw"
}
wsl.exe -d $Distro -- bash -c 'mkdir -p /tmp/dsh-wsl-compat /tmp/dsh-wsl-relay-ws; (nohup sleep 2400 >/dev/null 2>&1 & echo kept-alive)'
Write-Output "provision-wsl: $Distro verified as WSL$WslVersion and set default"
