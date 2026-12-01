<#
A worktree for one ticket, branched from the integration branch (not from main), with the main
checkout's .tools and frontend\node_modules linked in, so check.ps1, qa.ps1 and go work at once.

  powershell -ExecutionPolicy Bypass -File scripts\new-worktree.ps1 -Branch t05-shot-count -Base feat/canvas-099
  powershell -ExecutionPolicy Bypass -File scripts\new-worktree.ps1 -Branch t05-shot-count -Remove

Worktrees live in <main checkout>\.claude\worktrees\<branch>. -Remove unlinks the junctions with
rmdir (never a recursive delete through a junction: that empties the real folder), removes the
worktree, and leaves the branch for the merge.
#>
param(
    [Parameter(Mandatory = $true)][string]$Branch,
    [string]$Base = '',
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'env.ps1')
$toolRoot = $script:IWToolRoot
$path = Join-Path $toolRoot ('.claude\worktrees\' + ($Branch -replace '[\\/:*?"<>|]', '-'))
$links = @('.tools', 'frontend\node_modules')

if ($Remove) {
    if (-not (Test-Path -LiteralPath $path)) { throw "No worktree at $path" }
    foreach ($rel in $links) {
        $item = Get-Item -LiteralPath (Join-Path $path $rel) -Force -ErrorAction SilentlyContinue
        if ($item -and $item.LinkType) { cmd /c rmdir "$($item.FullName)" | Out-Null }
    }
    git -C $toolRoot worktree remove $path
    if ($LASTEXITCODE -ne 0) {
        if (-not (git -C $toolRoot worktree list --porcelain | Select-String -SimpleMatch ($path -replace '\\', '/'))) {
            # Git let go of the worktree but a shell or editor still has the (now empty) folder open.
            throw "Worktree removed from git; the empty folder $path is still open somewhere. Leave it (cd elsewhere) and delete the empty folder."
        }
        throw "git worktree remove failed: uncommitted changes in $path? Commit or discard them first."
    }
    Write-Output "Removed $path (branch $Branch kept)"
    return
}

if (-not $Base) { throw '-Base is required: the integration branch the ticket builds on' }
git -C $toolRoot rev-parse --verify --quiet "refs/heads/$Base" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "No local branch $Base" }
if (Test-Path -LiteralPath $path) { throw "$path already exists" }

git -C $toolRoot worktree add -b $Branch $path $Base
if ($LASTEXITCODE -ne 0) { throw 'git worktree add failed' }
foreach ($rel in $links) {
    $here = Join-Path $path $rel
    $shared = Join-Path $toolRoot $rel
    if (-not (Test-Path -LiteralPath $here) -and (Test-Path -LiteralPath $shared)) {
        cmd /c mklink /J "$here" "$shared" | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Could not link $rel" }
    }
}
Write-Output "Worktree: $path"
Write-Output "Branch:   $Branch (from $Base at $(git -C $path rev-parse --short HEAD))"
