# Windows PR job only. The checkout, isolated pnpm host and Ubuntu import have
# independent destinations. All three must finish before any probe starts.
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or !$env:GITHUB_OUTPUT -or !$env:GITHUB_ENV -or !$env:RUNNER_TEMP) {
  throw 'Run prepare-core on a disposable Windows Actions runner'
}
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$env:DSH_HOST_CACHE_ROOT = Join-Path $env:RUNNER_TEMP 'dsh-host'
"DSH_HOST_CACHE_ROOT=$env:DSH_HOST_CACHE_ROOT" >> $env:GITHUB_ENV

function Install-Ubuntu {
  # Import Canonical's WSL image directly as v2, avoiding the full WSL1
  # extraction and subsequent conversion. Keep setup-wsl for unavailable images.
  $base = 'https://releases.ubuntu.com/24.04'
  $sums = curl.exe -fsSL --max-time 15 "$base/SHA256SUMS"
  if ($LASTEXITCODE) { return $false }
  $line = $sums | Where-Object { $_ -match '^[a-f0-9]{64} [ *]ubuntu-24\.04(\.\d+)?-wsl-amd64\.wsl$' } | Select-Object -First 1
  if (!$line) { return $false }
  $digest, $name = $line -split ' [ *]', 2
  $image = Join-Path $env:RUNNER_TEMP 'ubuntu.tar.gz'
  curl.exe -fsSL --max-time 100 --output $image "$base/$name"
  if ($LASTEXITCODE) { return $false }
  if ((Get-FileHash -LiteralPath $image -Algorithm SHA256).Hash -ne $digest) {
    throw "Checksum mismatch for $name"
  }
  Write-Host "Verified $name, importing as WSL2"
  $location = Join-Path $env:RUNNER_TEMP 'ubuntu'
  New-Item -ItemType Directory -Path $location | Out-Null
  $proc = Start-Process wsl.exe -ArgumentList @('--import', 'Ubuntu-24.04', ('"{0}"' -f $location),
    ('"{0}"' -f $image), '--version', '2') -PassThru -WindowStyle Hidden
  if (!$proc.WaitForExit(180000)) {
    $proc.Kill($true)
    throw 'WSL2 import exceeded 180s'
  }
  if ($proc.ExitCode) { throw "WSL2 import exited $($proc.ExitCode)" }
  return $true
}

$timer = [Diagnostics.Stopwatch]::StartNew()
$jobs = @()
try {
  # Receive-Job -ErrorAction Stop treats native stderr (including npm
  # deprecation notices) as PowerShell failures. Preserve the text and
  # check each native exit code in the worker that owns it.
  $jobs += Start-Job -Name host-install -WorkingDirectory $root -ScriptBlock {
    $ErrorActionPreference = 'Stop'
    npm.cmd i -g pnpm@11 --no-audit --no-fund 2>&1 | Out-String -Stream
    if ($LASTEXITCODE) { throw 'pnpm installation failed' }
    Push-Location $env:RUNNER_TEMP
    try {
      pnpm.cmd --version 2>&1 | Out-String -Stream
      if ($LASTEXITCODE) { throw 'pnpm unavailable' }
    } finally { Pop-Location }
    . ./acceptance/lib/host-env.ps1
    . ./acceptance/lib/npm-host.ps1
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $hostInfo = Get-AcceptanceNpmHost "$PWD"
    "Isolated host $($hostInfo.Version) ready in $($timer.ElapsedMilliseconds) ms"
  }
  $jobs += Start-Job -Name root-install -WorkingDirectory $root -ScriptBlock {
    $ErrorActionPreference = 'Stop'
    npm.cmd ci 2>&1 | Out-String -Stream
    if ($LASTEXITCODE) { throw 'npm ci failed' }
    node ci/install-pinned.mjs 2>&1 | Out-String -Stream
    if ($LASTEXITCODE) { throw 'Pinned host installation failed' }
  }
  $imported = Install-Ubuntu
  "imported=$($imported.ToString().ToLowerInvariant())" >> $env:GITHUB_OUTPUT
  "Ubuntu import=$imported in $($timer.ElapsedMilliseconds) ms"
  if ($imported) {
    ./acceptance/provision-wsl.ps1 -Distro Ubuntu-24.04 -WslVersion 2
    if ($LASTEXITCODE) { throw "WSL provisioning failed ($LASTEXITCODE)" }
  } else {
    # A failed curl must not set the Actions shell exit status on this path.
    $global:LASTEXITCODE = 0
    Write-Warning 'Ubuntu WSL image unavailable, using setup-wsl'
  }
  foreach ($job in $jobs) {
    Receive-Job -Job $job -Wait -ErrorAction Stop
    if ($job.State -ne 'Completed') { throw "$($job.Name) failed" }
  }
} finally {
  $jobs | Remove-Job -Force
}
