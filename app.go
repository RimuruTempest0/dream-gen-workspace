package main

import (
	"context"
	"encoding/base64"
	"errors"
	"github.com/wailsapp/wails/v2/pkg/runtime"
	"imageworkbench/internal/core"
	"imageworkbench/internal/i18n"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
)

type App struct {
	ctx        context.Context
	service    *core.Service
	force      atomic.Bool
	configRoot string
	// canvas is the closing handshake with the canvas page (see canvas_close.go).
	canvas canvasGate
	// quitHook replaces runtime.Quit in desktop QA, which must not end the program.
	quitHook func()
	// mcp is the 外部工具连接 (app_mcp.go).
	mcp *core.MCPServer
}

// msg is a backend message in the current interface language.
func (a *App) msg(key string, args ...any) string {
	return i18n.T(a.service.Language(), key, args...)
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	a.service.SetAssistSink(func(d core.AssistDelta) { runtime.EventsEmit(ctx, "assist:delta", d) })
	a.service.Start(func() { runtime.EventsEmit(ctx, "tasks:changed"); runtime.EventsEmit(ctx, "agent:changed") })
	a.mcp.Sync()
}
func (a *App) shutdown(ctx context.Context) {
	a.mcp.Stop()
	a.service.Close()
}
func (a *App) beforeClose(ctx context.Context) bool {
	if a.force.Load() {
		return false
	}
	// Unsaved canvas changes (and a conversation not written yet) first: ask the
	// page to save and keep the window open for a moment. Nothing here waits
	// (this runs on the window's own thread, which the page needs in order to
	// answer); the answer or the timeout quits again, and that quit comes back
	// through here for the running-tasks question below.
	if hold, flush := a.canvas.begin(a.quit); hold {
		if flush {
			runtime.EventsEmit(ctx, "app:flush-canvas")
		}
		return true
	}
	s, e := a.service.Dashboard()
	if e == nil && s.Active > 0 {
		runtime.EventsEmit(ctx, "app:close-requested")
		return true
	}
	return false
}

// quit asks the window to close again (through beforeClose).
func (a *App) quit() {
	if a.quitHook != nil {
		a.quitHook()
		return
	}
	runtime.Quit(a.ctx)
}
func (a *App) QuitNow() { a.quit() }

// SetCanvasPending is the canvas page reporting whether it holds changes that
// are not saved yet; closing the window waits for them (see canvasGate).
//
// seq rises with every report: bound calls run in their own goroutines and can
// arrive reversed, and a report older than the last one taken is ignored.
func (a *App) SetCanvasPending(pending bool, seq int64) { a.canvas.setPending(pending, seq) }

// SetAssistChatPending is the page reporting whether a conversation with the
// 协作助手 still waits to be written (历史对话); closing the window waits for it
// too. seq rises with every report of this kind.
func (a *App) SetAssistChatPending(pending bool, seq int64) { a.canvas.setChatPending(pending, seq) }

// CanvasFlushed is the canvas page answering app:flush-canvas: everything is
// saved and written, or the customer chose to close without saving.
func (a *App) CanvasFlushed() {
	// Not when the safety timer already quit by itself: a second quit would run
	// the close check twice.
	if a.canvas.finish() {
		a.quit()
	}
}

// CanvasCloseHeld is the canvas page asking for time: it is asking the customer
// whether to close with unsaved changes, so the safety timeout must not fire.
func (a *App) CanvasCloseHeld() { a.canvas.hold() }
func (a *App) ForceQuit() {
	a.force.Store(true)
	a.mcp.Stop()
	a.service.StopAllQueued()
	a.service.StopForExit()
	runtime.Quit(a.ctx)
}
func (a *App) Dashboard() (core.Summary, error) {
	answer, e := a.service.Dashboard()
	return shown(a, answer), e
}

// InterfaceLanguage is the saved interface language (zh-CN, en, vi, ja, ko).
func (a *App) InterfaceLanguage() string { return a.service.Language() }

// SetInterfaceLanguage saves the interface language and renames the window.
func (a *App) SetInterfaceLanguage(code string) error {
	if e := a.service.SetLanguage(code); e != nil {
		return e
	}
	if a.ctx != nil {
		runtime.WindowSetTitle(a.ctx, i18n.AppName(code))
	}
	return nil
}

// Appearance is the saved appearance: system, light (明) or dark (暗).
func (a *App) Appearance() string { return a.service.Appearance() }

