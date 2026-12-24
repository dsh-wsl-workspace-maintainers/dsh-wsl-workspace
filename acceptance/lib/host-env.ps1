# Shared host-runtime resolution for acceptance runners.
# On a hosted GitHub Actions runner, inject DSH_HOST_EXE/DSH_HOST_CLI/
# DSH_RUNTIME_NODE/DSH_RUNTIME_PNPM/DSH_EDGE_EXE/DSH_SCRATCH_ROOT instead of
# relying on the locally installed packaged DeepSeek Harness runtime.
$script:Inst = $env:DSH_HOST_INSTALL ?? 'C:\Users\enmusubi4\AppData\Local\Programs\DeepSeek Harness'
$script:HostExe = $env:DSH_HOST_EXE ?? "$script:Inst\DeepSeek Harness.exe"
$script:HostCli = $env:DSH_HOST_CLI ?? "$script:Inst\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js"
$script:RuntimeNode = $env:DSH_RUNTIME_NODE ?? "$script:Inst\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
if (-not (Test-Path $script:RuntimeNode)) { $script:RuntimeNode = (Get-Command node).Source }
$script:RuntimePnpm = $env:DSH_RUNTIME_PNPM ?? "$script:Inst\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.mjs"
$script:GlobalPnpmCmd = (Get-Command pnpm.cmd -ErrorAction SilentlyContinue).Source
$script:EdgeExe = $env:DSH_EDGE_EXE ?? 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$script:ScratchRoot = $env:DSH_SCRATCH_ROOT ?? ([IO.Path]::GetTempPath().TrimEnd('\'))

function Get-FreeTcpPorts([int]$Count) {
  $listeners = @()
  try {
    for ($i = 0; $i -lt $Count; $i += 1) {
      $l = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
      $l.Start()
      $listeners += $l
    }
    return @($listeners | ForEach-Object { $_.LocalEndpoint.Port })
  } finally {
    foreach ($l in $listeners) { $l.Stop() }
  }
}

function Stop-AcceptanceProcesses([int[]]$Ports) {
  foreach ($p in $Ports) {
    Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue | ForEach-Object {
      Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
    }
  }
}
