# Shared local toolchain and git-worktree resolution for ImageWorkbench scripts.
$script:IWProjectRoot = Split-Path -Parent $PSScriptRoot
$script:IWToolRoot = $script:IWProjectRoot

$gitMarker = Join-Path $script:IWProjectRoot '.git'
if (Test-Path -LiteralPath $gitMarker -PathType Leaf) {
    $commonDir = (& git -C $script:IWProjectRoot rev-parse --path-format=absolute --git-common-dir 2>$null | Select-Object -First 1)
    if ($LASTEXITCODE -eq 0 -and $commonDir) {
        $candidate = Split-Path -Parent $commonDir.Trim()
        if (Test-Path -LiteralPath (Join-Path $candidate '.tools')) {
            $script:IWToolRoot = $candidate
        }
    }
}

$env:CGO_ENABLED = '1'
if (Test-Path -LiteralPath (Join-Path $script:IWToolRoot '.tools\gopath')) {
    $env:GOPATH = Join-Path $script:IWToolRoot '.tools\gopath'
}
if (Test-Path -LiteralPath (Join-Path $script:IWToolRoot '.tools\gocache')) {
    $env:GOCACHE = Join-Path $script:IWToolRoot '.tools\gocache'
}
if (-not $env:IW_FFMPEG) {
    $ffmpegExe = Join-Path $script:IWToolRoot '.tools\ffmpeg\bin\ffmpeg.exe'
    if (Test-Path -LiteralPath $ffmpegExe) {
        $env:IW_FFMPEG = (Resolve-Path -LiteralPath $ffmpegExe).Path
    }
}

$goBin = Join-Path $script:IWToolRoot '.tools\go\bin'
if ((Test-Path -LiteralPath (Join-Path $goBin 'go.exe')) -and ($env:PATH -notlike "*$goBin*")) {
    $env:PATH = $goBin + ';' + $env:PATH
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    $nodeFallback = 'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin'
    $nodeScript = Join-Path $script:IWToolRoot '.tools\node.ps1'
    if (Test-Path -LiteralPath $nodeScript) {
        $m = [regex]::Match((Get-Content -LiteralPath $nodeScript -Raw), "'([^']+node\.exe)'")
        if ($m.Success) { $nodeFallback = Split-Path -Parent $m.Groups[1].Value }
    }
    if (Test-Path -LiteralPath (Join-Path $nodeFallback 'node.exe')) {
        $env:PATH = $nodeFallback + ';' + $env:PATH
    }
}