// SetAppearance saves the appearance and recolours the window's title bar.
func (a *App) SetAppearance(v string) error {
	if e := a.service.SetAppearance(v); e != nil {
		return e
	}
	if a.ctx != nil {
		applyWindowAppearance(a.ctx, v)
	}
	return nil
}

// OnboardingState tells whether the 新手指引 shows now (show) and which
// one-time tips have not appeared yet (pendingTips); mode is first, auto-off,
// on or off (the manual off).
func (a *App) OnboardingState() core.OnboardingState { return shown(a, a.service.OnboardingState()) }

// RecordOnboardingStart counts one start of the guide (skipping counts too).
func (a *App) RecordOnboardingStart() (core.OnboardingState, error) {
	answer, e := a.service.RecordOnboardingStart()
	return shown(a, answer), e
}

// RecordOnboardingDone records one full walk to the end.
func (a *App) RecordOnboardingDone() (core.OnboardingState, error) {
	answer, e := a.service.RecordOnboardingDone()
	return shown(a, answer), e
}

// SetOnboardingEnabled is the 新手指引 switch in the settings.
func (a *App) SetOnboardingEnabled(on bool) (core.OnboardingState, error) {
	answer, e := a.service.SetOnboardingEnabled(on)
	return shown(a, answer), e
}

