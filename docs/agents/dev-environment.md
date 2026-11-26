# Dev Environment & Commands

Run the unified verification script after edits (configures `.tools` Go, Node, and `IW_FFMPEG` automatically):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\check.ps1
```

## Local Toolchains

- **Go**: `.tools\go\bin\go.exe` (`CGO_ENABLED=1`, `GOPATH=.tools\gopath`, `GOCACHE=.tools\gocache`)
- **Node**: `C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin`
- **FFmpeg / ffprobe**: `.tools\ffmpeg\bin` (set `IW_FFMPEG=.tools\ffmpeg\bin\ffmpeg.exe` for Go tests and QA)
- **pwsh shim**: `.tools\pwsh-shim` (required on `PATH` for desktop QA)

## Shell, Formatting & Python

- **PowerShell 5.1**: chain commands with `;` (not `&&`).
- **Go formatting**: run `gofmt -w <changed-files>` only; avoid `go fmt ./...`, which rewrites line endings on unrelated files.
- **Python**: run script files only (`python -I script.py`); passing code via stdin (`python -`) hangs in interactive mode.

## Frontend Unit Tests vs. Desktop QA

- **Pure unit tests** (no WebView2 needed, does not touch `docs/ui-test-results.json`):
  `pnpm --dir frontend run test:unit` (or run via `scripts\check.ps1`).
- **Full Desktop QA** (WebView2 CDP on port 9223):
  1. Build `frontend/dist` first (`vite build`).
  2. Put `.tools\pwsh-shim`, Node, and Go on `PATH` and set `PSExecutionPolicyPreference=Bypass`.
  3. Run `powershell -ExecutionPolicy Bypass -File scripts\desktop-qa.ps1` (clears proxy vars and waits for CDP readiness), then `node node_modules\@playwright\test\cli.js test` inside `frontend/`.
  4. Must run on an interactive `WinSta0\Default` desktop (fails with WebView2 `80070578` inside sandboxed secondary desktops).
  5. Stop the process recorded in `.tools\desktop-qa.pid` afterwards; commit regenerated `docs/ui-test-results.json` and `docs/*.png` separately.

## `canvas` Branch & Local Profile Builds

- Commit locally on `canvas` only; the pre-push hook blocks pushing `canvas`.
- Build with `-ProfileName canvas`: `powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -Version '0.9.x' -ProfileName canvas`.
- Keep `scripts/build.ps1` UTF-8 with BOM (`EF BB BF`) so PowerShell 5.1 parses Chinese filenames correctly (enforced by `TestBuildPinsTheHashOfTheBundledFFmpeg`).
- After changing build or local-profile scripts, run `scripts\test-local-profile.ps1`.
