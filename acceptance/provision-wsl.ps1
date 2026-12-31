param(
  [string]$Distro = 'Ubuntu-24.04',
  [ValidateSet(1, 2)][int]$WslVersion = 2,
  [ref]$WarmupJob
)
# ASCII-only helper: Vampire/setup-wsl does not take wsl-version; pin and verify explicitly.
$ErrorActionPreference = 'Stop'

$timer = [Diagnostics.Stopwatch]::StartNew()
$row = '^\s*(\*)?\s*' + [regex]::Escape($Distro) + '\s+.+?\s+([12])\s*$'
function Get-DistroState {
  $text = (wsl.exe -l -v | Out-String).Replace([string][char]0, '')
  if ($LASTEXITCODE) { throw "Cannot list WSL distributions (exit $LASTEXITCODE)" }
  foreach ($line in $text -split "`r?`n") {
    if ($line -match $row) {
      return [pscustomobject]@{ Version = [int]$Matches[2]; Default = $Matches[1] -eq '*' }
    }
  }
  throw "No WSL version reported for $Distro"
}

$before = Get-DistroState
$convert = $before.Version -ne $WslVersion
if ($convert) {
  # No pipe/redirect on wsl.exe: background WSL helpers can inherit stdout and hold EOF
  # forever. Start-Process -WaitForExit with no redirection waits only the child handle.
  $proc = Start-Process -FilePath wsl.exe -ArgumentList @('--set-version', $Distro, "$WslVersion") -WindowStyle Hidden -PassThru
  if (-not $proc.WaitForExit(180000)) {
    & taskkill.exe /PID $proc.Id /T /F 2>$null | Out-Null
    throw "wsl --set-version $Distro $WslVersion exceeded 180s"
  }
  $proc.Refresh()
  if ($proc.ExitCode -ne 0) { throw "wsl --set-version $Distro $WslVersion failed with exit $($proc.ExitCode)" }
}
# setup-wsl normally selected this distribution already. Recheck after conversion.
$current = if ($convert) { Get-DistroState } else { $before }
$setDefault = -not $current.Default
if ($setDefault) {
  wsl.exe --set-default $Distro | Out-Null
  if ($LASTEXITCODE) { throw "Cannot set $Distro as default (exit $LASTEXITCODE)" }
}
$after = if ($convert -and -not $setDefault) { $current } else { Get-DistroState }
if ($after.Version -ne $WslVersion -or -not $after.Default) {
  throw "$Distro is WSL$($after.Version), default=$($after.Default). Expected WSL$WslVersion as default."
}
Write-Output "provision-wsl: $Distro verified as WSL$WslVersion in $($timer.ElapsedMilliseconds) ms (convert=$convert, set-default=$setDefault)"

# Only the Windows checks worker can join a background warmup. Other workflows need
# a warm guest when this script returns, including WSL1 and fallback setup.
$warm = {
  param($Distro)
  $ErrorActionPreference = 'Stop'
  $timer = [Diagnostics.Stopwatch]::StartNew()
  wsl.exe -d $Distro -- bash -c 'mkdir -p /tmp/dsh-wsl-compat /tmp/dsh-wsl-relay-ws && (nohup sleep 2400 >/dev/null 2>&1 & echo kept-alive)' 2>&1 | Out-String -Stream
  if ($LASTEXITCODE) { throw "Cannot warm $Distro (exit $LASTEXITCODE)" }
  Write-Output "provision-wsl: warmup completed in $($timer.ElapsedMilliseconds) ms"
}
if ($null -eq $WarmupJob) {
  & $warm $Distro
} else {
  $WarmupJob.Value = Start-Job -Name warmup -WorkingDirectory $PWD -ArgumentList $Distro -ScriptBlock $warm
}
