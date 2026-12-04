param(
  [string]$OutputPath = '',
  [ValidateSet('default', 'manager')]
  [string]$Variant = 'default'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
if (-not $OutputPath) { $OutputPath = Join-Path $root 'build\icon.ico' }
$buildDir = Split-Path -Parent $OutputPath
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null

function New-RoundedPath {
  param(
    [System.Drawing.RectangleF]$Rect,
    [float]$Radius
  )
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $diameter = $Radius * 2
  $arc = New-Object System.Drawing.RectangleF($Rect.X, $Rect.Y, $diameter, $diameter)
  $path.AddArc($arc, 180, 90)
  $arc.X = $Rect.Right - $diameter
  $path.AddArc($arc, 270, 90)
  $arc.Y = $Rect.Bottom - $diameter
  $path.AddArc($arc, 0, 90)
  $arc.X = $Rect.X
  $path.AddArc($arc, 90, 90)
  $path.CloseFigure()
  return $path
}

function New-IconBitmap {
  param([int]$Size)

  $bitmap = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $graphics.Clear([System.Drawing.Color]::Transparent)
  $scale = $Size / 256.0
  $graphics.ScaleTransform($scale, $scale)

  $bounds = New-Object System.Drawing.RectangleF(8, 8, 240, 240)
  $backgroundPath = New-RoundedPath -Rect $bounds -Radius 52

  # The Server Manager build gets a teal/sky badge so the two tray icons and
  # shortcuts are easy to tell apart next to the Personal Cloud app.
  $accentStart = [System.Drawing.Color]::FromArgb(255, 28, 112, 255)
  $accentEnd = [System.Drawing.Color]::FromArgb(255, 56, 189, 248)
  if ($Variant -eq 'manager') {
    $accentStart = [System.Drawing.Color]::FromArgb(255, 0, 124, 138)
    $accentEnd = [System.Drawing.Color]::FromArgb(255, 14, 116, 144)
  }

  $background = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $bounds,
    $accentStart,
    $accentEnd,
    42.0
  )
  $graphics.FillPath($background, $backgroundPath)

  $glow = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.RectangleF(8, 8, 240, 132)),
    [System.Drawing.Color]::FromArgb(86, 255, 255, 255),
    [System.Drawing.Color]::FromArgb(0, 255, 255, 255),
    90.0
  )
  $graphics.FillPath($glow, $backgroundPath)

  $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 245, 250, 255))
  $graphics.FillEllipse($white, 60, 104, 88, 88)
  $graphics.FillEllipse($white, 106, 78, 100, 100)
  $graphics.FillEllipse($white, 150, 110, 76, 76)
  $base = New-RoundedPath -Rect (New-Object System.Drawing.RectangleF(62, 142, 162, 50)) -Radius 25
  $graphics.FillPath($white, $base)
  $graphics.FillRectangle($white, 84, 142, 120, 32)

  $bolt = New-Object System.Drawing.Drawing2D.GraphicsPath
  $bolt.AddPolygon(@(
    (New-Object System.Drawing.PointF(140, 98)),
    (New-Object System.Drawing.PointF(104, 158)),
    (New-Object System.Drawing.PointF(132, 158)),
    (New-Object System.Drawing.PointF(114, 204)),
    (New-Object System.Drawing.PointF(166, 138)),
    (New-Object System.Drawing.PointF(137, 138)),
    (New-Object System.Drawing.PointF(156, 98))
  ))
  $boltBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.RectangleF(104, 98, 62, 106)),
    [System.Drawing.Color]::FromArgb(255, 22, 99, 245),
    [System.Drawing.Color]::FromArgb(255, 20, 190, 184),
    90.0
  )
  $graphics.FillPath($boltBrush, $bolt)
  $boltPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(80, 255, 255, 255), 2.2)
  $graphics.DrawPath($boltPen, $bolt)

  $rimPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(52, 255, 255, 255), 3.0)
  $graphics.DrawPath($rimPen, $backgroundPath)

  $graphics.Dispose()
  $background.Dispose()
  $glow.Dispose()
  $backgroundPath.Dispose()
  $base.Dispose()
  $white.Dispose()
  $bolt.Dispose()
  $boltBrush.Dispose()
  $boltPen.Dispose()
  $rimPen.Dispose()
  return $bitmap
}

$sizes = @(16, 24, 32, 48, 64, 128, 256)
$frames = @()
foreach ($size in $sizes) {
  $bitmap = New-IconBitmap -Size $size
  $stream = New-Object System.IO.MemoryStream
  $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  $frames += [pscustomobject]@{ Size = $size; Bytes = $stream.ToArray() }
  $stream.Dispose()
  $bitmap.Dispose()
}

$iconStream = New-Object System.IO.MemoryStream
$writer = New-Object System.IO.BinaryWriter($iconStream)
$writer.Write([UInt16]0)
$writer.Write([UInt16]1)
$writer.Write([UInt16]$frames.Count)
$offset = 6 + (16 * $frames.Count)
foreach ($frame in $frames) {
  $dimension = if ($frame.Size -ge 256) { 0 } else { $frame.Size }
  $writer.Write([Byte]$dimension)
  $writer.Write([Byte]$dimension)
  $writer.Write([Byte]0)
  $writer.Write([Byte]0)
  $writer.Write([UInt16]1)
  $writer.Write([UInt16]32)
  $writer.Write([UInt32]$frame.Bytes.Length)
  $writer.Write([UInt32]$offset)
  $offset += $frame.Bytes.Length
}
foreach ($frame in $frames) { $writer.Write($frame.Bytes) }
$writer.Flush()
[System.IO.File]::WriteAllBytes($OutputPath, $iconStream.ToArray())
$writer.Dispose()
$iconStream.Dispose()

$preview = New-IconBitmap -Size 256
$pngName = "{0}.png" -f [System.IO.Path]::GetFileNameWithoutExtension($OutputPath)
$pngPath = Join-Path $buildDir $pngName
$preview.Save($pngPath, [System.Drawing.Imaging.ImageFormat]::Png)
$preview.Dispose()

Write-Output "Generated $OutputPath ($($sizes -join ', ') px, variant $Variant)"
