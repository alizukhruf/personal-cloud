[CmdletBinding()]
param(
  [int]$Port = 3000
)

$ErrorActionPreference = 'Stop'
$listeners = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $listeners) {
  Write-Host "Nothing is listening on port $Port."
  exit 0
}

$stopped = 0
foreach ($ownerPid in ($listeners | Select-Object -ExpandProperty OwningProcess -Unique)) {
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $ownerPid" -ErrorAction SilentlyContinue
  if (-not $process) {
    continue
  }

  if ($process.CommandLine -notmatch 'server[\\/]index\.js') {
    Write-Warning "Port $Port is owned by PID $ownerPid, but it is not this app's server/index.js. Not stopping it."
    continue
  }

  Stop-Process -Id $ownerPid -Force
  $stopped += 1
  Write-Host "Stopped Personal Cloud API (PID $ownerPid)."
}

if (-not $stopped) {
  Write-Warning "No Personal Cloud API process was stopped."
  exit 1
}
