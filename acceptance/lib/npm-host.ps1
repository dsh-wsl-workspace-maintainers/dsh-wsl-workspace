# Reproducible npm-hosted DSH runtime for L3/L4 on maintainer and GitHub-hosted machines.
# The host closure comes from ci/pinned-deps.json, materialised by pnpm with native builds
# enabled. Only L3/L4 profiles and DSH_HOME directories are per-arm throwaway state.

function Invoke-AcceptancePnpm([string[]]$Arguments, [string]$WorkingDirectory) {
  Push-Location $WorkingDirectory
  try {
    if ($script:RuntimePnpm -and (Test-Path $script:RuntimePnpm)) {
      & $script:RuntimeNode $script:RuntimePnpm @Arguments 2>&1
    } elseif ($script:GlobalPnpmCmd) {
      & $script:GlobalPnpmCmd @Arguments 2>&1
    } else {
      throw 'pnpm was not found: set DSH_RUNTIME_PNPM or put pnpm.cmd on PATH'
    }
  } finally {
    Pop-Location
  }
}

function Install-AcceptancePnpmWrapper([string]$BinDir) {
  New-Item -ItemType Directory -Force $BinDir | Out-Null
  $target = Join-Path $BinDir 'pnpm.cmd'
  if ($script:RuntimePnpm -and (Test-Path $script:RuntimePnpm)) {
    $body = "@echo off`r`n`"$script:RuntimeNode`" `"$script:RuntimePnpm`" %*`r`n"
  } elseif ($script:GlobalPnpmCmd) {
    $body = "@echo off`r`ncall `"$script:GlobalPnpmCmd`" %*`r`n"
  } else {
    throw 'Cannot write pnpm wrapper: neither bundled pnpm.mjs nor global pnpm.cmd is available'
  }
  # Pure ASCII + CRLF so cmd.exe never misparses the launcher.
  Set-Content -Encoding ascii -Path $target -Value $body
  return $target
}

function Test-AcceptanceHostPty([string]$RuntimeRoot) {
  $details = & $script:RuntimeNode (Join-Path $PSScriptRoot 'check-host-pty.mjs') $RuntimeRoot 2>&1
  if ($LASTEXITCODE -eq 0) { return $true }
  Write-Warning "Host PTY unavailable: $(($details | Select-Object -First 6) -join ' ')"
  return $false
}

function Get-AcceptanceNpmHost([string]$Root) {
  $pin = (Get-Content (Join-Path $Root 'ci\pinned-deps.json') -Raw | ConvertFrom-Json).deps.'@deepseek-ai/dsh'
  $cacheBase = $env:DSH_HOST_CACHE_ROOT ?? (Join-Path ($env:HOME ?? $script:ScratchRoot) '.dsh-acceptance-host-cache')
  $runtimeRoot = Join-Path $cacheBase "dsh-$pin"
  $cli = Join-Path $runtimeRoot 'node_modules\@deepseek-ai\dsh\lib\bin.js'
  $manifest = Join-Path $runtimeRoot 'node_modules\@deepseek-ai\dsh\package.json'
  $readyFile = Join-Path $runtimeRoot '.acceptance-ready'
  $ready = (Test-Path $cli) -and (Test-Path $manifest) -and (Test-Path $readyFile) -and
    ((Get-Content $manifest -Raw | ConvertFrom-Json).version -eq $pin) -and
    (([string](Get-Content $readyFile -Raw)).Trim() -eq $pin) -and (Test-AcceptanceHostPty $runtimeRoot)

  if (-not $ready) {
    if (Test-Path $runtimeRoot) { Remove-Item -LiteralPath $runtimeRoot -Recurse -Force }
    New-Item -ItemType Directory -Force $runtimeRoot | Out-Null
    @{ name = 'dsh-acceptance-host'; version = '1.0.0'; private = $true } |
      ConvertTo-Json | Set-Content (Join-Path $runtimeRoot 'package.json') -Encoding ascii
    @"
allowBuilds:
  '@deepseek-ai/dsh-subprocess-local': true
  '@google/genai': true
  fs-ext: true
  koffi: true
  node-pty: true
  protobufjs: true
"@ | Set-Content (Join-Path $runtimeRoot 'pnpm-workspace.yaml') -Encoding ascii
    $family = ($pin -split '-')[0] + '-'
    $hook = 'module.exports={hooks:{readPackage(pkg){for(const group of [''dependencies'',''optionalDependencies'',''peerDependencies''])for(const [name,version] of Object.entries(pkg[group]||{}))if(name.startsWith(''@deepseek-ai/dsh'')&&typeof version===''string''&&version.includes(''FAMILY''))pkg[group][name]=''VERSION'';return pkg;}}};'
    $hook = $hook.Replace('FAMILY', $family).Replace('VERSION', $pin)
    Set-Content (Join-Path $runtimeRoot '.pnpmfile.cjs') -Value $hook -Encoding ascii

    $storeDir = Join-Path $cacheBase 'pnpm-store'
    $log = Join-Path $cacheBase "install-$pin.log"
    # This is a fresh runtime directory. Reuse the store and resolve for the runner's platform.
    # Reserve a forced reinstall for the native build recovery path below.
    $out = Invoke-AcceptancePnpm @('--dir', $runtimeRoot, '--store-dir', $storeDir, '--prefer-offline', 'add', "@deepseek-ai/dsh@$pin") $runtimeRoot
    $out | Set-Content $log -Encoding utf8
    $installExit = $LASTEXITCODE
    $text = ($out | Out-String)
    $ignoredBuilds = ($installExit -ne 0 -and $text -match 'ERR_PNPM_IGNORED_BUILDS')
    if ($installExit -ne 0 -and -not $ignoredBuilds) {
      throw "npm host install failed (exit $installExit), see $log"
    }
    $ptyNative = -not $ignoredBuilds -and (Test-AcceptanceHostPty $runtimeRoot)
    if (-not $ptyNative) {
      Write-Warning 'Retrying host install after ignored builds or an unloadable native PTY'
      $approve = Invoke-AcceptancePnpm @('--dir', $runtimeRoot, '--store-dir', $storeDir, 'approve-builds', '--all') $runtimeRoot
      $approve | Add-Content $log -Encoding utf8
      $out = Invoke-AcceptancePnpm @('--dir', $runtimeRoot, '--store-dir', $storeDir, '--force', 'add', "@deepseek-ai/dsh@$pin") $runtimeRoot
      $out | Add-Content $log -Encoding utf8
      if ($LASTEXITCODE -ne 0) { throw "npm host reinstall failed (exit $LASTEXITCODE), see $log" }
      $ptyNative = Test-AcceptanceHostPty $runtimeRoot
    }
    if (-not $ptyNative -or -not (Test-Path $cli) -or -not (Test-Path $manifest) -or
        (Get-Content $manifest -Raw | ConvertFrom-Json).version -ne $pin) {
      throw "npm host closure did not materialise $cli; log tail: $((Get-Content $log -Tail 20) -join ' | ')"
    }
    Set-Content -Path $readyFile -Value $pin -Encoding ascii
  }
  return [pscustomobject]@{ Mode = 'npm'; Cli = $cli; Node = $script:RuntimeNode; Version = $pin; RuntimeRoot = $runtimeRoot }
}

function Install-AcceptancePlugin([string]$ArmHome, [string]$BinDir, [string]$NodeExe, [string]$CliPath, [string]$Tgz, [string]$Profile = 'web') {
  Install-AcceptancePnpmWrapper $BinDir | Out-Null
  $oldPath = $env:PATH
  $oldHome = $env:DSH_HOME
  $env:PATH = "$BinDir;$oldPath"
  $env:DSH_HOME = $ArmHome
  try {
    Push-Location $ArmHome
    try {
      $log = Join-Path $ArmHome "plugin-add-$Profile.log"
      & $NodeExe $CliPath plugin --profile $Profile add $Tgz *> $log
      $rc = $LASTEXITCODE
      if ($rc -ne 0 -or -not (Test-Path (Join-Path $ArmHome "profiles\$Profile\package.json"))) {
        throw "plugin add ($Profile) failed rc=$rc; log tail: $((Get-Content $log -Tail 20) -join ' | ')"
      }
    } finally { Pop-Location }
  } finally {
    $env:PATH = $oldPath
    $env:DSH_HOME = $oldHome
  }
}

function Start-AcceptanceWebHost([string]$NodeExe, [string]$CliPath, [string]$ArmHome, [string]$AppData, [int]$Port, [bool]$Packaged = $false, [bool]$SubprocessRealm = $false, [string]$StubKey = '', [string]$LaunchTrace = '') {
  $webOut = Join-Path $ArmHome 'web.out'
  $webErr = Join-Path $ArmHome 'web.err'
  $oldHome = $env:DSH_HOME; $oldApp = $env:APPDATA; $oldSub = $env:DSH_WSL_SUBPROCESS; $oldElectron = $env:ELECTRON_RUN_AS_NODE; $oldStub = $env:DSH_L3_STUB_KEY
  $oldNodeOpts = $env:NODE_OPTIONS
  $oldTrace = $env:DSH_DRILL_LAUNCHES
  try {
    [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $null, 'Process')
    [Environment]::SetEnvironmentVariable('NODE_OPTIONS', $null, 'Process')
    if ($LaunchTrace) {
      $env:DSH_DRILL_LAUNCHES = $LaunchTrace
      # Node treats backslashes in double-quoted NODE_OPTIONS as escapes.
      $observer = (Join-Path $PSScriptRoot 'observe-bash.cjs').Replace('\', '/')
      $env:NODE_OPTIONS = '--require="' + $observer + '"'
    }
    $env:DSH_HOME = $ArmHome; $env:APPDATA = $AppData
    [Environment]::SetEnvironmentVariable('DSH_WSL_SUBPROCESS', $(if ($SubprocessRealm) { '1' } else { $null }), 'Process')
    [Environment]::SetEnvironmentVariable('DSH_L3_STUB_KEY', $(if ($StubKey) { $StubKey } else { $null }), 'Process')
    if ($Packaged) {
      $args = @('--expose-internals', $CliPath, 'web', '--no-open', '--host', '127.0.0.1', '--port', "$Port")
      $proc = Start-Process -FilePath $script:HostExe -ArgumentList $args -WorkingDirectory $ArmHome -PassThru -RedirectStandardOutput $webOut -RedirectStandardError $webErr
    } else {
      $args = @($CliPath, 'web', '--no-open', '--host', '127.0.0.1', '--port', "$Port")
      $proc = Start-Process -FilePath $NodeExe -ArgumentList $args -WorkingDirectory $ArmHome -PassThru -RedirectStandardOutput $webOut -RedirectStandardError $webErr
    }
  } finally {
    $env:DSH_HOME = $oldHome; $env:APPDATA = $oldApp; $env:DSH_WSL_SUBPROCESS = $oldSub
    if ($null -ne $oldStub) { $env:DSH_L3_STUB_KEY = $oldStub } else { [Environment]::SetEnvironmentVariable('DSH_L3_STUB_KEY', $null, 'Process') }
    [Environment]::SetEnvironmentVariable('DSH_DRILL_LAUNCHES', $oldTrace, 'Process')
    if ($null -ne $oldNodeOpts) { $env:NODE_OPTIONS = $oldNodeOpts } else { [Environment]::SetEnvironmentVariable('NODE_OPTIONS', $null, 'Process') }
    if ($oldElectron) { $env:ELECTRON_RUN_AS_NODE = $oldElectron } else { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
  }
  return [pscustomobject]@{ Process = $proc; StdOut = $webOut; StdErr = $webErr }
}

function Wait-AcceptanceWebUrl($HostRun, [int]$Port, [int]$Seconds = 90) {
  $url = $null
  for ($i = 0; $i -lt ($Seconds * 2) -and -not $url; $i++) {
    Start-Sleep -Milliseconds 500
    foreach ($file in @($HostRun.StdOut, $HostRun.StdErr)) {
      if (Test-Path $file) {
        $m = Select-String -Path $file -Pattern "dsh web: (http://127\.0\.0\.1:$Port/\?token=\S+)" | Select-Object -Last 1
        if ($m) { $url = $m.Matches[0].Groups[1].Value }
      }
    }
    if ($HostRun.Process.HasExited -and -not $url) { break }
  }
  if (-not $url) {
    $logs = @()
    foreach ($file in @($HostRun.StdOut, $HostRun.StdErr)) { if (Test-Path $file) { $logs += (Get-Content $file -Tail 25) } }
    throw "L-host did not publish URL; processExited=$($HostRun.Process.HasExited); log: $($logs -join ' | ')"
  }
  return $url
}

function Stop-AcceptanceProcessTree($Process) {
  if ($Process -and -not $Process.HasExited) {
    & taskkill.exe /PID $Process.Id /T /F 2>$null | Out-Null
  }
}

function Invoke-AcceptanceProbe([string]$NodeExe, [string]$Script, [int]$TimeoutSec = 120, [string]$WorkDir = '') {
  $tag = [guid]::NewGuid().ToString('N').Substring(0, 8)
  $out = Join-Path $env:TEMP "dsh-acc-probe-$tag.out"
  $err = Join-Path $env:TEMP "dsh-acc-probe-$tag.err"
  $cwd = if ($WorkDir) { $WorkDir } else { Split-Path $Script -Parent }
  $p = Start-Process -FilePath $NodeExe -ArgumentList @($Script) -WorkingDirectory $cwd -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while (-not $p.HasExited -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 250 }
  $timedOut = -not $p.HasExited
  if ($timedOut) { Stop-AcceptanceProcessTree $p; Start-Sleep -Milliseconds 300 }
  $rawOut = if (Test-Path $out) { Get-Content $out -Raw -ErrorAction SilentlyContinue } else { '' }
  $rawErr = if (Test-Path $err) { Get-Content $err -Raw -ErrorAction SilentlyContinue } else { '' }
  Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue
  $reading = $null
  foreach ($line in ($rawOut -split "`n" | Where-Object { $_.TrimStart().StartsWith('{') })) {
    try { $reading = $line | ConvertFrom-Json } catch { }
  }
  if (-not $reading) {
    $name = [IO.Path]::GetFileNameWithoutExtension($Script)
    $reading = [pscustomobject]@{ id = $name; ok = $false; error = "probe emitted no JSON (exit=$($p.ExitCode), timedOut=$timedOut): $(($rawErr + ' ' + $rawOut).Trim())"; reading = $null }
  }
  if ($timedOut) { $reading.error = "probe exceeded ${TimeoutSec}s timeout; $($reading.error)"; $reading.ok = $false }
  elseif ($p.ExitCode -ne 0 -or $reading.skipped -eq $true) { $reading.ok = $false }
  return $reading
}
