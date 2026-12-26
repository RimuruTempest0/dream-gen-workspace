package main

import (
	"encoding/base64"
	"errors"
	"github.com/wailsapp/wails/v2/pkg/runtime"
	"imageworkbench/internal/core"
	"os"
	"path/filepath"
)

func (a *App) AgentRuntime() core.AgentRuntimeInfo { return shown(a, a.service.AgentRuntime()) }
func (a *App) StartAgentAnalysis(v core.AgentInput) (string, error) {
	return a.service.StartAgentAnalysis(v)
}
func (a *App) ContinueAgentAnalysis(v core.AgentContinuation) error {
	return a.service.ContinueAgentAnalysis(v)
}
func (a *App) CancelAgentAnalysis(id string) error { return a.service.CancelAgentAnalysis(id) }
func (a *App) ClearProductBrowserData() error      { return a.service.ClearProductBrowserData() }
func (a *App) ListAgentRuns(offset, limit int) (core.AgentPage, error) {
	answer, e := a.service.ListAgentRuns(offset, limit)
	return shown(a, answer), e
}
func (a *App) GetAgentRun(id string) (core.AgentRun, error) {
	answer, e := a.service.GetAgentRun(id)
	return shown(a, answer), e
}

// EstimateSuite estimates a smart suite from this data folder's own records.
func (a *App) EstimateSuite(connectionID, model, size string, count int) (core.SuiteEstimate, error) {
	answer, e := a.service.EstimateSuite(connectionID, model, size, count)
	return shown(a, answer), e
}
func (a *App) GetAgentTasks(id string) ([]core.Task, error) {
	answer, e := a.service.GetAgentTasks(id)
	return shown(a, answer), e
}
func (a *App) RetryFailedAgentImages(runID string) (int, error) {
	return a.service.RetryFailedAgentImages(runID)
}
func (a *App) SmartMode() string           { return a.service.SmartMode() }
func (a *App) SetSmartMode(v string) error { return a.service.SetSmartMode(v) }
func (a *App) ImageConcurrency() int       { return a.service.ImageConcurrency() }
func (a *App) SetImageConcurrency(n int) error {
	return a.service.SetImageConcurrency(n)
}
func (a *App) GetGatewaySettings() (core.GatewaySettings, error) {
	answer, e := a.service.GetGatewaySettings()
	return shown(a, answer), e
}
func (a *App) SetGatewaySettings(g core.GatewaySettings) error {
	return a.service.SetGatewaySettings(g)
}
func (a *App) GatewayHealth() ([]core.GatewayHealth, error) {
	answer, e := a.service.GatewayHealth()
	return shown(a, answer), e
}
func (a *App) CheckGateways() ([]core.GatewayHealth, error) {
	answer, e := a.service.CheckGateways()
	return shown(a, answer), e
}
func (a *App) CheckStaleGateways() ([]core.GatewayHealth, error) {
	answer, e := a.service.CheckStaleGateways()
	return shown(a, answer), e
}
func (a *App) LicenseStatus() core.LicenseStatus { return shown(a, a.service.LicenseStatus()) }
func (a *App) Activate(code string) (core.LicenseStatus, error) {
	answer, e := a.service.Activate(code)
	return shown(a, answer), e
}
func (a *App) GatewayMonitor(q core.MonitorQuery) (core.GatewayMonitorResult, error) {
	answer, e := a.service.GatewayMonitor(q)
	return shown(a, answer), e
}
func (a *App) LLMMonitor(q core.MonitorQuery) (core.LLMMonitorResult, error) {
	answer, e := a.service.LLMMonitor(q)
	return shown(a, answer), e
}
func (a *App) ExportGatewayCallsToPath(q core.MonitorQuery, path string) (int, error) {
	return a.service.ExportGatewayCalls(q, path)
}
func (a *App) ExportLLMCallsToPath(q core.MonitorQuery, path string) (int, error) {
	return a.service.ExportLLMCalls(q, path)
}
func (a *App) ListConnectionModels(id string) ([]string, error) {
	return a.service.ListConnectionModels(id)
}
func (a *App) RefineAgentImage(v core.RefineInput) (string, error) {
	return a.service.RefineAgentImage(v)
}
func (a *App) GetAgentDraft() (core.AgentInput, error) {
	answer, e := a.service.GetAgentDraft()
	return shown(a, answer), e
}
func (a *App) SetAgentDraft(v core.AgentInput) error { return a.service.SetAgentDraft(v) }
func (a *App) SaveSuitePlan(id string, v core.SuitePlan) (core.SuitePlan, error) {
	answer, e := a.service.SaveSuitePlan(id, v)
	return shown(a, answer), e
}
func (a *App) SubmitSuite(id string, revision int, requestID string) (string, error) {
	return a.service.SubmitSuite(id, revision, requestID)
}
func (a *App) ValidateLLMCapabilities(id, testID string) (core.LLMCapabilities, error) {
	answer, e := a.service.ValidateLLMCapabilities(id, testID)
	return shown(a, answer), e
}
func (a *App) ListSkills() ([]core.SkillRecord, error) {
	answer, e := a.service.ListSkills()
	return shown(a, answer), e
}
func (a *App) SaveSkill(v core.SkillRecord) (core.SkillRecord, error) {
	answer, e := a.service.SaveSkill(v)
	return shown(a, answer), e
}
func (a *App) SetSkillEnabled(id string, enabled bool) error {
	return a.service.SetSkillEnabled(id, enabled)
}
func (a *App) DeleteSkill(id string) error { return a.service.DeleteSkill(id) }
func (a *App) ImportSkill(path string, replace bool) (core.SkillRecord, error) {
	answer, e := a.service.ImportSkill(path, replace)
	return shown(a, answer), e
}
func (a *App) ChooseSkillSource(directory bool) (string, error) {
	if directory {
		return runtime.OpenDirectoryDialog(a.ctx, runtime.OpenDialogOptions{Title: a.msg("app.dialog.skillFolder")})
	}
	return runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{Title: a.msg("app.dialog.skillZip"), Filters: []runtime.FileFilter{{DisplayName: "Skill ZIP", Pattern: "*.zip"}}})
}
func (a *App) ImportAgentFiles() ([]core.Asset, error) {
	paths, e := runtime.OpenMultipleFilesDialog(a.ctx, runtime.OpenDialogOptions{Title: a.msg("app.dialog.analysisReferences"), Filters: []runtime.FileFilter{{DisplayName: a.msg("app.filter.images"), Pattern: "*.png;*.jpg;*.jpeg;*.webp"}}})
	if e != nil {
		return nil, e
	}
	if len(paths) > 20 {
		return nil, errors.New(a.msg("app.analysisReferences.max"))
	}
	out := []core.Asset{}
	for _, path := range paths {
		info, e := os.Stat(path)
		if e != nil {
			return shown(a, out), e
		}
		if info.Size() > core.MaxImageBytes {
			return out, errors.New(a.msg("app.image.tooLarge"))
		}
		data, e := os.ReadFile(path)
		if e != nil {
			return shown(a, out), e
		}
		asset, e := a.service.ImportImage(filepath.Base(path), base64.StdEncoding.EncodeToString(data))
		if e != nil {
			return shown(a, out), e
		}
		out = append(out, asset)
	}
	return shown(a, out), nil
}

