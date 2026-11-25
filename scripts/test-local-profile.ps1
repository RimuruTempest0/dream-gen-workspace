$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'local-profile.ps1')
$projectRoot = Split-Path -Parent $PSScriptRoot
$fixture = Join-Path $projectRoot ('.tools\profile-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture -Force | Out-Null
function Assert-True([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}
function New-TestData([string]$Directory) {
    New-Item -ItemType Directory -Path (Join-Path $Directory 'secrets') -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $Directory 'app.db'), 'test-database')
    [IO.File]::WriteAllText((Join-Path $Directory 'secrets\fixture.bin'), 'encrypted-test-placeholder')
}
function Assert-Rejected([scriptblock]$Action, [string]$Message) {
    $rejected = $false
    try { & $Action } catch { $rejected = $true }
    Assert-True $rejected $Message
}

Assert-True ($null -eq (Get-LocalProfileDataDirectory $fixture)) 'Fresh checkouts must have no local profile'
$oldRelease = Join-Path $fixture 'old release'
$originalData = Join-Path $oldRelease 'data'
New-TestData $originalData
Save-LocalProfileSource $fixture $oldRelease
Assert-True ((Get-LocalProfileDataDirectory $fixture) -eq $originalData) 'Registration failed'

$newRelease = Join-Path $fixture 'new release'
Set-LocalReleaseProfile $fixture $newRelease (Get-LocalProfileDataDirectory $fixture)
Assert-True ((Get-ApplicationDataDirectory $newRelease) -eq $originalData) 'New release lost the saved configuration'
Assert-True (-not (Test-Path -LiteralPath (Join-Path $newRelease 'data'))) 'Profile was copied instead of reused'
$pointer = [IO.File]::ReadAllBytes((Join-Path $newRelease 'data-location.txt'))
Assert-True ($pointer[0] -ne 0xEF) 'Go cannot resolve a UTF-8 BOM in the pointer'

# A subsequent in-app move may save a relative preference; next build must follow it.
$migratedData = Join-Path $newRelease 'migrated data'
New-TestData $migratedData
[IO.File]::WriteAllText((Join-Path $newRelease 'data-location.txt'), " migrated data`n")
Assert-True ((Get-LocalProfileDataDirectory $fixture) -eq $migratedData) 'Changed data location was ignored'
$nextRelease = Join-Path $fixture 'next release'
Set-LocalReleaseProfile $fixture $nextRelease (Get-LocalProfileDataDirectory $fixture)
Assert-True ((Get-ApplicationDataDirectory $nextRelease) -eq $migratedData) 'Third version lost migrated data'
Set-LocalReleaseProfile $fixture $nextRelease $migratedData

$conflict = Join-Path $fixture 'other release'
New-TestData (Join-Path $conflict 'data')
Assert-Rejected { Set-LocalReleaseProfile $fixture $conflict $migratedData } 'Existing user data was silently replaced'
Assert-True (-not (Test-Path -LiteralPath (Join-Path $conflict 'data-location.txt'))) 'Rejected build changed target configuration'
[IO.File]::WriteAllText((Join-Path $conflict 'data-location.txt'), (Join-Path $fixture 'missing data'))
Assert-Rejected { Set-LocalReleaseProfile $fixture $conflict $migratedData } 'Existing broken preference was silently replaced'

