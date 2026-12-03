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

# Scripts that act on the checkout they live in (check.ps1, qa.ps1) call this first: a worktree's
# script run from another checkout's directory would test that checkout's files with this one's tools.
function Assert-IWCheckout([string]$ScriptName) {
    $top = $null
    try { $top = @(& git rev-parse --show-toplevel 2>$null)[0] } catch {}
    if ($LASTEXITCODE -ne 0 -or -not $top) { return }
    $top = [IO.Path]::GetFullPath(([string]$top).Trim()).TrimEnd('\')
    $own = [IO.Path]::GetFullPath($script:IWProjectRoot).TrimEnd('\')
    if ($top -ne $own) {
        throw "$ScriptName at $own\scripts would run against the checkout at $top (current directory). Run $top\scripts\$ScriptName instead."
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
