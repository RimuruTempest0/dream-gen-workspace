param(
    [switch]$FrontendOnly
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')
Assert-IWCheckout 'check.ps1'
$projectRoot = $script:IWProjectRoot
Set-Location $projectRoot

function Invoke-Checked([string]$Label, [scriptblock]$Action) {
    Write-Output "=== $Label ==="
    & $Action
    if ($LASTEXITCODE -ne 0) {
        throw "$Label failed with exit code $LASTEXITCODE"
    }
}

$frontendModules = Join-Path $projectRoot 'frontend\node_modules'
$sharedModules = Join-Path $script:IWToolRoot 'frontend\node_modules'
$linkedModules = $false
if (-not (Test-Path -LiteralPath $frontendModules) -and (Test-Path -LiteralPath $sharedModules)) {
    cmd /c mklink /J "$frontendModules" "$sharedModules" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Failed to create temporary frontend\node_modules junction' }
    $linkedModules = $true
}

$pkg = Get-Content -LiteralPath (Join-Path $projectRoot 'frontend\package.json') -Raw | ConvertFrom-Json
$unitCmd = [string]$pkg.scripts.'test:unit'
if (-not $unitCmd.StartsWith('playwright test ')) {
    throw "Unexpected frontend/package.json test:unit script: $unitCmd"
}
$unitArgs = @($unitCmd.Substring('playwright test '.Length) -split '\s+' | Where-Object { $_ })

Push-Location (Join-Path $projectRoot 'frontend')
try {
    Invoke-Checked 'Prettier check (src tests tests-admin)' { node node_modules\prettier\bin\prettier.cjs --check src tests tests-admin }
    Invoke-Checked 'TypeScript typecheck' {
        node node_modules\typescript\bin\tsc -b
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        node node_modules\typescript\bin\tsc -p tsconfig.unit.json
    }
    Invoke-Checked 'Frontend pure unit tests' {
        node node_modules\@playwright\test\cli.js test @unitArgs
    }
    Invoke-Checked 'Vite build (main)' { node node_modules\vite\bin\vite.js build }
    Invoke-Checked 'Vite build (admin)' { node node_modules\vite\bin\vite.js build --config vite.admin.config.ts }
} finally {
    Pop-Location
    if ($linkedModules -and (Test-Path -LiteralPath $frontendModules)) {
        cmd /c rmdir "$frontendModules" | Out-Null
    }
}

function Get-FileHashes([string]$Dir) {
    $root = (Resolve-Path -LiteralPath $Dir).Path
    $hashes = @{}
    Get-ChildItem -LiteralPath $root -Recurse -File | ForEach-Object {
        $hashes[$_.FullName.Substring($root.Length)] = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
    }
    return $hashes
}

# The committed frontend\wailsjs must equal what Wails generates from the Go bindings (~2 s).
$wailsExe = Join-Path $script:IWToolRoot '.tools\bin\wails.exe'
if (Test-Path -LiteralPath $wailsExe) {
    Invoke-Checked 'Wails bindings are current' {
        $bindingsDir = Join-Path $projectRoot 'frontend\wailsjs'
        $before = Get-FileHashes $bindingsDir
        & $wailsExe generate module | Out-Null
        if ($LASTEXITCODE -ne 0) { return }
        $after = Get-FileHashes $bindingsDir
        $changed = @(@($before.Keys) + @($after.Keys) | Sort-Object -Unique | Where-Object { $before[$_] -ne $after[$_] })
        if ($changed.Count -gt 0) {
            Write-Output ('Regenerated and updated: ' + ($changed -join ', ') + '. Commit the regenerated frontend/wailsjs.')
            $global:LASTEXITCODE = 1
        }
    }
} else {
    Write-Warning "Wails bindings check skipped: $wailsExe not found"
}

if ($FrontendOnly) {
    Invoke-Checked 'Go test (i18n and root guards)' { go test ./internal/i18n/... . }
    Write-Output 'FrontendOnly check passed (skipped internal/core slow tests).'
    exit 0
}

Invoke-Checked 'Go build' { go build ./... }
Invoke-Checked 'Go vet (default)' { go vet ./... }
Invoke-Checked 'Go vet (desktopqa)' { go vet -tags desktopqa ./... }
Invoke-Checked 'Go vet (clipprobe)' { go vet -tags clipprobe ./... }
Invoke-Checked 'Go vet (filmprobe)' { go vet -tags filmprobe ./... }
# (The program's own: what a hosted page is served needs the QA build's licence hooks.)
Invoke-Checked 'Go test (desktopqa: program and admin)' { go test -tags desktopqa . ./cmd/admin }
Invoke-Checked 'Go test' { go test ./... }
