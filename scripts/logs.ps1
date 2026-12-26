<#
Read-only look at an app's logs and tasks: copies app.db, app.db-wal and app.db-shm into a temp
folder and prints (UTF-8) the app_logs rows since a time, then the most recently updated tasks
and video tasks with their status. The live database is never opened and the data folder is
never written to.

  powershell -ExecutionPolicy Bypass -File scripts\logs.ps1 -Since 14:30
  powershell -ExecutionPolicy Bypass -File scripts\logs.ps1 -Since 2026-12-02T13:00:00Z -DataDir 'D:\path\to\data'

-Since   ISO time (without a zone: local time) or HH:mm today (local). Output times are UTC.
-DataDir default: the data folder of the canvas line's local profile (.local\profile-source-canvas.txt,
         its data-location.txt first); -ProfileName '' picks the default profile (profile-source.txt).
#>
param(
    [Parameter(Mandatory = $true)][string]$Since,
    [string]$DataDir = '',
    [string]$ProfileName = 'canvas',
    [int]$Tasks = 8,
    [int]$Limit = 300
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'env.ps1')
. (Join-Path $PSScriptRoot 'local-profile.ps1')

if (-not $DataDir) {
    $DataDir = Get-LocalProfileDataDirectory -ProjectRoot $script:IWToolRoot -ProfileName $ProfileName
    if (-not $DataDir) { throw 'No local profile recorded; pass -DataDir' }
}
$DataDir = [IO.Path]::GetFullPath($DataDir)
if (-not (Test-Path -LiteralPath (Join-Path $DataDir 'app.db') -PathType Leaf)) { throw "No app.db in $DataDir" }

$python = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $python) { $python = 'C:\Users\Administrator\AppData\Local\Programs\Python\Python313\python.exe' }
if (-not (Test-Path -LiteralPath $python)) { throw 'Python not found' }

$copy = Join-Path ([IO.Path]::GetTempPath()) ('iw-logs-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $copy | Out-Null
try {
    foreach ($name in 'app.db', 'app.db-wal', 'app.db-shm') {
        $source = Join-Path $DataDir $name
        if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination (Join-Path $copy $name) }
    }
    Write-Output "data: $DataDir (copied to a temp folder)"
    & $python -I (Join-Path $PSScriptRoot 'logs.py') $copy $Since $Tasks $Limit
    if ($LASTEXITCODE -ne 0) { throw "logs.py failed with exit code $LASTEXITCODE" }
} finally {
    Remove-Item -LiteralPath $copy -Recurse -Force -ErrorAction SilentlyContinue
}
