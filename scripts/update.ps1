# Builds MeetDesk from this folder and installs it over %LOCALAPPDATA%\Programs\MeetDesk
# (where the Desktop and Start-menu shortcuts point). Settings in %APPDATA%\MeetDesk are kept.
#   powershell -File scripts\update.ps1            # build + install + start
#   powershell -File scripts\update.ps1 -Force     # also closes a running MeetDesk first
#   powershell -File scripts\update.ps1 -NoLaunch  # don't start it afterwards
param([switch]$Force, [switch]$NoLaunch)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$dst = Join-Path $env:LOCALAPPDATA 'Programs\MeetDesk'

$running = Get-Process MeetDesk -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($dst, [StringComparison]::OrdinalIgnoreCase) }
if ($running -and -not $Force) {
  Write-Host "MeetDesk is running. Close it (tray icon > Quit) and run this again, or add -Force to close it."
  exit 2
}

if (-not (Test-Path 'node_modules\electron\dist\electron.exe')) {
  npm install --no-audit --no-fund | Out-Null
  node node_modules\electron\install.js
}

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
Write-Host "Building MeetDesk $version..."
$log = Join-Path $env:TEMP 'meetdesk-build.log'
# Local builds use the Google Meet icon MeetDesk downloaded at runtime for the exe itself
# (taskbar pins, Explorer). It is written to build\local-icon.ico, which is gitignored:
# Google's logo is never committed to the public repo.
$builderArgs = @('--win', 'dir', '--x64')
$site = Join-Path $env:APPDATA 'MeetDesk\site-icon.png'
if (Test-Path $site) {
  Add-Type -AssemblyName System.Drawing
  $src = [Drawing.Image]::FromFile($site)
  $bmp = New-Object Drawing.Bitmap 256, 256
  $gfx = [Drawing.Graphics]::FromImage($bmp); $gfx.InterpolationMode = 'HighQualityBicubic'; $gfx.DrawImage($src, 0, 0, 256, 256); $gfx.Dispose(); $src.Dispose()
  $ms = New-Object IO.MemoryStream; $bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  $png = $ms.ToArray()
  $hdr = New-Object byte[] 22
  [BitConverter]::GetBytes([uint16]1).CopyTo($hdr, 2); [BitConverter]::GetBytes([uint16]1).CopyTo($hdr, 4)
  [BitConverter]::GetBytes([uint16]1).CopyTo($hdr, 10); [BitConverter]::GetBytes([uint16]32).CopyTo($hdr, 12)
  [BitConverter]::GetBytes([uint32]$png.Length).CopyTo($hdr, 14); [BitConverter]::GetBytes([uint32]22).CopyTo($hdr, 18)
  [IO.File]::WriteAllBytes((Join-Path $root 'build\local-icon.ico'), [byte[]]($hdr + $png))
  $builderArgs += '-c.win.icon=build/local-icon.ico'
}
npx electron-builder @builderArgs *> $log
if ($LASTEXITCODE -ne 0) { Get-Content $log -Tail 15; throw "Build failed (full log: $log)" }

if ($running) { $running | Stop-Process -Force; Start-Sleep -Seconds 2 }
robocopy (Join-Path $root 'dist\win-unpacked') $dst /MIR /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Copy to $dst failed (robocopy code $LASTEXITCODE)" }
Write-Host "Installed MeetDesk $version to $dst"

if (-not $NoLaunch) { Start-Process (Join-Path $dst 'MeetDesk.exe') }
