[CmdletBinding()]
param(
  [string]$ProjectRoot = '',
  [int]$Port = 3000
)

$ErrorActionPreference = 'Stop'
if (-not $ProjectRoot) {
  $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
  $ProjectRoot = Split-Path -Parent $scriptDir
}
$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path
Set-Location -LiteralPath $ProjectRoot

$healthUrl = "http://127.0.0.1:$Port/api/health"

function Get-CloudHealth {
  try {
    return Invoke-RestMethod -Uri $healthUrl -TimeoutSec 2 -ErrorAction Stop
  } catch {
    return $null
  }
}

$health = Get-CloudHealth
if ($health) {
  if ($health.app -eq 'Personal Cloud') {
    Write-Host "Personal Cloud is already running at $healthUrl"
    exit 0
  }
  throw "Port $Port is already in use by another application ($($health.app))."
}

$distIndex = Join-Path $ProjectRoot 'web\dist\index.html'
if (-not (Test-Path -LiteralPath $distIndex)) {
  throw 'The frontend has not been built. Run "npm run build" before starting the background server.'
}

$node = (Get-Command node.exe -ErrorAction Stop).Source
$logDir = Join-Path $ProjectRoot 'data\logs'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd'
$stdout = Join-Path $logDir "server-$stamp.log"
$stderr = Join-Path $logDir "server-$stamp.err.log"

$process = Start-Process `
  -FilePath $node `
  -ArgumentList 'server/index.js' `
  -WorkingDirectory $ProjectRoot `
  -RedirectStandardOutput $stdout `
  -RedirectStandardError $stderr `
  -WindowStyle Hidden `
  -PassThru

for ($attempt = 0; $attempt -lt 30; $attempt++) {
  Start-Sleep -Milliseconds 500
  $health = Get-CloudHealth
  if ($health -and $health.app -eq 'Personal Cloud') {
    Write-Host "Personal Cloud started (PID $($process.Id))."
    Write-Host "Local API: $healthUrl"
    Write-Host "Logs: $stdout"
    exit 0
  }
  if ($process.HasExited) {
    break
  }
}

if (-not $process.HasExited) {
  Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
}

$tail = ''
if (Test-Path -LiteralPath $stderr) {
  $tail = (Get-Content -LiteralPath $stderr -Tail 20 -ErrorAction SilentlyContinue) -join [Environment]::NewLine
}
throw "Personal Cloud did not become healthy. Check $stderr`n$tail"