// MarkOnboardingTip records that a one-time tip ("first-card", "box-select") appeared.
func (a *App) MarkOnboardingTip(id string) (core.OnboardingState, error) {
	answer, e := a.service.MarkOnboardingTip(id)
	return shown(a, answer), e
}
func (a *App) OpenDataDirectory() error {
	return a.service.LocalError(openDirectory(a.service.Root()))
}
func (a *App) ChooseDataDirectory() (string, error) {
	return runtime.OpenDirectoryDialog(a.ctx, runtime.OpenDialogOptions{Title: a.msg("app.dialog.dataDirectory"), DefaultDirectory: a.service.Root()})
}
func (a *App) ChangeDataDirectory(path string) (core.Summary, error) {
	if e := a.service.ChangeDataDirectory(path, func(target string) error { return saveDataPath(a.configRoot, target) }); e != nil {
		return core.Summary{}, e
	}
	a.mcp.Sync()
	answer, e := a.service.Dashboard()
	return shown(a, answer), e
}
func (a *App) ListConnections() ([]core.Connection, error) {
	answer, e := a.service.ListConnections()
	return shown(a, answer), e
}
func (a *App) SaveConnection(v core.ConnectionInput) (core.Connection, error) {
	answer, e := a.service.SaveConnection(v)
	return shown(a, answer), e
}
func (a *App) TestConnection(v core.ConnectionInput) (core.TestResult, error) {
	answer, e := a.service.TestConnection(v)
	return shown(a, answer), e
}
func (a *App) DeleteConnection(id string) error            { return a.service.DeleteConnection(id) }
func (a *App) Submit(v core.GenerateInput) (string, error) { return a.service.Submit(v) }
func (a *App) ListTasks(status string, offset, limit int) (core.Page, error) {
	answer, e := a.service.ListTasks(status, offset, limit)
	return shown(a, answer), e
}
func (a *App) ListRecentSession(offset, limit int) (core.RecentSession, error) {
	answer, e := a.service.ListRecentSession(offset, limit)
	return shown(a, answer), e
}
func (a *App) GetExportAsset(id string) (core.Asset, error) {
	answer, e := a.service.AssetForExport(id)
	return shown(a, answer), e
}
func (a *App) CancelConnectionTest(id string) { a.service.CancelConnectionTest(id) }
func (a *App) GetTask(id string) (core.Task, error) {
	answer, e := a.service.GetTask(id)
	return shown(a, answer), e
}
func (a *App) StopBatch(id string) error       { return a.service.StopBatch(id) }
func (a *App) CancelTask(id string) error      { return a.service.CancelTask(id) }
func (a *App) Retry(id string) (string, error) { return a.service.Retry(id) }
func (a *App) RetryDownload(id string) error   { return a.service.RetryDownload(id) }
func (a *App) ResumeBlocked(id string) error   { return a.service.ResumeBlocked(id) }
func (a *App) GetDraft() (core.GenerateInput, error) {
	answer, e := a.service.GetDraft()
	return shown(a, answer), e
}
func (a *App) SetDraft(v core.GenerateInput) error { return a.service.SetDraft(v) }
func (a *App) ListAssets(project string, offset, limit int) (core.AssetPage, error) {
	answer, e := a.service.ListAssets(project, offset, limit)
	return shown(a, answer), e
}
func (a *App) ImportImage(name, data string) (core.Asset, error) {
	answer, e := a.service.ImportImage(name, data)
	return shown(a, answer), e
}
func (a *App) ImportCanvasImage(canvasID, name, data string) (core.Asset, error) {
	answer, e := a.service.ImportCanvasImage(canvasID, name, data)
	return shown(a, answer), e
}
func (a *App) ReadAsset(id string, thumbnail bool) (string, error) {
	return a.service.ReadAsset(id, thumbnail)
}
func (a *App) UpdateAsset(id, project string, hidden bool) error {
	return a.service.UpdateAsset(id, project, hidden)
}
func (a *App) ImportFiles() ([]core.Asset, error) {
	paths, e := runtime.OpenMultipleFilesDialog(a.ctx, runtime.OpenDialogOptions{Title: a.msg("app.dialog.references"), Filters: []runtime.FileFilter{{DisplayName: a.msg("app.filter.images"), Pattern: "*.png;*.jpg;*.jpeg;*.webp"}}})
	if e != nil {
		return nil, e
	}
	answer, e := a.importPaths(paths)
	return shown(a, answer), e
}
func (a *App) importPaths(paths []string) ([]core.Asset, error) {
	out := []core.Asset{}
	if len(paths) > 4 {
		return nil, errors.New(a.msg("app.references.max"))
	}
	for _, path := range paths {
		info, e := os.Stat(path)
		if e != nil {
			return out, e
		}
		if info.Size() > core.MaxImageBytes {
			return out, errors.New(a.msg("app.image.tooLarge"))
		}
		b, e := os.ReadFile(path)
		if e != nil {
			return out, e
		}
		asset, e := a.service.ImportImage(filepath.Base(path), base64.StdEncoding.EncodeToString(b))
		if e != nil {
			return out, e
		}
		out = append(out, asset)
	}
	return out, nil
}
func (a *App) ExportAsset(id, name string) (bool, error) {
	asset, e := a.service.AssetForExport(id)
	if e != nil {
		return false, e
	}
	path, e := a.ChooseExportPath(filepath.Base(asset.Path))
	if e != nil || path == "" {
		return false, e
	}
	return true, a.service.ExportAsset(id, path)
}
func (a *App) ChooseExportPath(name string) (string, error) {
	ext := strings.ToLower(filepath.Ext(name))
	if ext == "" {
		ext = ".png"
	}
	if ext != ".png" && ext != ".jpg" && ext != ".jpeg" && ext != ".webp" && ext != ".zip" && ext != ".csv" && ext != ".mp4" && ext != ".srt" && ext != ".wav" {
		return "", errors.New(a.msg("app.export.format"))
	}
	title := a.msg("app.dialog.saveImage")
	label := a.msg("app.filter.images")
	if ext == ".zip" {
		title = a.msg("app.dialog.saveSuite")
		label = a.msg("app.filter.suite")
	}
	if ext == ".csv" {
		title = a.msg("app.dialog.saveCalls")
		label = a.msg("app.filter.csv")
	}
	if ext == ".mp4" {
		title = a.msg("app.dialog.saveFilm")
		label = a.msg("app.filter.film")
	}
	if ext == ".srt" {
		title = a.msg("app.dialog.saveSrt")
		label = a.msg("app.filter.srt")
	}
	if ext == ".wav" {
		title = a.msg("genAudio.export.title")
		label = a.msg("genAudio.export.filter")
	}
	return runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{Title: title, DefaultFilename: sanitizeExportFilename(name, ext), Filters: []runtime.FileFilter{{DisplayName: label, Pattern: "*" + ext}}})
}

