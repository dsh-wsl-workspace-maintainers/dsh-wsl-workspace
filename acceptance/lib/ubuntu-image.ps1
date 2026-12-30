# Only the disposable Windows runner downloads and registers guests. Keep
# downloads independent of registration so L2/L3 see the original default.
function Get-UbuntuImage {
  param([ValidateSet('24.04', '22.04')][string]$Release)
  if ($Release -eq '24.04') {
    $sources = @('https://releases.ubuntu.com/24.04')
    $pattern = 'ubuntu-24\.04(\.\d+)?-wsl-amd64\.wsl'
  } else {
    $sources = @('https://cloud-images.ubuntu.com/wsl/releases/22.04/current',
                 'https://cloud-images.ubuntu.com/wsl/jammy/current')
    $pattern = 'ubuntu-jammy-wsl-amd64-[a-z0-9.-]+\.rootfs\.tar\.gz'
  }
  $image = Join-Path $env:RUNNER_TEMP "ubuntu-$Release.tar.gz"
  foreach ($base in $sources) {
    $sums = curl.exe -fsSL --max-time 15 "$base/SHA256SUMS" 2>&1
    if ($LASTEXITCODE) { continue }
    $line = $sums | Where-Object { $_ -cmatch "^[a-f0-9]{64} [ *]${pattern}$" } | Select-Object -First 1
    if (!$line) { continue }
    $digest, $name = $line -split ' [ *]', 2
    curl.exe -fsSL --max-time 100 --output $image "$base/$name" 2>&1 | Out-Host
    if ($LASTEXITCODE) { break }
    if ((Get-FileHash -LiteralPath $image -Algorithm SHA256).Hash -ne $digest) {
      throw "Checksum mismatch for $name"
    }
    Write-Host "Verified $name"
    return $true
  }
  Write-Warning "Ubuntu $Release image unavailable, using setup-wsl"
  return $false
}

function Import-UbuntuImage {
  param([ValidateSet('24.04', '22.04')][string]$Release)
  if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or !$env:RUNNER_TEMP) {
    throw 'Import only on the disposable Windows Actions runner'
  }
  # Match the Store launcher's registration, including its unversioned name.
  $distro = if ($Release -eq '24.04') { 'Ubuntu-24.04' } else { 'Ubuntu' }
  $image = Join-Path $env:RUNNER_TEMP "ubuntu-$Release.tar.gz"
  $location = Join-Path $env:RUNNER_TEMP "wsl-$Release"
  New-Item -ItemType Directory -Path $location | Out-Null
  $proc = Start-Process wsl.exe -ArgumentList @('--import', $distro, ('"{0}"' -f $location),
    ('"{0}"' -f $image), '--version', '2') -PassThru -WindowStyle Hidden
  if (!$proc.WaitForExit(180000)) {
    $proc.Kill($true)
    throw 'WSL2 import exceeded 180s'
  }
  if ($proc.ExitCode) { throw "WSL2 import exited $($proc.ExitCode)" }
  Write-Host "Imported $distro as WSL2"
}
