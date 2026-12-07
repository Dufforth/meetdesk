# Builds the Windows installer + portable exe and publishes them as a GitHub release
# for the version in package.json. Release notes come from that version's CHANGELOG.md section.
#   powershell -File scripts\release.ps1          # build, tag, push, create the release
#   powershell -File scripts\release.ps1 -Draft   # create it as a draft
param([switch]$Draft)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$tag = "v$version"
if (git status --porcelain) { throw 'Commit your changes first (the working tree is not clean).' }
if (git tag --list $tag) { throw "Tag $tag already exists: bump the version in package.json and add a CHANGELOG entry." }

# Release notes = the CHANGELOG section for this version
$lines = Get-Content CHANGELOG.md -Encoding utf8
$start = ($lines | Select-String -Pattern "^## \[$([regex]::Escape($version))\]").LineNumber
if (-not $start) { throw "CHANGELOG.md has no '## [$version]' section." }
$notes = @(); for ($i = $start; $i -lt $lines.Count -and $lines[$i] -notmatch '^## \[|^\[\d'; $i++) { $notes += $lines[$i] }
$notesFile = Join-Path $env:TEMP "meetdesk-notes-$version.md"
[IO.File]::WriteAllText($notesFile, ($notes -join "`n").Trim(), (New-Object Text.UTF8Encoding $false))

Write-Host "Building MeetDesk $version installer..."
Remove-Item dist -Recurse -Force -ErrorAction SilentlyContinue
$log = Join-Path $env:TEMP 'meetdesk-release-build.log'
npx electron-builder --win nsis portable --x64 *> $log
if ($LASTEXITCODE -ne 0) { Get-Content $log -Tail 15; throw "Build failed (full log: $log)" }
$assets = @("dist\MeetDesk-Setup-$version.exe", "dist\MeetDesk-Portable-$version.exe")
foreach ($a in $assets) { if (-not (Test-Path $a)) { throw "Missing $a" } }

git tag $tag
git push origin HEAD $tag
$ghArgs = @('release', 'create', $tag) + $assets + @('--title', "MeetDesk $version", '--notes-file', $notesFile)
if ($Draft) { $ghArgs += '--draft' }
gh @ghArgs
