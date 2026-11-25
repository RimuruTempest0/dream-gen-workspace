# Local build preferences only. Never copy this profile into shipping archives.
function Get-ApplicationDataDirectory {
    param([Parameter(Mandatory)][string]$ApplicationDirectory)
    $applicationRoot = [IO.Path]::GetFullPath($ApplicationDirectory)
    $preference = Join-Path $applicationRoot 'data-location.txt'
    $dataRoot = Join-Path $applicationRoot 'data'
    if (Test-Path -LiteralPath $preference -PathType Leaf) {
        $saved = [IO.File]::ReadAllText($preference).Trim()
        if ($saved) {
            $dataRoot = if ([IO.Path]::IsPathRooted($saved)) { $saved } else { Join-Path $applicationRoot $saved }
        }
    }
    return [IO.Path]::GetFullPath($dataRoot)
}

function Assert-LocalProfileData {
    param([Parameter(Mandatory)][string]$DataDirectory)
    if (-not (Test-Path -LiteralPath (Join-Path $DataDirectory 'app.db') -PathType Leaf) -or
        -not (Test-Path -LiteralPath (Join-Path $DataDirectory 'secrets') -PathType Container)) {
        throw 'Remembered local data is unavailable. Restore its directory before building, or explicitly use -NoLocalProfile for a clean build.'
    }
}

# The record of the application whose data later builds reuse. The default is
# .local\profile-source.txt. A named profile (the canvas line uses -ProfileName canvas)
# has its own .local\profile-source-<name>.txt and never touches the default one.
function Get-LocalProfileSourceFile {
    param([Parameter(Mandatory)][string]$ProjectRoot, [string]$ProfileName)
    $fileName = 'profile-source.txt'
    if ($ProfileName) {
        if ($ProfileName -notmatch '^[A-Za-z0-9]+$') { throw 'Invalid local profile name: use letters and digits only' }
        $fileName = "profile-source-$ProfileName.txt"
    }
    return Join-Path (Join-Path $ProjectRoot '.local') $fileName
}

function Save-LocalProfileSource {
    param([Parameter(Mandatory)][string]$ProjectRoot, [Parameter(Mandatory)][string]$ApplicationDirectory, [string]$ProfileName)
    $sourceFile = Get-LocalProfileSourceFile $ProjectRoot $ProfileName
    $applicationRoot = [IO.Path]::GetFullPath($ApplicationDirectory)
    Assert-LocalProfileData (Get-ApplicationDataDirectory $applicationRoot)
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $sourceFile) | Out-Null
    [IO.File]::WriteAllText($sourceFile, $applicationRoot, [Text.UTF8Encoding]::new($false))
}

function Get-LocalProfileDataDirectory {
    param([Parameter(Mandatory)][string]$ProjectRoot, [string]$ProfileName)
    $sourceFile = Get-LocalProfileSourceFile $ProjectRoot $ProfileName
    if (-not (Test-Path -LiteralPath $sourceFile -PathType Leaf)) { return $null }
    $sourceRoot = [IO.File]::ReadAllText($sourceFile).Trim()
    if (-not $sourceRoot -or -not [IO.Path]::IsPathRooted($sourceRoot)) { throw 'Invalid local profile source directory' }
    $dataRoot = Get-ApplicationDataDirectory $sourceRoot
    Assert-LocalProfileData $dataRoot
    return $dataRoot
}

# The data directories packcheck scans a build's ZIPs against: the build's own and, for a
# named-profile build (the canvas line), also the default profile's when it is recorded, so
# the leak check covers both sets of connections. A default build checks only its own.
# When the default profile's record exists but its data is unavailable, the extra scan is
# skipped with a warning rather than blocking the build.
function Get-PackCheckDataDirectories {
    param([Parameter(Mandatory)][string]$ProjectRoot, [string]$ProfileName, [string]$DataDirectory)
    $roots = @()
    if (-not $DataDirectory) { return $roots }
    $roots += [IO.Path]::GetFullPath($DataDirectory)
    if ($ProfileName) {
        $other = $null
        try { $other = Get-LocalProfileDataDirectory $ProjectRoot } catch { Write-Warning "The default profile's data is unavailable, so its connections are not part of the package check: $($_.Exception.Message)" }
        if ($other -and -not [string]::Equals($other, $roots[0], [StringComparison]::OrdinalIgnoreCase)) { $roots += $other }
    }
    return $roots
}

function Assert-LocalReleaseProfile {
    param([Parameter(Mandatory)][string]$ReleaseDirectory, [Parameter(Mandatory)][string]$DataDirectory)
    Assert-LocalProfileData $DataDirectory
    $existing = Get-ApplicationDataDirectory $ReleaseDirectory
    $preference = Join-Path $ReleaseDirectory 'data-location.txt'
    if (((Test-Path -LiteralPath $preference) -or (Test-Path -LiteralPath (Join-Path $existing 'app.db'))) -and
        -not [string]::Equals($existing, [IO.Path]::GetFullPath($DataDirectory), [StringComparison]::OrdinalIgnoreCase)) {
        throw 'This release already has a different data directory. Choose a new -ReleaseDirectory to keep both profiles intact.'
    }
}

function Set-LocalReleaseProfile {
    param([Parameter(Mandatory)][string]$ProjectRoot, [Parameter(Mandatory)][string]$ReleaseDirectory,
          [Parameter(Mandatory)][string]$DataDirectory, [string]$ProfileName)
    Assert-LocalReleaseProfile $ReleaseDirectory $DataDirectory
    New-Item -ItemType Directory -Force -Path $ReleaseDirectory | Out-Null
    [IO.File]::WriteAllText((Join-Path $ReleaseDirectory 'data-location.txt'), [IO.Path]::GetFullPath($DataDirectory), [Text.UTF8Encoding]::new($false))
    # Follow this application on the next build, including subsequent in-app data migrations.
    Save-LocalProfileSource $ProjectRoot $ReleaseDirectory $ProfileName
}
