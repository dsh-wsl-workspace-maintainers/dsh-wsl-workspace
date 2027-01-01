# Windows checks on PRs and main. Root npm ci writes node_modules, cache restore writes
# ci/deps/node_modules and the isolated pnpm host uses its own directory.
# Join the first two before linking any pins into the checkout.
param(
  [ValidateSet('Setup', 'Lifecycle')][string]$Start,
  [ValidateSet('Native', 'Lifecycle')][string]$Wait,
  [ValidateSet('Provision', 'Install', 'Native', 'Lifecycle')][string]$Worker,
  [switch]$ReleaseOnly
)
$ErrorActionPreference = 'Stop'
$dir = $env:DSH_HOST_CACHE_ROOT
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or !$env:GITHUB_OUTPUT -or !$dir -or !$env:RUNNER_TEMP) {
  throw 'Run prepare-core on a disposable Windows Actions runner'
}
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$log = Join-Path $dir 'Provision.log'
$result = Join-Path $dir 'prepared.json'

# Jobs crossing an Actions step own their environment, logs and completion
# records. In particular only the foreground PR test receives the review ref.
function Start-Worker($Task) {
  $mode = if ($ReleaseOnly) { ' -ReleaseOnly' } else { '' }
  $process = Start-Process pwsh -PassThru -WindowStyle Hidden -WorkingDirectory $root `
    -ArgumentList "-NoProfile -NonInteractive -File ./acceptance/prepare-core.ps1 -Worker $Task$mode"
  "DSH_${Task}_PID=$($process.Id)" >> $env:GITHUB_ENV
  "DSH_${Task}_STARTED=$($process.StartTime.Ticks)" >> $env:GITHUB_ENV
}

if ($Start) {
  if ($Start -eq 'Setup') {
    Start-Worker Provision
    Start-Worker Install
  } else {
    # Both 22.04 paths register "Ubuntu". Check both the
    # WSL generation and guest release instead of trusting the label.
    $guests = [ordered]@{'Ubuntu-24.04' = '24.04'; 'Ubuntu' = '22.04'}
    foreach ($distro in $guests.Keys) {
      $version = (wsl.exe -l -v | Out-String).Replace([string][char]0, '')
      $pattern = '(?m)^\s*\*?\s*' + [regex]::Escape($distro) + '\s+\S+\s+2\s*$'
      if ($version -notmatch $pattern) {
        wsl.exe --set-version $distro 2
        if ($LASTEXITCODE -ne 0) { throw 'Cannot select WSL2' }
      }
      if ((wsl.exe -l -v | Out-String).Replace([string][char]0, '') -notmatch $pattern) { throw "Expected WSL2 for $distro" }
      $release = wsl.exe -d $distro --cd /tmp --exec /bin/sh -ec '. /etc/os-release; echo "$VERSION_ID"'
      if ($LASTEXITCODE -ne 0 -or $release -ne $guests[$distro]) { throw "Unexpected release for $distro" }
      Write-Host "Verified WSL2 $distro ($release)"
      wsl.exe -d $distro --cd /tmp --exec /bin/sh -ec 'command -v git || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git)'
      if ($LASTEXITCODE -ne 0) { throw 'Missing guest Git' }
    }
    # Verify the actual guest has no Linux Node. Exercise native allocation,
    # denied grants, reload and restoration in an independent profile.
    wsl.exe -d Ubuntu --cd /tmp --exec /bin/sh -ec 'PATH=/usr/bin:/bin; test ! -e /usr/bin/node && ! command -v node'
    if ($LASTEXITCODE -ne 0) { throw 'Expected Ubuntu 22.04 without Linux Node' }
    Start-Worker Lifecycle
  }
  return
}

$labels = @{ Install = 'Root npm ci'; Native = 'Native worktrees'; Lifecycle = 'lifecycle worktree' }
if ($labels.ContainsKey($Worker)) {
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $output = Join-Path $dir "$Worker.log"
  if ($Worker -eq 'Install') {
    npm.cmd ci *> $output
  } else {
    if ($Worker -eq 'Lifecycle') { $env:DSH_TEST_WSL_DISTRO = 'Ubuntu' }
    npm.cmd run test:worktree *> $output
  }
  if ($LASTEXITCODE) { throw "$($labels[$Worker]) failed ($LASTEXITCODE)" }
  "$($labels[$Worker]) completed in $($timer.ElapsedMilliseconds) ms" |
    Set-Content -LiteralPath (Join-Path $dir "$Worker.txt")
  return
}

function Wait-Worker($Task) {
  $exitCode = $null
  # A worker can finish before cache restore, and Windows can reuse its PID.
  # Require a separate completion file from each worker even on early exit.
  $id = [int][Environment]::GetEnvironmentVariable("DSH_${Task}_PID")
  $started = [long][Environment]::GetEnvironmentVariable("DSH_${Task}_STARTED")
  if ($id -le 0 -or $started -le 0) { throw "Missing $Task worker" }
  $worker = Get-Process -Id $id -ErrorAction SilentlyContinue
  if ($worker -and $worker.StartTime.Ticks -eq $started) {
    # Keep the existing ten-minute setup limit. Worktree phases retain their
    # individual Node deadlines and the overall 40-minute job limit.
    $limit = if ($Task -in 'Install', 'Provision') { 600000 } else { 2400000 }
    if (!$worker.WaitForExit($limit)) {
      $worker.Kill($true)
      throw "$Task exceeded the wait limit"
    }
    $exitCode = $worker.ExitCode
  }
  $output = Join-Path $dir "$Task.log"
  if (Test-Path -LiteralPath $output) { Get-Content -LiteralPath $output }
  if ($exitCode) { throw "$Task failed ($exitCode)" }
  if ($Task -ne 'Provision') {
    $record = Join-Path $dir "$Task.txt"
    if (!(Test-Path -LiteralPath $record)) { throw "$Task did not complete" }
    $receipt = Get-Content -Raw -LiteralPath $record
    if (!$receipt -or $receipt -cnotmatch "^$($labels[$Task]) completed in [0-9]+ ms\s*$") { throw "Invalid $Task result" }
    $receipt.Trim()
  }
}

if ($Wait) {
  Wait-Worker $Wait
  return
}

if (!$Worker) {
  try {
    Wait-Worker Install
    $timer = [Diagnostics.Stopwatch]::StartNew()
    node ci/install-pinned.mjs 2>&1 | Out-String -Stream
    if ($LASTEXITCODE) { throw 'Pinned host installation failed' }
    "Pin installation completed in $($timer.ElapsedMilliseconds) ms"
    if (!$ReleaseOnly) { Start-Worker Native }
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
    # The release planes use only 24.04. Keep the two-guest worktree
    # matrix on checks, where it runs against this same candidate.
    $ready = $false
    if (!$ReleaseOnly) {
      $jobs += Start-Job -Name jammy-download -WorkingDirectory $root -ScriptBlock {
        $ErrorActionPreference = 'Stop'
        . ./acceptance/lib/ubuntu-image.ps1
        Get-UbuntuImage -Release '22.04'
      }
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
      # Pin the first registration before adding the second. Only its
      # distro-specific 9P warmup can overlap the next import.
      $warmup = $null
      ./acceptance/provision-wsl.ps1 -Distro Ubuntu-24.04 -WslVersion 2 -WarmupJob ([ref]$warmup)
      if ($LASTEXITCODE -or !$warmup) { throw "WSL provisioning failed ($LASTEXITCODE)" }
      $jobs += $warmup
    } else {
      # A failed curl must not set the Actions shell exit status on this path.
      $global:LASTEXITCODE = 0
    }
    foreach ($job in $jobs) {
      if ($job.Name -eq 'jammy-download') {
        $ready = Receive-Job -Job $job -Wait -ErrorAction Stop
        if ($ready -isnot [bool]) { throw 'Missing Ubuntu 22.04 download result' }
        # The loop joins both the host and the warmup before P11 can
        # take its two readings of the registered distributions.
        if ($imported -and $ready) {
          $timer.Restart()
          Import-UbuntuImage -Release '22.04'
          $list = (wsl.exe -l -v | Out-String).Replace([string][char]0, '')
          if ($LASTEXITCODE -or $list -notmatch '(?m)^\s*\*\s+Ubuntu-24\.04\s+\S+\s+2\s*$') {
            throw 'Expected Ubuntu-24.04 as the default WSL2 guest after importing Ubuntu'
          }
          "Second import completed in $($timer.ElapsedMilliseconds) ms, Ubuntu-24.04 still default"
        }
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
