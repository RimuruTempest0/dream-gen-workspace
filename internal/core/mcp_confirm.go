package core

// 每次生成前在软件里确认 (外部工具连接, see mcp.go). While the switch is on, a
// request that would generate passes every check and then waits for the user
// instead of being submitted. One rule comes first: one approval, at most one
// submission. The waiting list and the approval are in s.mu sections, and the
// approval runs the same locked path as a direct submission, which remembers the
// requestID in the tasks' own transaction.
//
// The list is in memory only: after a restart, another data folder or a switched
// off connection it is empty, and nothing was charged. A refusal is saved, so
// that requestID never generates.

import (
	"slices"
	"time"
)

const (
	mcpDeclined = "declined"
	// mcpDeclinedKind (id: the requestID) remembers what the user refused.
	mcpDeclinedKind = "mcp_declined"
	mcpAwaitingWord = "awaiting_confirmation"
	maxMCPWaiting   = 10
)

// mcpConfirmHint ends the descriptions of the two tools that can have to wait.
const mcpConfirmHint = "。用户开启了“每次生成前在软件里确认”时，通过检查的请求返回 status 为 awaiting_confirmation：还没有发送，也没有收费；用同一个 requestID 和同样的参数再调用一次可知道结果。用户拒绝时返回 declined"

// mcpAwaiting is the answer of a tool whose request waits for the user.
type mcpAwaiting struct {
	Status    string        `json:"status"`
	RequestID string        `json:"requestID"`
	Service   mcpServiceRef `json:"service"`
	Model     string        `json:"model"`
	Size      string        `json:"size"`
	Quality   string        `json:"quality"`
	Estimate  mcpEstimate   `json:"estimate"`
	UsedToday int           `json:"usedToday"`
	Note      string        `json:"note"`
}

// MCPPendingRequest is a waiting request as the window shows it: what will be
// sent if the user says yes.
type MCPPendingRequest struct {
	RequestID string `json:"requestID"`
	// Rev is new for every content shown: an answer names what it answers.
	Rev       string `json:"rev"`
	CreatedAt string `json:"createdAt"`
	// Resume: Retry of an image that is paused and goes on when the user says yes.
	Resume bool `json:"resume"`
	// Retry: one image of an earlier batch is to be generated again, and
	// MayChargeTwice says that an attempt at it may have been paid for.
	Retry          bool     `json:"retry"`
	MayChargeTwice bool     `json:"mayChargeTwice"`
	Prompts        []string `json:"prompts"`
	CountPerPrompt int      `json:"countPerPrompt"`
	Images         int      `json:"images"`
	ServiceName    string   `json:"serviceName"`
	Model          string   `json:"model"`
	Size           string   `json:"size"`
	Quality        string   `json:"quality"`
	ReferenceIDs   []string `json:"referenceIDs"`
	ProjectName    string   `json:"projectName"`
	// SecondsPerImage and Cost (of all Images) are null without records.
	SecondsPerImage *int64   `json:"secondsPerImage"`
	Cost            *float64 `json:"cost"`
	CostUnit        string   `json:"costUnit"`
	UsedToday       int      `json:"usedToday"`
	DailyLimit      int      `json:"dailyLimit"`
}

// mcpHeld is one waiting request.
type mcpHeld struct {
	// store is the data folder it was asked in: with another one it is gone.
	store       *Store
	fingerprint string
	view        MCPPendingRequest
	answer      mcpAwaiting
	// send submits it and returns the batch, in the s.mu section of the approval.
	send func() (string, error)
}

type mcpDecline struct {
	Fingerprint string `json:"fingerprint"`
	CreatedAt   string `json:"createdAt"`
}

// SetMCPConfirm turns 每次生成前在软件里确认 on or off. What already waits stays:
// the user still answers it, or the tool's repeated call submits it directly.
func (s *Service) SetMCPConfirm(on bool) error {
	return s.changeMCP(func(p *mcpPreferences) error { p.Confirm = on; return nil })
}

// ---- the waiting list ----------------------------------------------------------

// mcpPruneLocked drops what can no longer be approved.
func (s *Service) mcpPruneLocked() {
	if len(s.mcpWaiting) == 0 {
		return
	}
	on := s.mcpAvailableLocked() && s.mcpPreferencesLocked().Enabled
	s.mcpWaiting = slices.DeleteFunc(s.mcpWaiting, func(h *mcpHeld) bool { return !on || h.store != s.store })
}

func (s *Service) mcpHeldLocked(requestID string) *mcpHeld {
	if i := slices.IndexFunc(s.mcpWaiting, func(h *mcpHeld) bool { return h.view.RequestID == requestID }); i >= 0 {
		return s.mcpWaiting[i]
	}
	return nil
}

// mcpDropLocked takes requestID off the list, if it is on it.
func (s *Service) mcpDropLocked(requestID string) {
	n := len(s.mcpWaiting)
	s.mcpWaiting = slices.DeleteFunc(s.mcpWaiting, func(h *mcpHeld) bool { return h.view.RequestID == requestID })
	if len(s.mcpWaiting) != n {
		s.signal()
	}
}