func (a *App) StartSmartGeneration(v core.AgentInput, requestID string) (string, error) {
	return a.service.StartSmartGeneration(v, requestID)
}
func (a *App) ContinueSmartGeneration(v core.AgentContinuation, requestID string) (string, error) {
	return a.service.ContinueSmartGeneration(v, requestID)
}

func (a *App) CurrentSmartProgress() (core.SmartProgress, error) {
	answer, e := a.service.CurrentSmartProgress()
	return shown(a, answer), e
}

func (a *App) ListShopRules() ([]core.ShopRule, error) {
	answer, e := a.service.ListShopRules()
	return shown(a, answer), e
}
func (a *App) SaveShopRule(v core.ShopRule) (core.ShopRule, error) {
	answer, e := a.service.SaveShopRule(v)
	return shown(a, answer), e
}
func (a *App) SetShopRuleEnabled(id string, on bool) error {
	return a.service.SetShopRuleEnabled(id, on)
}
func (a *App) DeleteShopRule(id string) error { return a.service.DeleteShopRule(id) }
func (a *App) RemoveShopRuleFile(id, name string) (core.ShopRule, error) {
	answer, e := a.service.RemoveShopRuleFile(id, name)
	return shown(a, answer), e
}

// AddShopRuleFiles picks image or text files and attaches them to a shop rule.
func (a *App) AddShopRuleFiles(id string) (core.ShopRule, error) {
	paths, e := runtime.OpenMultipleFilesDialog(a.ctx, runtime.OpenDialogOptions{Title: a.msg("app.dialog.shopRuleFiles"), Filters: []runtime.FileFilter{{DisplayName: a.msg("app.filter.imagesOrText"), Pattern: "*.png;*.jpg;*.jpeg;*.webp;*.md;*.txt;*.json"}}})
	if e != nil || len(paths) == 0 {
		return core.ShopRule{}, e
	}
	answer, e := a.service.AddShopRuleFiles(id, paths)
	return shown(a, answer), e
}

// AddShopRuleFilesFromPaths attaches given files (drag and drop, tests).
func (a *App) AddShopRuleFilesFromPaths(id string, paths []string) (core.ShopRule, error) {
	answer, e := a.service.AddShopRuleFiles(id, paths)
	return shown(a, answer), e
}
func (a *App) SkillCategories() ([]string, error) { return a.service.SkillCategories() }
func (a *App) SetSkillCategory(id, category string) error {
	return a.service.SetSkillCategory(id, category)
}
