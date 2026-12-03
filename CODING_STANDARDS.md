# Coding Standards

Judgement-call invariants enforced during `/code-review`. Mechanical checks live in `scripts/check.ps1`, `.github/workflows/ci.yml`, and Go tests.

## Data Directory, Concurrency & Cleanup

- **Strict lock order**: acquire `Service.mu` before `media.fs` (`Lock()` / `RLock()`). Never acquire `Service.mu` while holding `media.fs.RLock()`.
- **Lock-free writers under the data directory**: when probing or copying large files outside `Service.mu` (e.g. `ImportMusic`), hold `media.fs.RLock()` during file writes, then re-acquire `Service.mu` and verify `s.store`, `s.store.Root`, and `s.media.epoch` are unchanged before renaming or writing to the store.
- **Data-directory temp prefixes**: any new staging or partial file prefix (such as `.partial-` or `.tmp-`) must be skipped in `internal/core/location.go` (`WalkDir`) and cleaned in startup `recover*`.
- **Orphan media pruning**: iterate only DB records (`film`, `music`, etc.) rather than walking media directories blindly, protect both list fields (`Films`) and singular pointer fields (`ChosenFilm`, `MusicID`) as well as active tasks, and enforce a grace window (`filmPruneGrace`) before deleting files.

## FFmpeg & Media Processing

- **`h264_mf` High profile**: pass `-profile:v 100` (not `high`), and retry once without `-profile:v` when the encoder rejects it (only when `ctx.Err() == nil`).
- **Pipe cleanup order**: wait for `<-done` (stdout/progress scanner goroutine) before calling `cmd.Wait()` on `StdoutPipe` commands.
- **ASS injection safety**: escape user text with `assText` before prepending ASS override tags (`{\fad(...)}`) or inserting `\N` line breaks.
- **Audio loudness**: run `loudnorm` on the narration stream before splitting for `sidechaincompress` and mixing background music (`amix`), followed by `alimiter` with `level=disabled`.

## Frontend Queries

- **Network-bound queries stay out of action refreshes**: a query whose Go handler does network I/O (e.g. `ListConnectionModels` → GET /models, up to 30 s) is never awaited by an action's refresh. Actions call `markModelListsStale(qc)` and refresh with `notImages` (both in `frontend/src/ui.tsx`); the list loads the next time a picker opens. Give any new network-bound query key the same exclusion in `notImages`.
- **Modal visibility checks**: an Ant Design `<Modal>` without `destroyOnHidden` leaves a hidden `.ant-modal-wrap` in the DOM after closing; check modal state through a visibility-aware helper (such as `isCanvasModalOpen`), never bare `document.querySelector(".ant-modal-wrap")`.

## Packaging, Privacy & Localization

- **Sample URLs**: use `https://example.com/v1` in user-facing strings, guides, and code comments that enter shipping artifacts; never embed real relay hosts or keys (`packcheck` rejects them).
- **Five-language parity**: keep `zh-CN`, `en`, `vi`, `ja`, and `ko` keys aligned with `internal/i18n/glossary.json` across UI messages, backend messages, and the five user manuals in `docs/`.
- **Bundled file sync**: whenever bundled files change, update `scripts/build.ps1`, `internal/packcheck/packcheck.go`, `internal/admin/package.go` (`programEntries`), `cmd/admin/builder_qa.go`, and `docs/adr/0007-bundle-lgpl-ffmpeg.md` together.
- **UI & QA call-site checks**: when changing controlled props on shared UI components (such as `tooltip` or `disabled`) or adding desktop QA tests, verify real caller prop passing (e.g. `App.tsx`) and exported Go bindings (`app*.go`, `cmd/admin/main.go`).