func sanitizeExportFilename(name, ext string) string {
	base := filepath.Base(strings.TrimSpace(name))
	if strings.EqualFold(filepath.Ext(base), ext) {
		base = strings.TrimSuffix(base, filepath.Ext(base))
	}
	var b strings.Builder
	for _, r := range base {
		if r < 32 || strings.ContainsRune(`<>:"/\|?*`, r) {
			continue
		}
		b.WriteRune(r)
	}
	stem := strings.TrimRight(strings.TrimSpace(b.String()), ". ")
	switch strings.ToUpper(stem) {
	case "", ".", "..", "CON", "PRN", "AUX", "NUL",
		"COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
		stem = "export"
	}
	return stem + ext
}
func (a *App) ExportAssetToPath(id, path string) error        { return a.service.ExportAsset(id, path) }
func (a *App) ExportBatchToPath(id, path string) (int, error) { return a.service.ExportBatch(id, path) }
func (a *App) ExportRecentToPath(path string) (int, error) {
	return a.service.ExportRecentSession(path)
}
func (a *App) ExportAssetsToPath(ids []string, path string) (int, error) {
	return a.service.ExportAssets(ids, path)
}
func (a *App) UpdateAssets(ids []string, project string, hidden bool) (int, error) {
	return a.service.UpdateAssets(ids, project, hidden)
}
func (a *App) ListProjects() ([]core.Project, error) {
	answer, e := a.service.ListProjects()
	return shown(a, answer), e
}
func (a *App) SaveProject(v core.Project) (core.Project, error) {
	answer, e := a.service.SaveProject(v)
	return shown(a, answer), e
}
func (a *App) DeleteProject(id string) error { return a.service.DeleteProject(id) }
func (a *App) ListTemplates() ([]core.Template, error) {
	answer, e := a.service.ListTemplates()
	return shown(a, answer), e
}

// ListConcepts and ComposeConcept serve the workbench concept stage (0.7.18).
func (a *App) ListConcepts() core.ConceptLibrary { return shown(a, a.service.ListConcepts()) }
func (a *App) ComposeConcept(v core.ConceptInput) (core.ConceptResult, error) {
	answer, e := a.service.ComposeConcept(v)
	return shown(a, answer), e
}

// The pro mode's mood guide (0.7.26).
func (a *App) ListMoods() core.MoodLibrary                      { return shown(a, a.service.ListMoods()) }
func (a *App) NudgeMoodImage(v core.NudgeInput) (string, error) { return a.service.NudgeMoodImage(v) }
func (a *App) GetGuideMode() bool                               { return a.service.GetGuideMode() }
func (a *App) SetGuideMode(on bool) error                       { return a.service.SetGuideMode(on) }
func (a *App) SaveTemplate(v core.Template) (core.Template, error) {
	answer, e := a.service.SaveTemplate(v)
	return shown(a, answer), e
}
func (a *App) DeleteTemplate(id string) error { return a.service.DeleteTemplate(id) }
func (a *App) Backup() (bool, error) {
	path, e := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{Title: a.msg("app.dialog.backup"), DefaultFilename: "ImageWorkbench-backup.zip", Filters: []runtime.FileFilter{{DisplayName: a.msg("app.filter.backup"), Pattern: "*.zip"}}})
	if e != nil || path == "" {
		return false, e
	}
	return true, a.service.CreateBackup(path)
}

// TakeStartupNotice is what the program has to say once about its start (the
// copy before an update that could not be made), or "".
func (a *App) TakeStartupNotice() string { return shown(a, a.service.TakeStartupNotice()) }

// ChooseCustomerFile asks for a renewed customer.dat from the provider.
func (a *App) ChooseCustomerFile() (string, error) {
	return runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{Title: a.msg("app.dialog.license"), Filters: []runtime.FileFilter{{DisplayName: a.msg("app.filter.license"), Pattern: "*.dat"}}})
}

// ImportCustomerFile replaces customer.dat with a renewed one for this software.
func (a *App) ImportCustomerFile(path string) (core.LicenseStatus, error) {
	answer, e := a.service.ImportCustomerFile(path)
	return shown(a, answer), e
}

// ChooseDiagnosticsPath asks where to save the diagnostic package.
func (a *App) ChooseDiagnosticsPath() (string, error) {
	name := a.msg("app.diagnostics.filename", "time", time.Now().Format("20060102-1504"))
	return runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{Title: a.msg("app.dialog.diagnostics"), DefaultFilename: name, Filters: []runtime.FileFilter{{DisplayName: a.msg("app.filter.diagnostics"), Pattern: "*.zip"}}})
}

// ExportDiagnosticsToPath writes the diagnostic package (no keys, prompts or images).
func (a *App) ExportDiagnosticsToPath(path string) error {
	return a.service.ExportDiagnostics(path, a.configRoot)
}
func (a *App) Restore() (bool, error) {
	path, e := runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{Title: a.msg("app.dialog.restore"), Filters: []runtime.FileFilter{{DisplayName: a.msg("app.filter.backup"), Pattern: "*.zip"}}})
	if e != nil || path == "" {
		return false, e
	}
	e = a.service.RestoreBackup(path)
	a.mcp.Sync()
	return true, e
}

func (a *App) ListLogs(level, source, keyword string, offset, limit int) (core.LogPage, error) {
	answer, e := a.service.ListLogs(level, source, keyword, offset, limit)
	return shown(a, answer), e
}

