$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')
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

Invoke-Checked 'Go build' { go build ./... }
Invoke-Checked 'Go vet (default)' { go vet ./... }
Invoke-Checked 'Go vet (desktopqa)' { go vet -tags desktopqa ./... }
Invoke-Checked 'Go vet (clipprobe)' { go vet -tags clipprobe ./... }
Invoke-Checked 'Go vet (filmprobe)' { go vet -tags filmprobe ./... }
Invoke-Checked 'Go test (admin desktopqa)' { go test -tags desktopqa ./cmd/admin }
Invoke-Checked 'Go test' { go test ./... }
