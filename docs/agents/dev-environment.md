# Dev Environment & Commands

Run the unified verification script after edits (loads `scripts/env.ps1` for `.tools` Go, Node, and `IW_FFMPEG`, and automatically handles git worktrees by temporarily linking `frontend/node_modules`):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\check.ps1
```

## Iteration Speed & Wails Bindings

- **Fast targeted Go tests**: `go test ./internal/core/...` takes ~79s (dominated by FFmpeg film integration tests). During active edits, run `go test ./internal/core -run '<Pattern>'` and reserve full `scripts\check.ps1` for wave merges and final verification.
- **Wails TypeScript models**: after adding or renaming fields on exported Go structs (such as `LicenseStatus`), run a Wails build/bind check and commit the regenerated `frontend/wailsjs/go/models.ts`.

## Local Toolchains

- Shared setup lives in `scripts/env.ps1` (loaded by `check.ps1`, `build.ps1`, `build-admin.ps1`, and `admin-qa.ps1`).
- **Go**: `.tools\go\bin\go.exe` (`CGO_ENABLED=1`, `GOPATH=.tools\gopath`, `GOCACHE=.tools\gocache`)
- **Node**: `C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin`
- **FFmpeg / ffprobe**: `.tools\ffmpeg\bin` (set `IW_FFMPEG=.tools\ffmpeg\bin\ffmpeg.exe` for Go tests and QA)
- **pwsh shim**: `.tools\pwsh-shim` (required on `PATH` for desktop QA)

## Shell, Formatting & Python

- **PowerShell 5.1**: chain commands with `;` (not `&&`).
- **Code search**: use `git grep` (`rg` is not installed on `PATH`).
- **Worktrees**: create and remove them with `scripts\new-worktree.ps1` (branches from the integration branch and links `.tools` and `frontend\node_modules`); see `docs/agents/subagents.md`. `scripts\check.ps1` and `scripts\qa.ps1` run inside worktrees.
- **Line endings**: `.gitattributes` checks text out as LF (`.ps1`/`.bat`/`.cmd` as CRLF). The pre-commit hook (`scripts/hooks/pre-commit`, installed as `.git/hooks/pre-commit`) checks gofmt and prettier on the staged files.
- **Verification discipline**: never dismiss a failing `scripts\check.ps1` test as "pre-existing" without reproducing it on the base branch or inspecting the failing assertion. When renaming `agent.stage.*` or error strings, check legacy matchers in `internal/core/llm_monitor.go` (`legacyWaitingStages`) and `frontend/src/ui.tsx`.
- **Go formatting**: run `gofmt -w <changed-files>` only; avoid `go fmt ./...`, which rewrites line endings on unrelated files.
- **Python**: run script files only (`python -I script.py`); passing code via stdin (`python -`) hangs in interactive mode.

## Frontend Unit Tests vs. Desktop QA

- **Pure unit tests** (no WebView2 needed, does not touch `docs/ui-test-results.json`):
  `pnpm --dir frontend run test:unit` (or run via `scripts\check.ps1`).
- **Desktop QA** (WebView2 CDP on port 9223, one window per machine):
  `powershell -ExecutionPolicy Bypass -File scripts\qa.ps1 [-Specs tests\a.spec.ts,...] [-Grep text] [-Owner name]`.
  It waits for the shared lock `.tools\desktop-qa.lock`, builds `frontend\dist`, starts the QA app with isolated data (`scripts\desktop-qa.ps1`), runs Playwright, and stops the app and releases the lock on success or failure. No `-Specs` runs the full suite.
  - It needs an interactive `WinSta0\Default` desktop (WebView2 fails with `80070578` on sandboxed secondary desktops).
  - A subset run restores `docs/ui-test-results.json` and `docs/*.png`. After a full run, commit the regenerated files as their own commit.

## `canvas` Branch & Local Profile Builds

- Commit locally on `canvas` only; the pre-push hook blocks pushing `canvas`.
- Build with `-ProfileName canvas`: `powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -Version '0.9.x' -ProfileName canvas`.
- Keep `scripts/build.ps1` UTF-8 with BOM (`EF BB BF`) so PowerShell 5.1 parses Chinese filenames correctly (enforced by `TestBuildPinsTheHashOfTheBundledFFmpeg`).
- **Keep `release\admin\` untouched on `canvas`**: `release\admin\ImageWorkbenchAdmin.exe` is the `main` (0.8.x) admin tool. Build `canvas`-line admin test binaries to `release\admin-canvas\ImageWorkbenchAdmin.exe` (`go build -tags production -trimpath -ldflags '-H windowsgui -s -w' -o release\admin-canvas\ImageWorkbenchAdmin.exe ./cmd/admin`).
- After changing build or local-profile scripts, run `scripts\test-local-profile.ps1`.