// mcpDropAllLocked: the connection was switched off.
func (s *Service) mcpDropAllLocked() {
	if len(s.mcpWaiting) > 0 {
		s.mcpWaiting = nil
		s.signal()
	}
}

// mcpAnsweredLocked is for a requestID that has not been submitted: declined, the
// answer of one still waiting, or neither (nil, nil), and the call goes on. With
// the switch off a waiting one goes on, to be submitted directly.
func (s *Service) mcpAnsweredLocked(requestID, fingerprint string) (*mcpAwaiting, error) {
	s.mcpPruneLocked()
	conflict := func() error { return s.mcpFail(mcpRequestConflict, s.msg("mcpTask.conflict")) }
	var declined mcpDecline
	found, e := s.mcpLoadLocked(mcpDeclinedKind, requestID, &declined)
	if e != nil {
		return nil, e
	}
	if found {
		if declined.Fingerprint != fingerprint {
			return nil, conflict()
		}
		return nil, s.mcpFail(mcpDeclined, s.msg("mcpConfirm.declined"))
	}
	h := s.mcpHeldLocked(requestID)
	if h == nil {
		return nil, nil
	}
	if h.fingerprint != fingerprint {
		return nil, conflict()
	}
	if !s.mcpPreferencesLocked().Confirm {
		return nil, nil
	}
	answer := h.answer
	if used, e := s.mcpUsedTodayLocked(time.Now()); e == nil {
		answer.UsedToday = used
	}
	return &answer, nil
}

// mcpHoldLocked puts a checked request on the list and tells the window.
func (s *Service) mcpHoldLocked(h *mcpHeld) (*mcpAwaiting, error) {
	// A connection switched off while the call was on its way takes nothing on.
	if !s.mcpPreferencesLocked().Enabled {
		return nil, s.mcpFail(mcpNotReady, s.msg("mcpTask.unavailable"))
	}
	if len(s.mcpWaiting) >= maxMCPWaiting {
		e := s.mcpFail(mcpNotReady, s.msg("mcpConfirm.full", "max", maxMCPWaiting))
		e.NextStep = s.msg("mcpConfirm.nextFull")
		return nil, e
	}
	h.store = s.store
	h.view.CreatedAt, h.view.Rev = Now(), NewID()
	h.answer.Status, h.answer.RequestID, h.answer.Note = mcpAwaitingWord, h.view.RequestID, s.msg("mcpConfirm.note")
	s.mcpWaiting = append(s.mcpWaiting, h)
	_ = s.store.appendLog("info", "mcp", "", s.msg("mcpConfirm.log.waiting", "n", h.view.Images))
	s.signal()
	answer := h.answer
	return &answer, nil
}

// ---- generate_images and retry_image -------------------------------------------

// mcpSubmitOrHoldLocked is a new generate_images request: submitted, or held for
// the user when the switch is on (then the first result is not nil).
func (s *Service) mcpSubmitOrHoldLocked(a mcpGenerateArgs, count int, fingerprint string) (*mcpAwaiting, mcpGenerated, error) {
	if waiting, e := s.mcpAnsweredLocked(a.RequestID, fingerprint); e != nil || waiting != nil {
		return waiting, mcpGenerated{}, e
	}
	hold := s.mcpPreferencesLocked().Confirm
	out, e := s.mcpSubmitLocked(a, count, fingerprint, hold)
	if e != nil {
		return nil, out, e
	}
	if !hold {
		s.mcpDropLocked(a.RequestID)
		return nil, out, nil
	}
	// What the user sees is what is sent: the default service and model of this
	// moment are kept, whatever is selected when the answer comes.
	pinned := a
	pinned.ServiceID, pinned.Model = out.Service.ID, out.Model
	h := &mcpHeld{
		fingerprint: fingerprint,
		view: MCPPendingRequest{
			RequestID: a.RequestID, Prompts: a.Prompts, CountPerPrompt: count, Images: out.Estimate.Images,
			ServiceName: out.Service.Name, Model: out.Model, Size: a.Size, Quality: a.Quality,
			ReferenceIDs: a.References, ProjectName: a.ProjectName,
			SecondsPerImage: out.Estimate.SecondsPerImage, Cost: out.Estimate.Cost, CostUnit: out.Estimate.CostUnit,
		},
		answer: mcpAwaiting{Service: out.Service, Model: out.Model, Size: a.Size, Quality: a.Quality, Estimate: out.Estimate, UsedToday: out.UsedToday},
	}
	h.send = func() (string, error) {
		// Already submitted (the tool repeated the call with the switch off).
		if request, replay, e := s.mcpReplayLocked(a.RequestID, fingerprint); e != nil || replay {
			return request.BatchID, e
		}
		if _, ok := s.mcpTaskServiceLocked(pinned.ServiceID); !ok {
			return "", s.fail("mcpConfirm.serviceGone")
		}
		sent, e := s.mcpSubmitLocked(pinned, count, fingerprint, false)
		return sent.BatchID, e
	}
	waiting, e := s.mcpHoldLocked(h)
	return waiting, out, e
}