# A named profile (the canvas line builds with -ProfileName canvas) keeps its own record
# and never touches the default one.
$defaultRecordFile = Join-Path $fixture '.local\profile-source.txt'
$defaultRecord = [IO.File]::ReadAllText($defaultRecordFile)
$canvasRecordFile = Join-Path $fixture '.local\profile-source-canvas.txt'
Assert-True ($null -eq (Get-LocalProfileDataDirectory $fixture 'canvas')) 'A profile that was never recorded must not fall back to the default one'
$canvasRelease = Join-Path $fixture 'canvas release'
$canvasData = Join-Path $fixture 'canvas data'
New-TestData $canvasData
New-Item -ItemType Directory -Path $canvasRelease | Out-Null
[IO.File]::WriteAllText((Join-Path $canvasRelease 'data-location.txt'), $canvasData)
Save-LocalProfileSource $fixture $canvasRelease 'canvas'
Assert-True ([IO.File]::ReadAllText($canvasRecordFile) -eq $canvasRelease) 'The named record was not written to profile-source-canvas.txt'
Assert-True ((Get-LocalProfileDataDirectory $fixture 'canvas') -eq $canvasData) 'Named profile lost its data location'
Assert-True ((Get-LocalProfileDataDirectory $fixture) -eq $migratedData) 'Named profile changed the default profile'
Assert-True ([IO.File]::ReadAllText($defaultRecordFile) -eq $defaultRecord) 'Named profile rewrote profile-source.txt'
$canvasNext = Join-Path $fixture 'canvas next'
Set-LocalReleaseProfile $fixture $canvasNext (Get-LocalProfileDataDirectory $fixture 'canvas') 'canvas'
Assert-True ((Get-ApplicationDataDirectory $canvasNext) -eq $canvasData) 'Canvas release did not reuse the canvas data'
Assert-True ([IO.File]::ReadAllText($canvasRecordFile) -eq $canvasNext) 'Canvas build did not move its own record to the new release'
Assert-True ([IO.File]::ReadAllText($defaultRecordFile) -eq $defaultRecord) 'Canvas build took over profile-source.txt'
# Without a profile name the behaviour is unchanged: the default record follows the release.
$defaultNext = Join-Path $fixture 'default next'
Set-LocalReleaseProfile $fixture $defaultNext (Get-LocalProfileDataDirectory $fixture)
Assert-True ([IO.File]::ReadAllText($defaultRecordFile) -eq $defaultNext) 'Default build stopped following its own record'
Assert-True ([IO.File]::ReadAllText($canvasRecordFile) -eq $canvasNext) 'Default build changed the canvas record'
Set-LocalReleaseProfile $fixture $nextRelease $migratedData
Assert-Rejected { Get-LocalProfileSourceFile $fixture '..\evil' } 'A profile name with path characters was accepted'
# packcheck: a canvas-line build scans the canvas data and the default profile's data; a default build only its own.
$scanCanvas = @(Get-PackCheckDataDirectories $fixture 'canvas' $canvasData)
Assert-True ($scanCanvas.Count -eq 2 -and $scanCanvas[0] -eq $canvasData -and $scanCanvas[1] -eq $migratedData) "A canvas build must scan both data directories, got: $($scanCanvas -join ' | ')"
$scanDefault = @(Get-PackCheckDataDirectories $fixture '' $migratedData)
Assert-True ($scanDefault.Count -eq 1 -and $scanDefault[0] -eq $migratedData) 'A default build must scan only its own data directory'
$scanNone = @(Get-PackCheckDataDirectories $fixture 'canvas' $null)
Assert-True ($scanNone.Count -eq 0) 'A build without a local profile must not scan any data directory'
$scanSame = @(Get-PackCheckDataDirectories $fixture 'canvas' $migratedData)
Assert-True ($scanSame.Count -eq 1) 'The same data directory must be scanned once'
$noDefault = Join-Path $fixture 'no default'
$scanAlone = @(Get-PackCheckDataDirectories $noDefault 'canvas' $canvasData)
Assert-True ($scanAlone.Count -eq 1 -and $scanAlone[0] -eq $canvasData) 'A canvas build without a default record must scan its own data only'
# The build script wires the helper in for the shipping ZIP and the update ZIP.
$buildText = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'build.ps1'), [Text.Encoding]::UTF8)
Assert-True ($buildText.Contains('Get-PackCheckDataDirectories $projectRoot $ProfileName $localDataRoot')) 'build.ps1 does not use the packcheck data helper'
Assert-True ([regex]::Matches($buildText, 'if \(-not \(Test-PackageClean \$').Count -eq 2) 'build.ps1 must check both ZIPs with every data directory'
Assert-Rejected { Save-LocalProfileSource $fixture $canvasRelease 'a b' } 'A profile name with a space was accepted'

# Package the same explicit shipping entries used by build.ps1, with private files present.
# The manuals (one per display language) are read from build.ps1, so the two lists cannot drift.
$buildScript = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'build.ps1'), [Text.Encoding]::UTF8)
$manualList = [regex]::Match($buildScript, '(?m)^\$manuals = @\((.+)\)\s*$')
Assert-True $manualList.Success 'The manual list was not found in build.ps1'
$manuals = @([regex]::Matches($manualList.Groups[1].Value, "'([^']+)'") | ForEach-Object { $_.Groups[1].Value })
Assert-True ($manuals.Count -eq 5) "build.ps1 should ship five manuals, found $($manuals.Count)"
foreach ($directory in @('runtime', 'agent')) {
    New-Item -ItemType Directory -Path (Join-Path $nextRelease $directory) | Out-Null
    [IO.File]::WriteAllText((Join-Path $nextRelease "$directory\fixture.txt"), 'runtime')
}
foreach ($file in @('ImageWorkbench.exe', 'product-browser.exe', 'version.json') + $manuals) {
    [IO.File]::WriteAllText((Join-Path $nextRelease $file), 'shipping-fixture')
}
$shipping = @('ImageWorkbench.exe', 'product-browser.exe', 'runtime', 'agent', 'version.json') + $manuals | ForEach-Object { Join-Path $nextRelease $_ }
$archivePath = Join-Path $fixture 'shipping.zip'
Compress-Archive -LiteralPath $shipping -DestinationPath $archivePath
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($archivePath)
try {
    $entries = @($archive.Entries | ForEach-Object { $_.FullName })
    Assert-True (-not ($entries -match 'data-location|app\.db|secrets|\.local|product-browser[\\/]')) 'Shipping archive exposed local profile'
    Assert-True ($entries -contains 'product-browser.exe') 'Shipping archive is missing the product browser helper'
    foreach ($manual in $manuals) { Assert-True ($entries -contains $manual) "Shipping archive is missing the manual $manual" }
} finally { $archive.Dispose() }

[IO.File]::WriteAllText((Join-Path $nextRelease 'data-location.txt'), (Join-Path $fixture 'missing data'))
Assert-Rejected { Get-LocalProfileDataDirectory $fixture } 'Missing data must fail rather than create empty configuration'
Write-Output 'PASS: profile reuse, repeated versions, migrated location, separate named-profile record, existing-data protection, missing-data protection, BOM-free pointer, clean shipping ZIP'