// Canvases (0.9.0). SaveCanvas refuses a stale revision with an error that starts
// with core.CanvasConflictMarker; the page then fetches the latest with GetCanvas.
func (a *App) ListCanvases() ([]core.CanvasSummary, error) {
	answer, e := a.service.ListCanvases()
	return shown(a, answer), e
}
func (a *App) GetCanvas(id string) (core.Canvas, error) {
	answer, e := a.service.GetCanvas(id)
	return shown(a, answer), e
}
func (a *App) CreateCanvas(name string) (core.Canvas, error) {
	answer, e := a.service.CreateCanvas(name)
	return shown(a, answer), e
}
func (a *App) RenameCanvas(id, name string) (core.Canvas, error) {
	answer, e := a.service.RenameCanvas(id, name)
	return shown(a, answer), e
}
func (a *App) SaveCanvas(v core.Canvas) (core.Canvas, error) {
	answer, e := a.service.SaveCanvas(v)
	return shown(a, answer), e
}
func (a *App) DeleteCanvas(id string) error { return a.service.DeleteCanvas(id) }

// Script, shots and 候选图 on the canvas (0.9.1; see internal/core/canvas_script.go
// and canvas_images.go). The result of StartSplit waits in ListSplits until the
// page has put it on the canvas and calls DismissSplit.
// pace is the 镜头节奏 of the script ("compact", "moderate", "relaxed" or ""); count is the
// 镜头数 asked for (0 = not asked).
func (a *App) StartSplit(canvasID, cardID, text, pace string, count int) (core.CanvasSplit, error) {
	answer, e := a.service.StartSplit(canvasID, cardID, text, core.ShotPace(pace), count)
	return shown(a, answer), e
}
func (a *App) ListSplits(canvasID string) ([]core.CanvasSplit, error) {
	answer, e := a.service.ListSplits(canvasID)
	return shown(a, answer), e
}
func (a *App) DismissSplit(id string) error { return a.service.DismissSplit(id) }

// 帮我写旁白 (0.9.15; internal/core/canvas_draft.go): the 语言模型 writes a narration for
// an idea ("short", "medium" or "long"). The text is returned (and whether it was cut to
// fit a 文字稿) and nothing is stored;
// requestID names the request so CancelDraftNarration can stop it.
func (a *App) DraftNarration(canvasID, idea, length, requestID string) (core.DraftResult, error) {
	answer, e := a.service.DraftNarration(canvasID, idea, length, requestID)
	return shown(a, answer), e
}
func (a *App) CancelDraftNarration(requestID string) { a.service.CancelDraftNarration(requestID) }

func (a *App) CanvasModelsReady() core.CanvasModels { return shown(a, a.service.CanvasModelsReady()) }

func (a *App) ResolveCanvasImageLine(canvasID string) (core.CanvasImageLine, error) {
	answer, e := a.service.ResolveCanvasImageLine(canvasID)
	return shown(a, answer), e
}

// CanvasImageTiming: how long one image usually takes on the canvas's image model
// and size, from local records only (0.9.13; internal/core/estimate.go).
func (a *App) CanvasImageTiming(canvasID string) (core.ImageTiming, error) {
	answer, e := a.service.CanvasImageTiming(canvasID)
	return shown(a, answer), e
}
func (a *App) PlanShotImages(canvasID string, cardIDs []string) (core.ShotImagePlan, error) {
	answer, e := a.service.PlanShotImages(canvasID, cardIDs)
	return shown(a, answer), e
}
func (a *App) GenerateShotImages(canvasID string, reqs []core.ShotImageRequest) ([]core.ShotImageSubmitted, error) {
	answer, e := a.service.GenerateShotImages(canvasID, reqs)
	return shown(a, answer), e
}

// 生成图片 (0.9.8; internal/core/canvas_generate.go): the plan for the small window, and the
// request, which must be recorded on the saved canvas first.
func (a *App) PlanCanvasImage(canvasID string, in core.CanvasImageInput) (core.CanvasImagePlan, error) {
	answer, e := a.service.PlanCanvasImage(canvasID, in)
	return shown(a, answer), e
}
func (a *App) GenerateCanvasImage(canvasID, requestID string) error {
	return a.service.GenerateCanvasImage(canvasID, requestID)
}

