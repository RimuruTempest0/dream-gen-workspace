# Makes the film component (成片组件): the ZIP the program downloads when it needs ffmpeg and
# has none, because a one-click update cannot bring one (docs/adr/0007). Its five entries are
# the five files scripts\build.ps1 puts into ffmpeg\ of the full package. Order and timestamps
# are fixed, so two runs give the same bytes; internal\ffmpegpack pins the result, and the
# program installs nothing that differs from it. Upload the ZIP to the release by hand; it is
# never part of a release folder, a package or git.
param([string]$OutputDirectory = '.tools\ffmpeg-component')
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
# A change to any byte of the component needs a new name here and in internal\ffmpegpack:
# programs already delivered keep asking for the old name with the old hash.
$componentName = 'ImageWorkbench-ffmpeg-n8.1.3-41-r1.zip'

if (-not [IO.Path]::IsPathRooted($OutputDirectory)) { $OutputDirectory = Join-Path $projectRoot $OutputDirectory }
$outputRoot = [IO.Path]::GetFullPath($OutputDirectory)
if ($outputRoot -split '[\\/]' -contains 'release') { throw 'The component is never written into a release folder' }

# The same ffmpeg.exe as the full package: the hash is the one build.ps1 pins.
$buildScript = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'build.ps1') -Raw -Encoding UTF8
$pinned = [regex]::Match($buildScript, "\`$ffmpegExpectedSHA256\s*=\s*'([0-9A-Fa-f]{64})'")
if (-not $pinned.Success) { throw 'scripts\build.ps1 no longer pins $ffmpegExpectedSHA256' }
$ffmpegSource = Join-Path $projectRoot '.tools\ffmpeg'
$ffmpegSourceExe = Join-Path $ffmpegSource 'bin\ffmpeg.exe'
if (-not (Test-Path -LiteralPath $ffmpegSourceExe)) { throw 'ffmpeg.exe not found in .tools\ffmpeg\bin (docs/adr/0007)' }
if ((Get-FileHash -LiteralPath $ffmpegSourceExe -Algorithm SHA256).Hash -ne $pinned.Groups[1].Value) { throw 'ffmpeg.exe fingerprint does not match the one pinned in build.ps1' }

$files = @(
    @{ Name = 'ffmpeg.exe'; Source = $ffmpegSourceExe },
    @{ Name = 'LICENSE.txt'; Source = (Join-Path $ffmpegSource 'LICENSE.txt') },
    @{ Name = 'COPYING.GPLv3.txt'; Source = (Join-Path $PSScriptRoot 'COPYING.GPLv3.txt') },
    @{ Name = 'THIRD-PARTY.txt'; Source = (Join-Path $PSScriptRoot 'ffmpeg-third-party.txt') },
    @{ Name = '来源说明.txt'; Source = (Join-Path $PSScriptRoot 'ffmpeg-notice.txt') }
)
foreach ($file in $files) { if (-not (Test-Path -LiteralPath $file.Source)) { throw "Missing $($file.Source)" } }

Add-Type -AssemblyName System.IO.Compression
New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null
$target = Join-Path $outputRoot $componentName
$partial = "$target.partial"
# The clock time is what a ZIP stores, so this is the same on every computer.
$stamp = New-Object DateTimeOffset 2026, 11, 24, 0, 0, 0, ([TimeSpan]::Zero)
$stream = [IO.File]::Open($partial, [IO.FileMode]::Create, [IO.FileAccess]::ReadWrite)
try {
    $zip = New-Object IO.Compression.ZipArchive($stream, [IO.Compression.ZipArchiveMode]::Create, $true)
    try {
        foreach ($file in $files) {
            $entry = $zip.CreateEntry("ffmpeg/$($file.Name)", [IO.Compression.CompressionLevel]::Optimal)
            $entry.LastWriteTime = $stamp
            $source = [IO.File]::OpenRead($file.Source)
            try {
                $sink = $entry.Open()
                try { $source.CopyTo($sink) } finally { $sink.Dispose() }
            } finally { $source.Dispose() }
        }
    } finally { $zip.Dispose() }
} finally { $stream.Dispose() }
Move-Item -LiteralPath $partial -Destination $target -Force

$size = (Get-Item -LiteralPath $target).Length
$sum = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Output "Component: $componentName"
Write-Output "Size:      $size"
Write-Output "SHA-256:   $sum"
Write-Output "Written to $target"
$package = Get-Content -LiteralPath (Join-Path $projectRoot 'internal\ffmpegpack\ffmpegpack.go') -Raw -Encoding UTF8
if ($package -notmatch "\bSize\s+int64\s*=\s*$size\b" -or $package -notmatch "\bSHA256\s*=\s*`"$sum`"") {
    Write-Warning 'These numbers differ from internal\ffmpegpack: programs would refuse this file. Do not upload it until the package is updated (and the name, when a component of this name was ever uploaded).'
}
