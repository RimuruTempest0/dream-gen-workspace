# Dev Environment & Commands

Run the unified verification script after edits (loads `scripts/env.ps1` for `.tools` Go, Node, and `IW_FFMPEG`, and automatically handles git worktrees by temporarily linking `frontend/node_modules`):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\check.ps1
```

## Iteration Speed & Wails Bindings

- **Fast targeted Go tests**: `go test ./internal/core/...` takes ~79s (dominated by FFmpeg film integration tests). During active edits, run `go test ./internal/core -run '<Pattern>'` or `powershell -ExecutionPolicy Bypass -File scripts\check.ps1 -FrontendOnly` (for frontend-only tickets: runs frontend checks plus `go test ./internal/i18n/... .`, skipping `go build`, `go vet`, and all other Go packages). Reserve full `scripts\check.ps1` for wave merges, Go changes, and final verification.
- **Wails TypeScript models**: after adding or renaming fields on exported Go structs (such as `LicenseStatus`), run `.tools\bin\wails.exe generate module` (~2 s) and commit the regenerated `frontend/wailsjs`; `scripts\check.ps1` fails when the committed bindings differ from the generated ones.

## Local Toolchains

- Shared setup lives in `scripts/env.ps1` (loaded by `check.ps1`, `build.ps1`, `build-admin.ps1`, and `admin-qa.ps1`).
- **Go**: `.tools\go\bin\go.exe` (`CGO_ENABLED=1`, `GOPATH=.tools\gopath`, `GOCACHE=.tools\gocache`)
- **Node**: `C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin`
- **FFmpeg / ffprobe**: `.tools\ffmpeg\bin` (set `IW_FFMPEG=.tools\ffmpeg\bin\ffmpeg.exe` for Go tests and QA)
- **pwsh shim**: `.tools\pwsh-shim` (required on `PATH` for desktop QA)

## Shell, Formatting & Python

- **PowerShell 5.1**: chain commands with `;` (not `&&`).
- **Code search**: use `git grep` (`rg` is not installed on `PATH`).
- **Worktrees**: create and remove them with `scripts\new-worktree.ps1` (branches from the integration branch and links `.tools` and `frontend\node_modules`); see `docs/agents/subagents.md`. `scripts\check.ps1` and `scripts\qa.ps1` run inside worktrees: start each from its own checkout's directory (they stop and name the right path when the current directory belongs to another checkout).
- **Line endings**: `.gitattributes` checks text out as LF (`.ps1`/`.bat`/`.cmd` as CRLF). The pre-commit hook (`scripts/hooks/pre-commit`, installed as `.git/hooks/pre-commit`) checks gofmt and prettier on the staged files.
- **Verification discipline**: never dismiss a failing `scripts\check.ps1` test as "pre-existing" without reproducing it on the base branch or inspecting the failing assertion. When renaming `agent.stage.*` or error strings, check legacy matchers in `internal/core/llm_monitor.go` (`legacyWaitingStages`) and `frontend/src/ui.tsx`.
- **Go formatting**: run `gofmt -w <changed-files>` only; avoid `go fmt ./...`, which rewrites line endings on unrelated files.
- **Python**: run script files only (`python -I script.py`); passing code via stdin (`python -`) hangs in interactive mode.

## Logs & Tasks of a Data Folder

`powershell -ExecutionPolicy Bypass -File scripts\logs.ps1 -Since 14:30 [-DataDir <folder>]` prints `app_logs` rows since that time plus the latest tasks and video tasks from a temp copy of `app.db` (default folder: the `canvas` local profile's data). Use it instead of opening a live database.

## Frontend Unit Tests vs. Desktop QA

- **Pure unit tests** (no WebView2 needed, does not touch `docs/ui-test-results.json`):
  `pnpm --dir frontend run test:unit` (or run via `scripts\check.ps1`).
- **Desktop QA** (WebView2 CDP on port 9223, one window per machine):
  `powershell -ExecutionPolicy Bypass -File scripts\qa.ps1 [-Specs tests\a.spec.ts,...] [-Grep text] [-Owner name]`.
  It waits for the shared lock `.tools\desktop-qa.lock`, builds `frontend\dist`, starts the QA app with isolated data (`scripts\desktop-qa.ps1`), runs Playwright, and stops the app and releases the lock on success or failure. No `-Specs` runs the full suite.
  - It needs an interactive `WinSta0\Default` desktop (WebView2 fails with `80070578` on sandboxed secondary desktops).
  - A subset run restores `docs/ui-test-results.json` and `docs/*.png`. After a full run, commit the regenerated files as their own commit.
  - The QA window is the same on every display. Its page is drawn at 100% whatever the scale of the display is (`scripts\desktop-qa.ps1` builds the QA program with `--force-device-scale-factor=1`; its copy of the webview module is `.tools\qa-webview2-100`), and before the first spec `frontend\tests\desktop-screen.ts` makes the inside of the window 1424 x 881 real pixels (`QAPinWindow`, QA builds only). Never change the display's scale for a run. A window that is not at 100% stops the run with a message that says so; a spec that needs another scale or size sets it with `Emulation.setDeviceMetricsOverride` and clears it afterwards.
  - `-Specs` takes a comma list with `-File` and with `-Command` alike.

## Branches & Local Profile Builds

- The canvas line is merged into `main`, which is what customers get from 0.9.20 on (ADR 0012). The admin tool builds the **local** `main` branch of the source folder. The old `canvas` branch stopped at 0.9.19; the pre-push hook still blocks pushing it.
- Local builds of the canvas test data use `-ProfileName canvas`: `powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -Version '0.9.x' -ProfileName canvas` (see `docs/local-development-profile.md`).
- Keep `scripts/build.ps1` UTF-8 with BOM (`EF BB BF`) so PowerShell 5.1 parses Chinese filenames correctly (enforced by `TestBuildPinsTheHashOfTheBundledFFmpeg`).
- `scripts\build-admin.ps1` writes the admin tool the owner uses to `release\admin\`; agents do not build or run it there. Every test run of the admin tool sets `IMAGEWORKBENCH_ADMIN_DATA` to a temporary folder (`scripts\admin-qa.ps1` does). `admin-qa.ps1` does not take `.tools\desktop-qa.lock`, so do not run it beside desktop QA.
- After changing build or local-profile scripts, run `scripts\test-local-profile.ps1`.

## The Film Component (成片组件)

- `go test ./internal/ffmpegpack/...` runs `scripts\make-ffmpeg-component.ps1` on the real `ffmpeg.exe` (about 5 s; skipped with `-short` or without `.tools\ffmpeg`).
- Desktop QA never downloads the real component: `StartTestComponent(<local server>)` makes the QA instance a program without ffmpeg whose component is a 3 MB stand-in; `StopTestComponent` undoes it.
