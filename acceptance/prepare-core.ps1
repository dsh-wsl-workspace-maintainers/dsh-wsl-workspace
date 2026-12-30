# Windows PR job only. Native worktrees use the checkout's pinned packages
# and private fixture directories. They need neither the pnpm host nor WSL.
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or !$env:GITHUB_OUTPUT -or !$env:GITHUB_ENV -or !$env:RUNNER_TEMP) {
  throw 'Run prepare-core on a disposable Windows Actions runner'
}
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$env:DSH_HOST_CACHE_ROOT = Join-Path $env:RUNNER_TEMP 'dsh-host'
"DSH_HOST_CACHE_ROOT=$env:DSH_HOST_CACHE_ROOT" >> $env:GITHUB_ENV

. ./acceptance/lib/ubuntu-image.ps1

$timer = [Diagnostics.Stopwatch]::StartNew()
$jobs = @()
try {
  # Receive-Job -ErrorAction Stop treats native stderr (including npm
  # deprecation notices) as PowerShell failures. Preserve the text and
  # check each native exit code in the worker that owns it.
  $jobs += Start-Job -Name jammy-download -WorkingDirectory $root -ScriptBlock {
    $ErrorActionPreference = 'Stop'
    . ./acceptance/lib/ubuntu-image.ps1
    Get-UbuntuImage -Release '22.04'
  }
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
    npm.cmd run test:worktree 2>&1 | Out-String -Stream
    if ($LASTEXITCODE) { throw 'Native Windows worktree tools and Forge panel failed' }
  }
  $imported = Get-UbuntuImage -Release '24.04'
  if ($imported) { Import-UbuntuImage -Release '24.04' }
  "imported=$($imported.ToString().ToLowerInvariant())" >> $env:GITHUB_OUTPUT
  "Ubuntu import=$imported in $($timer.ElapsedMilliseconds) ms"
  if ($imported) {
    ./acceptance/provision-wsl.ps1 -Distro Ubuntu-24.04 -WslVersion 2
    if ($LASTEXITCODE) { throw "WSL provisioning failed ($LASTEXITCODE)" }
  } else {
    # A failed curl must not set the Actions shell exit status on this path.
    $global:LASTEXITCODE = 0
  }
  foreach ($job in $jobs) {
    if ($job.Name -eq 'jammy-download') {
      $ready = Receive-Job -Job $job -Wait -ErrorAction Stop
      if ($ready -isnot [bool]) { throw 'Missing Ubuntu 22.04 download result' }
      "jammy=$($ready.ToString().ToLowerInvariant())" >> $env:GITHUB_OUTPUT
    } else {
      Receive-Job -Job $job -Wait -ErrorAction Stop
    }
    if ($job.State -ne 'Completed') { throw "$($job.Name) failed" }
  }
} finally {
  $jobs | Remove-Job -Force
}
