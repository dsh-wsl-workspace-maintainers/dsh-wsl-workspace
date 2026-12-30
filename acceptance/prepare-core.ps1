# Windows PR only. Root npm ci writes node_modules, cache restore writes
# ci/deps/node_modules and the isolated pnpm host uses its own directory.
# Join the first two before linking any pins into the checkout.
param([switch]$Provision, [switch]$Install)
$ErrorActionPreference = 'Stop'
$dir = $env:DSH_HOST_CACHE_ROOT
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or !$env:GITHUB_OUTPUT -or !$dir -or !$env:RUNNER_TEMP) {
  throw 'Run prepare-core on a disposable Windows Actions runner'
}
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$log = Join-Path $dir 'Provision.log'
$result = Join-Path $dir 'prepared.json'
$installed = Join-Path $dir 'installed.txt'
if ($Install) {
  $timer = [Diagnostics.Stopwatch]::StartNew()
  npm.cmd ci *> (Join-Path $dir 'Install.log')
  if ($LASTEXITCODE) { throw 'npm ci failed' }
  "Root npm ci completed in $($timer.ElapsedMilliseconds) ms" | Set-Content -LiteralPath $installed
  return
}

function Wait-Worker($Task) {
  $exitCode = $null
  # A worker can finish before cache restore, and Windows can reuse its PID.
  # Require a separate completion file from each worker even on early exit.
  $id = [int][Environment]::GetEnvironmentVariable("DSH_${Task}_PID")
  $started = [long][Environment]::GetEnvironmentVariable("DSH_${Task}_STARTED")
  $worker = Get-Process -Id $id -ErrorAction SilentlyContinue
  if ($worker -and $worker.StartTime.Ticks -eq $started) {
    if (!$worker.WaitForExit(600000)) {
      $worker.Kill($true)
      throw "$Task exceeded the wait limit"
    }
    $exitCode = $worker.ExitCode
  }
  $output = Join-Path $dir "$Task.log"
  if (Test-Path -LiteralPath $output) { Get-Content -LiteralPath $output }
  if ($exitCode) { throw "$Task failed ($exitCode)" }
}

if (!$Provision) {
  try {
    Wait-Worker Install
    if (!(Test-Path -LiteralPath $installed)) { throw 'npm ci failed' }
    $receipt = Get-Content -Raw -LiteralPath $installed
    if ($receipt -notmatch '^Root npm ci completed in [0-9]+ ms\s*$') { throw 'Invalid npm ci result' }
    $receipt.Trim()
    $timer = [Diagnostics.Stopwatch]::StartNew()
    node ci/install-pinned.mjs 2>&1 | Out-String -Stream
    if ($LASTEXITCODE) { throw 'Pinned host installation failed' }
    "Pin installation completed in $($timer.ElapsedMilliseconds) ms"
    $timer.Restart()
    npm.cmd run test:worktree 2>&1 | Out-String -Stream
    if ($LASTEXITCODE) { throw 'Native Windows worktree tools and Forge panel failed' }
    "Native worktrees completed in $($timer.ElapsedMilliseconds) ms"
  } finally {
    Wait-Worker Provision
  }
  if (!(Test-Path -LiteralPath $result)) { throw 'WSL or isolated host preparation failed' }
  $state = Get-Content -Raw -LiteralPath $result | ConvertFrom-Json
  foreach ($name in 'imported', 'jammy') {
    if ($state.$name -isnot [bool]) { throw "Missing $name result" }
    "$name=$($state.$name.ToString().ToLowerInvariant())" >> $env:GITHUB_OUTPUT
  }
  return
}

# Redirect inside the long-lived worker. The launching step may be gone by
# the time npm or WSL prints anything. Only publish results on success.
function Invoke-Provision {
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
      $timer = [Diagnostics.Stopwatch]::StartNew()
      npm.cmd i -g pnpm@11 --no-audit --no-fund 2>&1 | Out-String -Stream
      if ($LASTEXITCODE) { throw 'pnpm installation failed' }
      Push-Location $env:RUNNER_TEMP
      try {
        pnpm.cmd --version 2>&1 | Out-String -Stream
        if ($LASTEXITCODE) { throw 'pnpm unavailable' }
      } finally { Pop-Location }
      . ./acceptance/lib/host-env.ps1
      . ./acceptance/lib/npm-host.ps1
      $hostInfo = Get-AcceptanceNpmHost "$PWD"
      "Isolated host $($hostInfo.Version) ready in $($timer.ElapsedMilliseconds) ms"
    }
    $imported = Get-UbuntuImage -Release '24.04'
    if ($imported) { Import-UbuntuImage -Release '24.04' }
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
      } else {
        Receive-Job -Job $job -Wait -ErrorAction Stop
      }
      if ($job.State -ne 'Completed') { throw "$($job.Name) failed" }
    }
  } finally {
    $jobs | Remove-Job -Force
  }
  @{ imported = $imported; jammy = $ready.PSObject.BaseObject } | ConvertTo-Json | Set-Content -LiteralPath $result
}
try {
  Invoke-Provision *> $log
} catch {
  $_.Exception.Message | Add-Content -LiteralPath $log
  throw
}
