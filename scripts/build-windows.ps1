[CmdletBinding()]
param(
  [switch]$Clean,
  [switch]$SkipInstall,
  [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

function Invoke-Checked {
  param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter(Mandatory = $true)][scriptblock]$Action
  )
  Write-Host "==> $Label" -ForegroundColor Cyan
  & $Action
  if ($LASTEXITCODE -ne 0) {
    throw "$Label failed with exit code $LASTEXITCODE."
  }
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js 22.13 or newer is required to build Personal Cloud.'
}
$nodeVersion = (node -p "process.versions.node")
$nodeMajor = [int]($nodeVersion.Split('.')[0])
if ($nodeMajor -lt 22) {
  throw "Node.js 22.13 or newer is required; found $nodeVersion."
}

if ($Clean) {
  $release = Join-Path $root 'release'
  if (Test-Path -LiteralPath $release) {
    Write-Host "==> Removing previous installer output" -ForegroundColor Cyan
    Remove-Item -LiteralPath $release -Recurse -Force
  }
}

if (-not $SkipInstall -and -not (Test-Path -LiteralPath (Join-Path $root 'node_modules'))) {
  $packageLock = Join-Path $root 'package-lock.json'
  if (Test-Path -LiteralPath $packageLock) {
    Invoke-Checked -Label 'Installing locked dependencies' -Action { & npm.cmd ci --no-audit --no-fund }
  } else {
    Invoke-Checked -Label 'Installing dependencies' -Action { & npm.cmd install --no-audit --no-fund }
  }
}

Invoke-Checked -Label 'Generating application icons' -Action {
  $iconScript = Join-Path $root 'scripts\generate-icons.ps1'
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $iconScript
  if ($LASTEXITCODE -ne 0) { throw 'Generating the application icon failed.' }
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $iconScript -OutputPath (Join-Path $root 'build\icon-manager.ico') -Variant manager
}

if (-not $SkipTests) {
  Invoke-Checked -Label 'Running backend smoke test' -Action { & npm.cmd run test:backend }
}

Invoke-Checked -Label 'Building the web application' -Action { & npm.cmd run build }
Invoke-Checked -Label 'Packaging the Windows x64 installer' -Action {
  & (Join-Path $root 'node_modules\.bin\electron-builder.cmd') --win nsis --x64
}
Invoke-Checked -Label 'Verifying the packaged Personal Cloud app' -Action {
  & node (Join-Path $root 'scripts\verify-bundle.mjs') (Join-Path $root 'release\win-unpacked\resources')
}
Invoke-Checked -Label 'Packaging the Server Manager installer' -Action {
  & (Join-Path $root 'node_modules\.bin\electron-builder.cmd') --config electron-builder.manager.yml --win nsis --x64
}
Invoke-Checked -Label 'Verifying the packaged Server Manager app' -Action {
  & node (Join-Path $root 'scripts\verify-bundle.mjs') (Join-Path $root 'release\win-unpacked\resources')
}

$package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$installers = @(
  (Join-Path $root "release\Personal-Cloud-Setup-$($package.version)-x64.exe"),
  (Join-Path $root "release\Personal-Cloud-Server-Manager-Setup-$($package.version)-x64.exe")
)
foreach ($installer in $installers) {
  if (-not (Test-Path -LiteralPath $installer)) {
    throw "The installer was not produced at $installer. Review the electron-builder output above."
  }
}

Invoke-Checked -Label 'Bundling both installers into one ZIP' -Action { & npm.cmd run dist:zip }

$bundle = Join-Path $root "release\Personal-Cloud-Desktop-$($package.version)-x64.zip"
if (-not (Test-Path -LiteralPath $bundle)) {
  throw "The ZIP bundle was not produced at $bundle."
}

Write-Host ''
Write-Host 'Personal Cloud installers ready' -ForegroundColor Green
foreach ($installer in $installers) {
  $file = Get-Item -LiteralPath $installer
  $hash = Get-FileHash -LiteralPath $installer -Algorithm SHA256
  Write-Host "  $($file.Name)"
  Write-Host "    Size:   $([math]::Round($file.Length / 1MB, 2)) MB"
  Write-Host "    SHA256: $($hash.Hash)"
}

$bundleFile = Get-Item -LiteralPath $bundle
$bundleHash = Get-FileHash -LiteralPath $bundle -Algorithm SHA256
Write-Host ''
Write-Host 'Give this file to any Windows 10/11 x64 PC:' -ForegroundColor Green
Write-Host "  $($bundleFile.Name)"
Write-Host "    Size:   $([math]::Round($bundleFile.Length / 1MB, 2)) MB"
Write-Host "    SHA256: $($bundleHash.Hash)"