// mcpHoldRetryLocked holds a retry_image that would send the image of t with c,
// again or, when it is paused, still. asked is the taskID of the call, t the newest attempt, which is shown.
func (s *Service) mcpHoldRetryLocked(asked string, t Task, c Connection, requestID, fingerprint string) (mcpRetried, error) {
	used, e := s.mcpUsedTodayLocked(time.Now())
	if e != nil {
		return mcpRetried{}, s.mcpInternalLocked(e)
	}
	estimate, e := s.mcpEstimateLocked(c.ID, t.Model, t.Size, 1)
	if e != nil {
		return mcpRetried{}, e
	}
	service := mcpServiceRef{c.ID, c.Name}
	h := &mcpHeld{fingerprint: fingerprint}
	shown := ""
	show := func(t Task) {
		shown = t.ID
		_, attempts, e := s.mcpAskedLocked(t)
		if e != nil {
			attempts = []Task{t}
		}
		h.view = MCPPendingRequest{
			RequestID: requestID, Rev: NewID(), CreatedAt: h.view.CreatedAt, Retry: true, Resume: t.Status == "blocked", MayChargeTwice: mcpMayBeCharged(attempts),
			Prompts: []string{t.Prompt}, CountPerPrompt: 1, Images: 1,
			ServiceName: c.Name, Model: t.Model, Size: t.Size, Quality: t.Quality, ReferenceIDs: orEmpty(t.References),
			SecondsPerImage: estimate.SecondsPerImage, Cost: estimate.Cost, CostUnit: estimate.CostUnit,
		}
	}
	show(t)
	h.answer = mcpAwaiting{Service: service, Model: t.Model, Size: t.Size, Quality: t.Quality, Estimate: estimate, UsedToday: used}
	h.send = func() (string, error) {
		var newest Task
		found, e := s.mcpLoadLocked("task", asked, &newest)
		if e != nil {
			return "", e
		}
		if found {
			if newest, e = s.mcpNewestLocked(newest); e != nil {
				return "", e
			}
			// A newer attempt that would be sent may have another (rewritten)
			// prompt: the user sees it first.
			if newest.ID != shown && slices.Contains([]string{"failed", "unknown", "canceled", "blocked"}, newest.Status) {
				show(newest)
				return "", s.fail("mcpConfirm.changed")
			}
		}
		sent, e := s.mcpRetryLocked(asked, requestID, fingerprint, true)
		return sent.BatchID, e
	}
	waiting, e := s.mcpHoldLocked(h)
	return mcpRetried{waiting: waiting}, e
}

// ---- the window ----------------------------------------------------------------

// MCPPending is the requests waiting for the user, the oldest first.
func (s *Service) MCPPending() ([]MCPPendingRequest, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []MCPPendingRequest{}
	if s.store == nil { // a restore that could not reopen the data folder
		return out, nil
	}
	s.mcpPruneLocked()
	if len(s.mcpWaiting) == 0 {
		return out, nil
	}
	used, e := s.mcpUsedTodayLocked(time.Now())
	if e != nil {
		return out, e
	}
	limit := s.mcpPreferencesLocked().DailyLimit
	for _, h := range s.mcpWaiting {
		v := h.view
		v.UsedToday, v.DailyLimit = used, limit
		v.Prompts, v.ReferenceIDs = orEmpty(v.Prompts), orEmpty(v.ReferenceIDs)
		out = append(out, v)
	}
	return out, nil
}

// AnswerMCPRequest is the user's yes or no to the content they saw (its Rev). A
// yes that is refused (a limit, the licence, a reference that is gone) says why,
// and the request stays.
func (s *Service) AnswerMCPRequest(requestID, rev string, approve bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.store == nil {
		return s.fail("mcpConfirm.gone")
	}
	s.mcpPruneLocked()
	h := s.mcpHeldLocked(requestID)
	if h == nil {
		s.signal()
		return s.fail("mcpConfirm.gone")
	}
	if h.view.Rev != rev {
		s.signal()
		return s.fail("mcpConfirm.changed")
	}
	if !approve {
		if e := s.store.Put(mcpDeclinedKind, requestID, mcpDecline{Fingerprint: h.fingerprint, CreatedAt: Now()}); e != nil {
			return e
		}
		_ = s.store.appendLog("info", "mcp", "", s.msg("mcpConfirm.log.declined"))
		s.mcpDropLocked(requestID)
		return nil
	}
	batch, e := h.send()
	if e != nil {
		s.signal()
		return e
	}
	_ = s.store.appendLog("info", "mcp", batch, s.msg("mcpConfirm.log.approved", "batch", batch))
	s.mcpDropLocked(requestID)
	return nil
}
