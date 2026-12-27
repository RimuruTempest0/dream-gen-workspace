$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot
$env:GOPATH = Join-Path $projectRoot '.tools\gopath'
$env:GOCACHE = Join-Path $projectRoot '.tools\gocache'
# The QA copy of the webview module gives the browser two more arguments: the debug port Playwright
# connects to, and a page drawn at 100% whatever the scale of the display is. The specs count device
# pixels (which picture size a card asks for, a hairline, a step of the wheel), so at 125% some of
# them fail; an environment variable cannot do this, the module passes its own arguments. The folder
# has a name of its own: .tools is shared, and a checkout with the older script keeps its module
# (.tools\qa-webview2, which the admin tool's QA also uses).
$qaModule = Join-Path $projectRoot '.tools\qa-webview2-100'
$qaArgs = ' --remote-debugging-port=9223 --force-device-scale-factor=1'
$chromiumPath = Join-Path $qaModule 'pkg\edge\chromium.go'
if (-not (Test-Path $chromiumPath) -or -not (Get-Content -LiteralPath $chromiumPath -Raw).Contains($qaArgs)) {
    if (Test-Path $qaModule) { Remove-Item -LiteralPath $qaModule -Recurse -Force }
    Copy-Item -LiteralPath (Join-Path $env:GOPATH 'pkg\mod\github.com\wailsapp\go-webview2@v1.0.22') -Destination $qaModule -Recurse
    Set-ItemProperty -LiteralPath $chromiumPath -Name IsReadOnly -Value $false
    $text = Get-Content -LiteralPath $chromiumPath -Raw
    $text = $text.Replace('browserArgs := strings.Join(e.AdditionalBrowserArgs, " ")', 'browserArgs := strings.Join(e.AdditionalBrowserArgs, " ") + "' + $qaArgs + '"')
    if (-not $text.Contains($qaArgs)) { throw 'The webview module no longer has the line the QA arguments are added to (pkg\edge\chromium.go)' }
    Set-Content -LiteralPath $chromiumPath -Value $text -Encoding utf8
}
Copy-Item -LiteralPath 'go.mod' -Destination '.tools\desktop-qa.mod' -Force
Copy-Item -LiteralPath 'go.sum' -Destination '.tools\desktop-qa.sum' -Force
$replaceLine = "`nreplace github.com/wailsapp/go-webview2 => `"$($qaModule.Replace('\','/'))`"`n"
Add-Content -LiteralPath '.tools\desktop-qa.mod' -Value $replaceLine
New-Item -ItemType Directory -Force -Path '.tools\desktop-qa' | Out-Null
& '.\.tools\go\bin\go.exe' build -modfile .tools/desktop-qa.mod -tags 'production,desktopqa' -ldflags '-H windowsgui' -o '.tools/desktop-qa/ImageWorkbench.exe' .
if ($LASTEXITCODE -ne 0) { throw 'QA build failed' }
# The helper uses the shipping go.mod: the QA debug port belongs to the app window only.
& '.\.tools\go\bin\go.exe' build -ldflags '-H windowsgui' -o '.tools/desktop-qa/product-browser.exe' ./cmd/product-browser
if ($LASTEXITCODE -ne 0) { throw 'product browser build failed' }
if (-not (Test-Path '.tools\desktop-qa\runtime\msedgewebview2.exe')) {
    # A copied or broken link can leave a plain file here; keep it aside and relink.
    if (Test-Path '.tools\desktop-qa\runtime') { Rename-Item '.tools\desktop-qa\runtime' ('runtime-broken-' + (Get-Date -Format 'yyyyMMddHHmmss')) }
    # Prefer an unpacked release runtime; otherwise use the fixed runtime the build packages.
    $runtimeTarget = Join-Path $projectRoot 'release\ImageWorkbench\runtime'
    if (-not (Test-Path (Join-Path $runtimeTarget 'msedgewebview2.exe'))) {
        $runtimeTarget = Get-ChildItem (Join-Path $projectRoot '.tools\webview-expanded') -Filter 'msedgewebview2.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { $_.Directory.FullName }
    }
    if (-not $runtimeTarget) { throw 'No WebView2 fixed runtime found for desktop QA' }
    New-Item -ItemType Junction -Path '.tools\desktop-qa\runtime' -Target $runtimeTarget | Out-Null }
# In a git worktree .tools is a junction, and Go cannot resolve a path through one (changing the
# save location asks for the real path of the data folder): keep the data in the real folder.
$toolsItem = Get-Item -LiteralPath (Join-Path $projectRoot '.tools')
$toolsReal = if ($toolsItem.LinkType -and $toolsItem.Target) { [string]($toolsItem.Target | Select-Object -First 1) } else { $toolsItem.FullName }
$env:IMAGEWORKBENCH_DATA_DIR = Join-Path $toolsReal ('qa-data-' + [guid]::NewGuid().ToString('N'))
# The QA program folder has no ffmpeg\ (the full package does): the final video of the canvas
# uses the development copy, as the Go tests do (IW_FFMPEG).
if (-not $env:IW_FFMPEG -and (Test-Path '.tools\ffmpeg\bin\ffmpeg.exe')) { $env:IW_FFMPEG = (Resolve-Path '.tools\ffmpeg\bin\ffmpeg.exe').Path }
$agentDir = Join-Path $projectRoot '.tools\desktop-qa\agent\claude-code'
New-Item -ItemType Directory -Force -Path $agentDir | Out-Null
Copy-Item -LiteralPath '.tools\claude-code\claude.exe' -Destination (Join-Path $agentDir 'claude.exe') -Force
# IMAGEWORKBENCH_QA_NO_START=1: build and prepare only; the caller starts the program.
if ($env:IMAGEWORKBENCH_QA_NO_START -eq '1') { Write-Output 'Desktop QA prepared, not started'; return }
# Prevent host HTTP(S)_PROXY from intercepting Playwright's connectOverCDP to 127.0.0.1:9223.
Remove-Item Env:HTTP_PROXY,Env:HTTPS_PROXY,Env:http_proxy,Env:https_proxy -ErrorAction SilentlyContinue
$env:NO_PROXY = '127.0.0.1,localhost'
$env:no_proxy = '127.0.0.1,localhost'
$qaProcess = Start-Process -FilePath (Join-Path $projectRoot '.tools\desktop-qa\ImageWorkbench.exe') -WindowStyle Hidden -PassThru
$qaProcess.Id | Set-Content '.tools\desktop-qa.pid'
$wc = New-Object System.Net.WebClient
$wc.Proxy = $null
$cdpReady = $false
for ($i = 0; $i -lt 30; $i++) {
    if ($qaProcess.HasExited) {
        throw "Desktop QA process ($($qaProcess.Id)) exited early with code $($qaProcess.ExitCode). WebView2 requires an interactive WinSta0\Default desktop (sandboxed secondary desktops fail with 80070578). If the bundled fixed runtime fails on this host, try IMAGEWORKBENCH_ALLOW_SYSTEM_RUNTIME=1."
    }
    try {
        $json = $wc.DownloadString('http://127.0.0.1:9223/json/version')
        if ($json -match 'webSocketDebuggerUrl') {
            $cdpReady = $true
            break
        }
    } catch {}
    Start-Sleep -Milliseconds 500
}
if (-not $cdpReady) {
    Stop-Process -Id $qaProcess.Id -Force -ErrorAction SilentlyContinue
    throw "Desktop QA process ($($qaProcess.Id)) did not open CDP port 9223 within 15s."
}
Write-Output "Desktop QA process: $($qaProcess.Id) (CDP ready)"
