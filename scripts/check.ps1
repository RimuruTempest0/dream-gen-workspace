$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

$env:CGO_ENABLED = '1'
if (Test-Path '.tools\gopath') { $env:GOPATH = Join-Path $projectRoot '.tools\gopath' }
if (Test-Path '.tools\gocache') { $env:GOCACHE = Join-Path $projectRoot '.tools\gocache' }
if (-not $env:IW_FFMPEG -and (Test-Path '.tools\ffmpeg\bin\ffmpeg.exe')) {
    $env:IW_FFMPEG = (Resolve-Path '.tools\ffmpeg\bin\ffmpeg.exe').Path
}
if (Test-Path '.tools\go\bin\go.exe') {
    $env:PATH = (Join-Path $projectRoot '.tools\go\bin') + ';' + $env:PATH
}
$nodeFallback = 'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin'
if (-not (Get-Command node -ErrorAction SilentlyContinue) -and (Test-Path (Join-Path $nodeFallback 'node.exe'))) {
    $env:PATH = $nodeFallback + ';' + $env:PATH
}

function Invoke-Checked([string]$Label, [scriptblock]$Action) {
    Write-Output "=== $Label ==="
    & $Action
    if ($LASTEXITCODE -ne 0) {
        throw "$Label failed with exit code $LASTEXITCODE"
    }
}

Push-Location (Join-Path $projectRoot 'frontend')
try {
    Invoke-Checked 'Prettier check (src tests)' { node node_modules\prettier\bin\prettier.cjs --check src tests }
    Invoke-Checked 'TypeScript typecheck' { node node_modules\typescript\bin\tsc -b }
    Invoke-Checked 'Frontend pure unit tests' {
        node node_modules\@playwright\test\cli.js test `
            tests/canvas-clips-pure.spec.ts `
            tests/canvas-film-pure.spec.ts `
            tests/canvas-geometry.spec.ts `
            tests/canvas-saver.spec.ts `
            tests/canvas-script.spec.ts `
            tests/license-video-trial-pure.spec.ts `
            --reporter=list
    }
    Invoke-Checked 'Vite build (main)' { node node_modules\vite\bin\vite.js build }
    Invoke-Checked 'Vite build (admin)' { node node_modules\vite\bin\vite.js build --config vite.admin.config.ts }
} finally {
    Pop-Location
}

Invoke-Checked 'Go build' { go build ./... }
Invoke-Checked 'Go vet (default)' { go vet ./... }
Invoke-Checked 'Go vet (desktopqa)' { go vet -tags desktopqa ./... }
Invoke-Checked 'Go vet (clipprobe)' { go vet -tags clipprobe ./... }
Invoke-Checked 'Go vet (filmprobe)' { go vet -tags filmprobe ./... }
Invoke-Checked 'Go test' { go test ./... }
