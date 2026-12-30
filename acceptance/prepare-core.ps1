# Windows PR only. Image verification, WSL provisioning and the private pnpm
# host never use the checkout's node_modules. Start them before cache restore.
param([switch]$Provision)
$ErrorActionPreference = 'Stop'
$dir = $env:DSH_HOST_CACHE_ROOT
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or !$env:GITHUB_OUTPUT -or !$dir -or !$env:RUNNER_TEMP) {
  throw 'Run prepare-core on a disposable Windows Actions runner'
}
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$log = Join-Path $dir 'prepare.log'
$result = Join-Path $dir 'prepared.json'
if (!$Provision) {
  try {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    npm.cmd ci 2>&1 | Out-String -Stream
    if ($LASTEXITCODE) { throw 'npm ci failed' }
    node ci/install-pinned.mjs 2>&1 | Out-String -Stream
    if ($LASTEXITCODE) { throw 'Pinned host installation failed' }
    npm.cmd run test:worktree 2>&1 | Out-String -Stream
    if ($LASTEXITCODE) { throw 'Native Windows worktree tools and Forge panel failed' }
    "Root install and native worktrees completed in $($timer.ElapsedMilliseconds) ms"
  } finally {
    # The worker can finish before cache restore, and Windows can reuse its PID.
    $worker = Get-Process -Id $env:DSH_PREPARE_PID -ErrorAction SilentlyContinue
    if ($worker -and $worker.StartTime.Ticks -eq [long]$env:DSH_PREPARE_STARTED) {
      if (!$worker.WaitForExit(600000)) {
        $worker.Kill($true)
        throw 'WSL and isolated host preparation exceeded the wait limit'
      }
      $exitCode = $worker.ExitCode
    }
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log }
  }
  if ($exitCode -or !(Test-Path -LiteralPath $result)) { throw 'WSL or isolated host preparation failed' }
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
