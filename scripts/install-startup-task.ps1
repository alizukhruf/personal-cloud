[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$TaskName = 'Personal Cloud',
  [string]$ProjectRoot = '',
  [switch]$Remove
)

$ErrorActionPreference = 'Stop'
if (-not $ProjectRoot) {
  $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
  $ProjectRoot = Split-Path -Parent $scriptDir
}
$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path
$startScript = Join-Path $ProjectRoot 'scripts\start-cloud.ps1'

if ($Remove) {
  if ($PSCmdlet.ShouldProcess($TaskName, 'Remove scheduled task')) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Removed scheduled task '$TaskName'."
  }
  exit 0
}

if (-not (Test-Path -LiteralPath $startScript)) {
  throw "Startup script not found: $startScript"
}

$userId = "$env:USERDOMAIN\$env:USERNAME"
$arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -ProjectRoot "{1}"' -f $startScript, $ProjectRoot

$action = New-ScheduledTaskAction `
  -Execute 'powershell.exe' `
  -Argument $arguments `
  -WorkingDirectory $ProjectRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1)

if (-not $PSCmdlet.ShouldProcess($TaskName, "Register logon task for $userId")) {
  exit 0
}

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Description 'Starts the Personal Cloud backend after this user signs in.' `
  -Force | Out-Null

Write-Host "Registered '$TaskName' for $userId at sign-in."
Write-Host "Start now with: Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "Remove with: powershell -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Remove"
