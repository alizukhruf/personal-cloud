[CmdletBinding()]
param(
  [string]$ProjectRoot = '',
  [int]$Port = 3000,
  [string]$TailscaleExe = '',
  [string]$DataDir = ''
)

$ErrorActionPreference = 'Stop'
if (-not $ProjectRoot) {
  $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
  $ProjectRoot = Split-Path -Parent $scriptDir
}
$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path
if (-not $DataDir) {
  $DataDir = Join-Path $ProjectRoot 'data'
}
$DataDir = (Resolve-Path -LiteralPath $DataDir).Path

function Find-Tailscale {
  $candidates = @()
  if ($TailscaleExe) {
    $candidates += $TailscaleExe
  }
  $command = Get-Command tailscale.exe -ErrorAction SilentlyContinue
  if ($command) {
    $candidates += $command.Source
  }
  $programFilesX86 = ${env:ProgramFiles(x86)}
  if ($env:ProgramFiles) {
    $candidates += Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
  }
  if ($programFilesX86) {
    $candidates += Join-Path $programFilesX86 'Tailscale\tailscale.exe'
  }
  if ($env:LOCALAPPDATA) {
    $candidates += Join-Path $env:LOCALAPPDATA 'Tailscale\tailscale.exe'
    $candidates += Join-Path $env:LOCALAPPDATA 'Programs\Tailscale\tailscale.exe'
  }

  foreach ($candidate in ($candidates | Select-Object -Unique)) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) {
      return (Resolve-Path -LiteralPath $candidate).Path
    }
  }
  throw 'Tailscale is not installed or tailscale.exe could not be found. Install Tailscale, sign in, then rerun this script.'
}

function Invoke-Tailscale {
  param([string[]]$Arguments)
  $oldPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $output = & $script:Tailscale @Arguments 2>&1
  $exitCode = $LASTEXITCODE
  $ErrorActionPreference = $oldPreference
  return [pscustomobject]@{
    ExitCode = $exitCode
    Text = (($output | Out-String).Trim())
  }
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Tailscale Serve must be configured from an elevated PowerShell window on Windows. Open PowerShell as Administrator and rerun this script.'
}

$script:Tailscale = Find-Tailscale
$version = Invoke-Tailscale -Arguments @('version')
if ($version.ExitCode -ne 0) {
  throw "Tailscale is installed but not usable:`n$($version.Text)"
}

$statusResult = Invoke-Tailscale -Arguments @('status', '--json')
if ($statusResult.ExitCode -ne 0) {
  throw "Tailscale is not connected. Run 'tailscale up' and sign in first.`n$($statusResult.Text)"
}

try {
  $status = $statusResult.Text | ConvertFrom-Json
} catch {
  throw "Could not parse Tailscale status output.`n$($statusResult.Text)"
}

if ($status.BackendState -ne 'Running') {
  throw "Tailscale is not connected (state: $($status.BackendState)). Open Tailscale, sign in, and connect before rerunning."
}

$dnsName = ([string]$status.Self.DNSName).TrimEnd('.')
if (-not $dnsName -or $dnsName -notmatch '\.') {
  throw 'Tailscale did not report a MagicDNS name. Enable MagicDNS and HTTPS in the Tailscale admin console, then rerun.'
}

$localHealth = $null
try {
  $localHealth = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3
} catch {
  throw "The backend is not responding on 127.0.0.1:$Port. Start it with scripts\start-cloud.ps1 and rerun."
}
if ($localHealth.app -ne 'Personal Cloud') {
  throw "Port $Port is serving an unexpected application ($($localHealth.app))."
}

Write-Host "Configuring Tailscale Serve for https://$dnsName/ -> http://127.0.0.1:$Port ..."
$funnelBefore = Invoke-Tailscale -Arguments @('funnel', 'status')
if ($funnelBefore.ExitCode -eq 0 -and $funnelBefore.Text -match 'Funnel on') {
  throw "Tailscale Funnel is already enabled for this node. Personal Cloud never uses Funnel. Review 'tailscale funnel status' and turn Funnel off before configuring private Serve access."
}
$serve = Invoke-Tailscale -Arguments @('serve', '--bg', '--https=443', "http://127.0.0.1:$Port")
if ($serve.ExitCode -ne 0) {
  throw "Tailscale Serve configuration failed:`n$($serve.Text)"
}

$serveStatus = Invoke-Tailscale -Arguments @('serve', 'status')
if ($serveStatus.ExitCode -ne 0) {
  throw "Serve was configured but its status could not be read:`n$($serveStatus.Text)"
}

$funnel = Invoke-Tailscale -Arguments @('funnel', 'status')
if ($funnel.ExitCode -eq 0 -and $funnel.Text -match 'Funnel on') {
  throw "Tailscale Funnel is enabled for this node. This script never enables Funnel; review 'tailscale funnel status' and remove public configuration before continuing."
}

$remoteUrl = "https://$dnsName/"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$remoteHealth = $null
for ($attempt = 0; $attempt -lt 20; $attempt++) {
  try {
    $remoteHealth = Invoke-RestMethod -Uri "${remoteUrl}api/health" -TimeoutSec 8
    break
  } catch {
    Start-Sleep -Seconds 2
  }
}
if (-not $remoteHealth -or $remoteHealth.app -ne 'Personal Cloud') {
  throw "Serve is configured, but https://$dnsName/api/health did not respond. Check that HTTPS is enabled for the tailnet and that the backend is running."
}

$urlFile = Join-Path $DataDir 'tailscale-remote-url.txt'
Set-Content -LiteralPath $urlFile -Value $remoteUrl -Encoding ascii
Write-Host ''
Write-Host 'Tailscale Serve verified successfully.'
Write-Host "Remote URL: $remoteUrl"
Write-Host "Serve status:`n$($serveStatus.Text)"
Write-Host "URL saved to: $urlFile"
