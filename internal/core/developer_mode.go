package core

// ---- 开发者模式 (0.9.9) --------------------------------------------------------------------
//
// A developer build (no licence file, licence mode "developer") can switch on a
// mode that shows, under every clip, the prompt the video model was sent. The
// switch is a preference like the appearance. A customer build has no switch: a
// value saved in the preferences does not count there, and the call that reads a
// clip prompt is refused, so the prompt never reaches the page of a customer.

const developerModePrefKey = "developerMode"

// DeveloperModeState is what the settings page and the clip area ask for.
type DeveloperModeState struct {
	// Available: this is a developer build, so the switch is shown.
	Available bool `json:"available"`
	// On: the switch is on (never true when it is not Available).
	On bool `json:"on"`
}

type developerModeRecord struct {
	On bool `json:"on"`
}

func (s *Service) developerBuildLocked() bool { return s.lic.mode == "" || s.lic.mode == "developer" }

func (s *Service) developerModeLocked() DeveloperModeState {
	if !s.developerBuildLocked() {
		return DeveloperModeState{}
	}
	var r developerModeRecord
	if s.store.Get("preferences", developerModePrefKey, &r) != nil {
		r = developerModeRecord{}
	}
	return DeveloperModeState{Available: true, On: r.On}
}

// DeveloperMode tells whether the switch exists in this build and whether it is on.
func (s *Service) DeveloperMode() DeveloperModeState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.developerModeLocked()
}

// SetDeveloperMode is the switch in the settings; a customer build refuses it.
func (s *Service) SetDeveloperMode(on bool) (DeveloperModeState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.developerBuildLocked() {
		return DeveloperModeState{}, s.fail("app.developerOnly")
	}
	if e := s.store.Put("preferences", developerModePrefKey, developerModeRecord{On: on}); e != nil {
		return DeveloperModeState{}, e
	}
	return s.developerModeLocked(), nil
}

// ClipPromptDetail is what the 开发者模式 shows under a clip: what the video model
// was sent and how it was made.
type ClipPromptDetail struct {
	RequestID string `json:"requestID"`
	// Status is the status of the newest attempt ("preparing" while the prompt is not there yet).
	Status string `json:"status"`
	Prompt string `json:"prompt"`
	// NegativePrompt is what goes as negative_prompt (the old constant for a clip
	// made before 0.9.9, which stored none).
	NegativePrompt string `json:"negativePrompt"`
	// Connection and Model are the 语言模型 that wrote the prompt; empty for an old clip.
	Connection string `json:"connection"`
	Model      string `json:"model"`
	// Reused: the prompt of an earlier request with the same key was used.
	Reused bool `json:"reused"`
	// Version is the version of the rewrite instruction.
	Version string `json:"version"`
	// Legacy marks a clip made before 0.9.9 ("旧写法"): its prompt came from the old template.
	Legacy bool `json:"legacy"`
}

// ClipPromptDetail reads the prompt record of a clip. id is a clip id (the video
// task that finished: the shot card holds that once the clip is on it) or a
// request id (then the newest attempt of the request). A customer build always
// refuses.
func (s *Service) ClipPromptDetail(id string) (ClipPromptDetail, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.developerBuildLocked() {
		return ClipPromptDetail{}, s.fail("app.developerOnly")
	}
	// A request id first (the newest attempt: the first attempt's task id is the
	// request id too, and a resend must not be hidden behind it), else a task id.
	tasks, e := s.videoTasksOf([]string{id})
	if e != nil {
		return ClipPromptDetail{}, e
	}
	t, ok := latestVideoTask(tasks[id])
	if !ok && (s.store.Get("video_task", id, &t) != nil || t.ID != id) {
		return ClipPromptDetail{}, s.fail("app.clipPromptNone")
	}
	d := ClipPromptDetail{
		RequestID: t.RequestID, Status: t.Status, Prompt: t.Prompt, NegativePrompt: t.negativeOrDefault(),
		Connection: t.RewriteConnection, Model: t.RewriteModel, Reused: t.RewriteReused, Version: t.RewriteVersion,
		Legacy: t.Prompt != "" && t.RewriteVersion == "",
	}
	return d, nil
}
