<#
Desktop QA in one command, safe to run from the main checkout or any worktree:
  1. waits for the machine-wide QA lock (.tools\desktop-qa.lock; only one QA window can run here),
  2. builds frontend\dist,
  3. starts the QA app with isolated data (scripts\desktop-qa.ps1),
  4. runs Playwright on the given spec files (none = the full suite),
  5. stops the QA app and releases the lock, also on failure.

  powershell -ExecutionPolicy Bypass -File scripts\qa.ps1 -Specs tests\canvas.spec.ts,tests\canvas-pace.spec.ts -Owner 't05'
  powershell -ExecutionPolicy Bypass -File scripts\qa.ps1 -Specs tests\canvas.spec.ts -Grep 'wheel glides'
  powershell -ExecutionPolicy Bypass -File scripts\qa.ps1            # full suite (release run)

A subset run puts docs\ui-test-results.json and docs\*.png back as they were (when they had no
changes before the run); a full run, or -KeepResults, leaves the regenerated files for a commit.
The wait can be long when another agent holds the lock: start this in the background.
#>
param(
    [string[]]$Specs = @(),
    [string]$Grep = '',
    [string]$Owner = '',
    [int]$WaitMinutes = 60,
    [switch]$KeepResults,
    [switch]$AllowAnyDesktop,
    [switch]$PreflightOnly
)
$ErrorActionPreference = 'Stop'
# With -File a comma list arrives as one string: take it apart here, so both ways of calling work.
$Specs = @($Specs | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
. (Join-Path $PSScriptRoot 'env.ps1')
Assert-IWCheckout 'qa.ps1'
$projectRoot = $script:IWProjectRoot
$toolRoot = $script:IWToolRoot
Set-Location $projectRoot

if (-not $AllowAnyDesktop) {
    if (-not ('IWDesktopProbe' -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class IWDesktopProbe {
    [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint dwThreadId);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, StringBuilder pvInfo, uint nLength, out uint lpnLengthNeeded);
    static string NameOf(IntPtr h) {
        if (h == IntPtr.Zero) return "";
        uint need = 0;
        var sb = new StringBuilder(256);
        GetUserObjectInformation(h, 2, sb, (uint)sb.Capacity * 2, out need);
        return sb.ToString();
    }
    public static string Current() {
        return NameOf(GetProcessWindowStation()) + "\\" + NameOf(GetThreadDesktop(GetCurrentThreadId()));
    }
}
"@
    }
    $desktopName = [IWDesktopProbe]::Current()
    if ($desktopName -and ($desktopName -ine 'WinSta0\Default')) {
        throw "Desktop QA requires an interactive WinSta0\Default desktop (current desktop: $desktopName; WebView2 fails with 80070578 on sandboxed secondary desktops). Pass -AllowAnyDesktop to override."
    }
    if ($PreflightOnly) {
        Write-Output "Desktop QA preflight OK ($desktopName)."
        exit 0
    }
} elseif ($PreflightOnly) {
    Write-Output 'Desktop QA preflight skipped (-AllowAnyDesktop).'
    exit 0
}

# --- the lock -------------------------------------------------------------------------------
$lockDir = Join-Path $toolRoot '.tools\desktop-qa.lock'
$ownerFile = Join-Path $lockDir 'owner.txt'
if (-not $Owner) { $Owner = Split-Path -Leaf $projectRoot }

# Who holds the lock, as written in it; '' when it cannot be read just now (another run is writing
# it or has just released it: the next round of the wait reads it again).
function Get-LockOwner {
    try { return [string](Get-Content -LiteralPath $ownerFile -Raw -ErrorAction Stop) } catch { return '' }
}

function Get-LockOwnerPid {
    $m = [regex]::Match((Get-LockOwner), 'pid=(\d+)')
    if ($m.Success) { return [int]$m.Groups[1].Value }
    return 0
}

$deadline = (Get-Date).AddMinutes($WaitMinutes)
$lastNote = [datetime]::MinValue
$haveLock = $false
while (-not $haveLock) {
    try {
        New-Item -ItemType Directory -Path $lockDir -ErrorAction Stop | Out-Null
        "owner=$Owner pid=$PID started=$(Get-Date -Format s) root=$projectRoot" | Set-Content -LiteralPath $ownerFile
        $haveLock = $true
        break
    } catch {}
    $holder = Get-LockOwnerPid
    if ($holder -gt 0 -and -not (Get-Process -Id $holder -ErrorAction SilentlyContinue)) {
        Write-Output "QA lock: the holder (pid $holder) is gone; taking the lock over."
        # Only the lock that was read: another waiting run may have taken it over in the meantime.
        if ((Get-LockOwnerPid) -eq $holder) { Remove-Item -LiteralPath $lockDir -Recurse -Force -ErrorAction SilentlyContinue }
        # A folder that could not be removed goes on to the deadline and the pause, not round at once.
        if (-not (Test-Path -LiteralPath $lockDir)) { continue }
    }
    $who = (Get-LockOwner).Trim()
    if (-not $who) { $who = 'unknown (no owner.txt)' }
    if ((Get-Date) -gt $deadline) {
        throw "QA lock still held after $WaitMinutes minutes by: $who"
    }
    if (((Get-Date) - $lastNote).TotalSeconds -ge 60) {
        Write-Output "QA lock busy ($who); waiting..."
        $lastNote = Get-Date
    }
    Start-Sleep -Seconds 15
}

# --- run ------------------------------------------------------------------------------------
$linked = @()
$resultPaths = @('docs/ui-test-results.json', 'docs/*.png')
$resultsWereClean = -not (git status --porcelain -- $resultPaths)
$exitCode = 1
try {
    # A worktree has neither .tools nor frontend\node_modules: link the main checkout's for this run.
    foreach ($rel in @('.tools', 'frontend\node_modules')) {
        $here = Join-Path $projectRoot $rel
        $shared = Join-Path $toolRoot $rel
        if (-not (Test-Path -LiteralPath $here) -and (Test-Path -LiteralPath $shared)) {
            cmd /c mklink /J "$here" "$shared" | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Could not link $rel" }
            $linked += $here
        }
    }

    $env:PATH = (Join-Path $toolRoot '.tools\pwsh-shim') + ';' + $env:PATH
    $env:PSExecutionPolicyPreference = 'Bypass'

    Push-Location (Join-Path $projectRoot 'frontend')
    try {
        Write-Output '=== vite build ==='
        node node_modules\vite\bin\vite.js build | Select-Object -Last 2
        if ($LASTEXITCODE -ne 0) { throw 'vite build failed' }
    } finally { Pop-Location }

    Write-Output '=== start the QA app ==='
    powershell -ExecutionPolicy Bypass -File (Join-Path $projectRoot 'scripts\desktop-qa.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'scripts\desktop-qa.ps1 failed' }

    Remove-Item Env:HTTP_PROXY, Env:HTTPS_PROXY, Env:http_proxy, Env:https_proxy -ErrorAction SilentlyContinue
    $env:NO_PROXY = '127.0.0.1,localhost'
    $env:no_proxy = '127.0.0.1,localhost'

    Write-Output '=== playwright ==='
    Push-Location (Join-Path $projectRoot 'frontend')
    try {
        # Playwright reads file arguments as regular expressions: forward slashes, relative to frontend.
        $specArgs = @($Specs | ForEach-Object { ($_ -replace '\\', '/') -replace '^frontend/', '' })
        # --reporter replaces the config's reporters, so a full run asks for the json one too and
        # points it at docs\ui-test-results.json (a subset run keeps the file as it was).
        $reporter = 'line'
        if (-not (($Specs.Count -gt 0) -or [bool]$Grep)) {
            $reporter = 'line,json'
            $env:PLAYWRIGHT_JSON_OUTPUT_NAME = Join-Path $projectRoot 'docs\ui-test-results.json'
        }
        $pwArgs = @('node_modules\@playwright\test\cli.js', 'test') + $specArgs + @("--reporter=$reporter")
        if ($Grep) { $pwArgs += @('-g', $Grep) }
        $ErrorActionPreference = 'Continue'
        & node @pwArgs 2>&1 | ForEach-Object { "$_" }
        $exitCode = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
    } finally { Pop-Location }
} finally {
    $pidFile = Join-Path $toolRoot '.tools\desktop-qa.pid'
    if (Test-Path -LiteralPath $pidFile) {
        $qaPid = [int](Get-Content -LiteralPath $pidFile)
        Stop-Process -Id $qaPid -Force -ErrorAction SilentlyContinue
    }
    Get-Process -Name ImageWorkbench -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -like '*\.tools\desktop-qa\*' } |
        Stop-Process -Force -ErrorAction SilentlyContinue

    $subset = ($Specs.Count -gt 0) -or [bool]$Grep
    if ($subset -and -not $KeepResults -and $resultsWereClean) {
        git checkout -- $resultPaths 2>$null
    }

    # Junctions only: rmdir removes the link, never the folder it points to.
    foreach ($link in $linked) { cmd /c rmdir "$link" | Out-Null }

    if ($haveLock -and (Get-LockOwnerPid) -eq $PID) {
        Remove-Item -LiteralPath $lockDir -Recurse -Force
    }
}
Write-Output "QA finished with exit code $exitCode"
exit $exitCode
