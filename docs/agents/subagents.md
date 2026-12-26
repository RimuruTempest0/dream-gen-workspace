# Subagents in worktrees

For the orchestrator that spawns implementer / merger subagents, and for a subagent working in a worktree.

## Orchestrator

- Create each ticket's worktree yourself and hand the subagent its path:
  `powershell -ExecutionPolicy Bypass -File scripts\new-worktree.ps1 -Branch <ticket-branch> -Base <integration-branch>`.
  The Agent tool's own `isolation: "worktree"` branches from `main` (38fa0a4, release 0.8.3), not from the integration branch.
- Remove it after the merge with `scripts\new-worktree.ps1 -Branch <ticket-branch> -Remove`; it unlinks the junctions with `rmdir` first.
- Untracked material is not in a worktree: `.scratch/` tickets, `.local/`, session scratchpad notes. Pass absolute paths to it.
- Give each subagent a QA owner name (its ticket number) for `scripts\qa.ps1 -Owner`.
- Probe `scripts\qa.ps1 -PreflightOnly` once before dispatching a wave (it checks `WinSta0\Default` without building or taking the lock); if the session runs in a non-interactive desktop (`80070578`), instruct implementer subagents to skip `qa.ps1` and note the pending interactive-desktop run in the final handoff.

## Subagent in a worktree

- **One plain command per Bash call.** The worktree guard refuses compound commands: heredocs, `cd <dir> && git ...`, `git -C <dir>`, `export PATH=...`, chained `sed -i`. Make file changes with Read + Edit / Write. Put longer scripts in a file and run that file.
- **Long commands run in the background** (`run_in_background: true`): `scripts\check.ps1`, `scripts\qa.ps1`, `go test ./...`. The completion notice re-invokes you, so one start and one wait is the whole loop (`sleep`, `Start-Sleep` and `Monitor` polling are not needed).
- **Desktop QA only through `scripts\qa.ps1`.** It waits for the machine-wide QA lock, builds `frontend\dist`, starts and stops the QA app, and restores `docs/ui-test-results.json` and `docs/*.png` after a subset run.
- **Go** comes from `scripts\env.ps1` (`. .\scripts\env.ps1` first in each PowerShell call).
- **Before reporting done:**
  1. List your background tasks and stop every one still running.
  2. The integration branch tip is merged into your branch.
  3. `scripts\check.ps1` is green.
  4. Your work is committed with explicit paths (`git add -- <paths>`).