// CancelCanvasImage stops the unsent images of a request that is given up (ignored or asked again).
func (a *App) CancelCanvasImage(canvasID, requestID string) error {
	return a.service.CancelCanvasImage(canvasID, requestID)
}
func (a *App) CanvasImageStates(requestIDs []string) ([]core.ShotImageState, error) {
	answer, e := a.service.CanvasImageStates(requestIDs)
	return shown(a, answer), e
}

// CanvasProgress is how far the canvas's current round of 出图, 片段 and 成片 is (the rail's ring).
func (a *App) CanvasProgress() (core.CanvasProgress, error) {
	answer, e := a.service.CanvasProgress()
	return shown(a, answer), e
}
func (a *App) ScriptFingerprint(text string) string { return core.ScriptFingerprint(text) }

// 片段 on the canvas (0.9.2; see internal/core/canvas_clips.go). PlanClips gives the
// numbers the confirmation shows and a token; GenerateClips must carry that token.
func (a *App) ResolveCanvasVideoLine(canvasID string) (core.CanvasVideoLine, error) {
	answer, e := a.service.ResolveCanvasVideoLine(canvasID)
	return shown(a, answer), e
}
func (a *App) PlanClips(canvasID string, cardIDs []string) (core.ClipPlan, error) {
	answer, e := a.service.PlanClips(canvasID, cardIDs)
	return shown(a, answer), e
}
func (a *App) GenerateClips(canvasID string, reqs []core.ClipRequest, token string) ([]core.ClipSubmitted, error) {
	answer, e := a.service.GenerateClips(canvasID, reqs, token)
	return shown(a, answer), e
}
func (a *App) CanvasClipStates(requestIDs []string) ([]core.ClipState, error) {
	answer, e := a.service.CanvasClipStates(requestIDs)
	return shown(a, answer), e
}
func (a *App) RetryClipDownload(requestID string) error {
	return a.service.RetryClipDownload(requestID)
}
func (a *App) SaveClipFrame(canvasID string, order int, data string, kind string) (core.Asset, error) {
	answer, e := a.service.SaveClipFrame(canvasID, order, data, kind)
	return shown(a, answer), e
}

// 开发者模式 (0.9.9; see internal/core/developer_mode.go): the switch and the prompt
// of a clip are there in every build and licence state.
func (a *App) DeveloperMode() core.DeveloperModeState { return shown(a, a.service.DeveloperMode()) }
func (a *App) SetDeveloperMode(on bool) (core.DeveloperModeState, error) {
	answer, e := a.service.SetDeveloperMode(on)
	return shown(a, answer), e
}
func (a *App) ClipPromptDetail(requestID string) (core.ClipPromptDetail, error) {
	answer, e := a.service.ClipPromptDetail(requestID)
	return shown(a, answer), e
}

// 成片 on the canvas (0.9.3; see internal/core/film.go). The page saves the canvas,
// asks StartFilm, writes the film's id on the 成片 card and watches it with
// CanvasFilmStates; CanvasFilmsCurrent says which finished films still match
// their card. Exporting asks for a place with ChooseExportPath first.
func (a *App) PlanFilm(canvasID, cardID string) (core.FilmPlan, error) {
	return a.service.PlanFilm(canvasID, cardID)
}
func (a *App) StartFilm(canvasID, cardID string) (core.FilmState, error) {
	return a.service.StartFilm(canvasID, cardID)
}
func (a *App) CanvasFilmStates(ids []string) ([]core.FilmState, error) {
	return a.service.CanvasFilmStates(ids)
}
func (a *App) CanvasFilmsCurrent(canvasID string, ids []string) ([]string, error) {
	return a.service.CanvasFilmsCurrent(canvasID, ids)
}
func (a *App) CancelFilm(id string) error { return a.service.CancelFilm(id) }
func (a *App) ExportFilmToPath(id, kind, path string) error {
	return a.service.ExportFilmToPath(id, kind, path)
}

// RevealFilm shows the film's file in Explorer.
func (a *App) RevealFilm(id string) error {
	path, e := a.service.FilmFilePath(id)
	if e != nil {
		return e
	}
	return a.service.LocalError(revealFile(path))
}

// ChooseMusicFile asks for a 背景音乐 file ("" when the customer cancels).
func (a *App) ChooseMusicFile() (string, error) {
	return runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{Title: a.msg("app.dialog.music"), Filters: []runtime.FileFilter{{DisplayName: a.msg("app.filter.music"), Pattern: "*.mp3;*.m4a;*.wav;*.aac;*.flac;*.ogg"}}})
}
func (a *App) ImportMusic(path string) (core.MusicFile, error) { return a.service.ImportMusic(path) }
