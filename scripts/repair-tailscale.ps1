[CmdletBinding()]
param(
  [switch]$Repair,
  [string]$TailscaleExe = '',
  [int]$TimeoutSeconds = 20
)

$ErrorActionPreference = 'Stop'

function Find-Tailscale {
  $candidates = @()
  if ($TailscaleExe) {
    $candidates += $TailscaleExe
  }
  $command = Get-Command tailscale.exe -ErrorAction SilentlyContinue
  if ($command) {
    $candidates += $command.Source
  }
  if ($env:ProgramFiles) {
    $candidates += Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
  }
  if (${env:ProgramFiles(x86)}) {
    $candidates += Join-Path ${env:ProgramFiles(x86)} 'Tailscale\tailscale.exe'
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
  throw 'Tailscale is not installed or tailscale.exe could not be found. Install Tailscale from https://tailscale.com/download/windows and sign in.'
}

function Test-Elevated {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Both `tailscale.exe` and `sc.exe` can block forever on a wedged daemon, so every
# child process runs behind a hard timeout instead of being called with `&`.
function Invoke-Exe {
  param(
    [string]$FilePath,
    [string[]]$Arguments,
    [int]$Timeout = 20
  )
  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = $FilePath
  $startInfo.Arguments = (($Arguments | ForEach-Object {
        if ($_ -match '\s') { '"' + $_ + '"' } else { $_ }
      }) -join ' ')
  $startInfo.UseShellExecute = $false
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  $startInfo.CreateNoWindow = $true

  $process = [System.Diagnostics.Process]::Start($startInfo)
  # Read both streams asynchronously so a large `serve status` reply cannot deadlock.
  $stdoutTask = $process.StandardOutput.ReadToEndAsync()
  $stderrTask = $process.StandardError.ReadToEndAsync()
  if (-not $process.WaitForExit($Timeout * 1000)) {
    try { $process.Kill() } catch { }
    return [pscustomobject]@{
      ExitCode = -1
      TimedOut = $true
      Text     = "$([System.IO.Path]::GetFileName($FilePath)) $($Arguments -join ' ') timed out after $Timeout seconds."
    }
  }
  $text = @()
  foreach ($task in @($stdoutTask, $stderrTask)) {
    if ($task.Result) {
      $text += [string]$task.Result
    }
  }
  return [pscustomobject]@{
    ExitCode = $process.ExitCode
    TimedOut = $false
    Text     = (($text -join "`n").Trim())
  }
}

function Get-TailscaleStatus {
  param([int]$Timeout = 20)
  $result = Invoke-Exe -FilePath $script:Tailscale -Arguments @('status', '--json') -Timeout $Timeout
  $parsed = $null
  if ($result.ExitCode -eq 0 -and $result.Text) {
    try {
      $parsed = $result.Text | ConvertFrom-Json
    } catch {
      $parsed = $null
    }
  }
  return [pscustomobject]@{
    Result = $result
    Status = $parsed
  }
}

$script:Tailscale = Find-Tailscale
Write-Host "Tailscale CLI : $script:Tailscale"
$version = Invoke-Exe -FilePath $script:Tailscale -Arguments @('version') -Timeout 15
if ($version.ExitCode -eq 0 -and $version.Text) {
  Write-Host "Tailscale     : $(($version.Text -split "`r?`n")[0])"
} else {
  Write-Host "Tailscale     : version could not be read: $($version.Text)" -ForegroundColor Yellow
}

$service = Get-Service -Name 'Tailscale' -ErrorAction SilentlyContinue
if (-not $service) {
  throw 'The Tailscale Windows service is not installed. Reinstall Tailscale, sign in, then rerun this script.'
}
Write-Host "Service       : $($service.Status) / $($service.StartType)"

$snapshot = Get-TailscaleStatus -Timeout $TimeoutSeconds
$daemonDown = $false
if ($snapshot.Result.TimedOut) {
  $daemonDown = $true
} elseif ($snapshot.Result.ExitCode -ne 0) {
  $hint = 'local-tailscaled|local tailscaled|\\pipe\\|cannot find the file|connection refused|not running'
  if ($snapshot.Result.Text -match $hint) {
    $daemonDown = $true
  }
}

if ($daemonDown) {
  Write-Host ''
  Write-Host 'PROBLEM: the Tailscale service process is running but its local API is not answering.' -ForegroundColor Yellow
  Write-Host "  $($snapshot.Result.Text)"
  Write-Host '  Without that named pipe the tray app, `tailscale status` and Personal Cloud remote access'
  Write-Host '  cannot work, and no Tailscale adapter (100.x.x.x) is created on this PC.'
  Write-Host '  If restarting the service does not help, tailscaled is crash-looping at startup:'
  Write-Host '  look for repeated "Exception 0xc0000005" entries in C:\ProgramData\Tailscale\Logs,'
  Write-Host '  then reinstall Tailscale (the node key in server-state.conf is kept) and run tailscale up.'
} elseif ($snapshot.Status) {
  $state = [string]$snapshot.Status.BackendState
  $dnsName = ([string]$snapshot.Status.Self.DNSName).TrimEnd('.')
  Write-Host "Backend state : $state"
  if ($dnsName) {
    Write-Host "MagicDNS name : $dnsName"
  }
  if ($snapshot.Status.Self.TailscaleIPs) {
    $ips = @($snapshot.Status.Self.TailscaleIPs)
    if ($ips.Count) {
      Write-Host "Tailscale IPs : $($ips -join ', ')"
    }
  }
  if ($state -ne 'Running') {
    Write-Host ''
    Write-Host "Tailscale is installed but not connected (state: $state)." -ForegroundColor Yellow
    Write-Host "  Run: & '$script:Tailscale' up"
  }
} else {
  Write-Host ''
  Write-Host 'PROBLEM: `tailscale status` did not return usable output.' -ForegroundColor Yellow
  Write-Host "  $($snapshot.Result.Text)"
}

if (-not $Repair) {
  Write-Host ''
  if ($daemonDown) {
    Write-Host 'Fix (run from an Administrator PowerShell):' -ForegroundColor Cyan
    Write-Host '  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\repair-tailscale.ps1 -Repair'
    exit 1
  }
  Write-Host 'Tailscale is answering. Use -Repair only when the CLI or Serve commands misbehave.'
  exit 0
}

if (-not (Test-Elevated)) {
  throw 'Restarting the Tailscale service needs an elevated PowerShell window. Open PowerShell as Administrator and rerun with -Repair.'
}

Write-Host ''
Write-Host 'Restarting the Tailscale service ...'
$stop = Invoke-Exe -FilePath 'sc.exe' -Arguments @('stop', 'Tailscale') -Timeout 25
Write-Host "  sc stop: $($stop.Text)"
$deadline = (Get-Date).AddSeconds(15)
while ((Get-Service -Name 'Tailscale').Status -ne 'Stopped' -and (Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 1
}

if ((Get-Service -Name 'Tailscale').Status -ne 'Stopped') {
  # A wedged daemon ignores the stop request; SCM restarts it from its failure actions.
  $stuck = @(Get-Process -Name 'tailscaled' -ErrorAction SilentlyContinue)
  if ($stuck.Count) {
    Write-Host "  The service did not stop; ending tailscaled.exe (PID $(($stuck | ForEach-Object { $_.Id }) -join ', ')) ..."
    $stuck | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 4
  }
}

$start = Invoke-Exe -FilePath 'sc.exe' -Arguments @('start', 'Tailscale') -Timeout 25
Write-Host "  sc start: $($start.Text)"
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Service -Name 'Tailscale').Status -ne 'Running' -and (Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 1
}
Write-Host "Service       : $((Get-Service -Name 'Tailscale').Status) / $((Get-Service -Name 'Tailscale').StartType)"

Write-Host 'Waiting for the local API to answer ...'
$deadline = (Get-Date).AddSeconds([Math]::Max($TimeoutSeconds, 30))
$verified = $null
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  $attempt = Get-TailscaleStatus -Timeout 15
  if ($attempt.Status) {
    $verified = $attempt.Status
    break
  }
}

if (-not $verified) {
  throw 'The Tailscale service restarted but its local API still does not answer. tailscaled is probably crash-looping: repeated "Exception 0xc0000005" entries in C:\ProgramData\Tailscale\Logs. Reinstall Tailscale from https://tailscale.com/download/windows (the node key in server-state.conf is kept), run "tailscale up", then rerun scripts\configure-tailscale-serve.ps1. Reboot the PC if a reinstall does not help.'
}

$finalState = [string]$verified.BackendState
$finalDns = ([string]$verified.Self.DNSName).TrimEnd('.')
Write-Host "Backend state : $finalState"
if ($finalDns) {
  Write-Host "MagicDNS name : $finalDns"
}
if ($verified.Self.TailscaleIPs) {
  $finalIps = @($verified.Self.TailscaleIPs)
  if ($finalIps.Count) {
    Write-Host "Tailscale IPs : $($finalIps -join ', ')"
  }
}

if ($finalState -ne 'Running') {
  Write-Host ''
  Write-Host "Tailscale needs to sign in again. Run: & '$script:Tailscale' up" -ForegroundColor Yellow
  Write-Host 'Then rerun scripts\configure-tailscale-serve.ps1 (elevated) if Serve was lost.'
  exit 1
}

$serve = Invoke-Exe -FilePath $script:Tailscale -Arguments @('serve', 'status') -Timeout 20
Write-Host ''
Write-Host 'Serve status:'
Write-Host $(if ($serve.Text) { $serve.Text } else { '(no Serve mounts configured)' })
Write-Host ''
Write-Host 'Tailscale is healthy again.'
exit 0
