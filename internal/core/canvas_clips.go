package core

// 片段 on the canvas (0.9.2): the third of the three confirmed steps. The page
// asks for a plan (how many clips, how many seconds, what it is estimated to
// cost), the customer confirms, the page writes new request ids on the shot cards
// and saves, and only then asks GenerateClips to queue them. The program reads
// the saved canvas, checks that every request is on its shot and that the plan the
// customer saw is still the plan (its token), and writes one video task per
// request. The queue (video_run.go) does the rest, also after a restart.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/jpeg"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"unicode/utf8"
)

// maxClipRequestsAtOnce bounds one call: five scripts of thirty shots.
const maxClipRequestsAtOnce = maxScriptCards * maxShotsPerScript

// ---- the line: video service, model, 清晰度, voice -----------------------------------

// CanvasVideoLine is the 视频服务, line and 清晰度 a canvas makes its clips with.
// Ready is false when no 视频服务 with a key exists, or when the edition is the
// hosted one (Hosted), which has no video line yet.
type CanvasVideoLine struct {
	Ready          bool    `json:"ready"`
	Hosted         bool    `json:"hosted"`
	ConnectionID   string  `json:"connectionID"`
	ConnectionName string  `json:"connectionName"`
	Model          string  `json:"model"`
	Resolution     string  `json:"resolution"`
	Voice          string  `json:"voice"`
	PerSecond      float64 `json:"perSecond"`
	// Priced says whether PerSecond is a price (the connection's own or the
	// built-in list) or the line has none (only the seconds can be shown).
	Priced bool `json:"priced"`
	// FromSettings is true when the canvas's own 生成设置 named this service.
	FromSettings bool `json:"fromSettings"`
}

const videoLastPref = "video-last"

// videoLineLocked resolves the line for canvas c: the 生成设置 of the canvas when
// its service still exists and has a key; else the 视频服务 last used; else the
// first one with a key. The model and 清晰度 default to the service's own.
func (s *Service) videoLineLocked(c Canvas) CanvasVideoLine {
	line := CanvasVideoLine{Voice: voiceFemale}
	if c.Voice == voiceMale {
		line.Voice = voiceMale
	}
	take := func(conn Connection, own, priced bool) CanvasVideoLine {
		line.Ready, line.ConnectionID, line.ConnectionName, line.FromSettings = true, conn.ID, conn.Name, own
		line.Model, line.Resolution = conn.Model, conn.Resolution
		if own {
			if c.VideoModel != "" {
				line.Model = c.VideoModel
			}
			if c.VideoResolution != "" {
				line.Resolution = c.VideoResolution
			}
		}
		if line.Model == "" {
			line.Model = defaultVideoModel
		}
		if line.Resolution == "" {
			line.Resolution = defaultVideoResolution
		}
		if priced {
			line.PerSecond, line.Priced = videoPrice(conn, line.Model, line.Resolution)
		}
		return line
	}
	if s.hostedLocked() || s.lic.mode != "" {
		line.Hosted = true
		all, _ := List[Connection](s.store, "connection")
		for _, raw := range all {
			conn := normalizeConnection(raw)
			if conn.Managed != "video-1" || conn.Kind != kindVideo {
				continue
			}
			key, e := s.key(conn.Credential)
			if e != nil || key == "" {
				break
			}
			return take(conn, true, false)
		}
		return line
	}
	usable := func(id string) (Connection, bool) {
		var conn Connection
		if id == "" || s.store.Get("connection", id, &conn) != nil {
			return conn, false
		}
		conn = normalizeConnection(conn)
		if conn.Kind != kindVideo {
			return conn, false
		}
		key, e := s.key(conn.Credential)
		return conn, e == nil && key != ""
	}
	if conn, ok := usable(c.VideoConnectionID); ok {
		return take(conn, true, true)
	}
	var last struct {
		ConnectionID string `json:"connectionID"`
	}
	if s.store.Get("preferences", videoLastPref, &last) == nil {
		if conn, ok := usable(last.ConnectionID); ok {
			return take(conn, false, true)
		}
	}
	all, _ := List[Connection](s.store, "connection")
	// The list is newest first: the first service is the oldest one.
	for i := len(all) - 1; i >= 0; i-- {
		if conn, ok := usable(all[i].ID); ok {
			return take(conn, false, true)
		}
	}
	return line
}

// ResolveCanvasVideoLine tells which 视频服务, line and 清晰度 the canvas will
// make its clips with.
func (s *Service) ResolveCanvasVideoLine(canvasID string) (CanvasVideoLine, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return CanvasVideoLine{}, e
	}
	return s.videoLineLocked(c), nil
}

// ---- the plan ----------------------------------------------------------------------------

// ClipPlanItem is one clip of a plan.
type ClipPlanItem struct {
	CardID  string `json:"cardID"`
	Order   int    `json:"order"`
	Seconds int    `json:"seconds"`
	// Refs is how many 参考图 go along; Cut how many did not fit (at most nine go).
	Refs int `json:"refs"`
	Cut  int `json:"cut"`
}

// ClipPlan is what the confirmation shows: the clips that will be asked for, the
// shots without a picture that are left out, the total seconds and the estimate.
// Token must come back with the request; the request is refused when the canvas
// no longer makes the same plan.
type ClipPlan struct {
	Line    CanvasVideoLine `json:"line"`
	Clips   int             `json:"clips"`
	Seconds int             `json:"seconds"`
	// EstimateYuan is Seconds times the price per second (0 when the line has no price).
	EstimateYuan float64        `json:"estimateYuan"`
	Priced       bool           `json:"priced"`
	Items        []ClipPlanItem `json:"items"`
	Skipped      []ClipPlanItem `json:"skipped"`
	// Resends is how many times a request whose result is unknown is sent again by itself.
	Resends int `json:"resends"`
	// CutShots is the number of clips with more 参考图 than fit.
	CutShots int    `json:"cutShots"`
	Token    string `json:"token"`
}

// clipJobsLocked works out the clips for the shots asked for. Shots without a
// picture come back as skipped. The same function makes the plan and the request.
func (s *Service) clipJobsLocked(c Canvas, line CanvasVideoLine, cardIDs []string) ([]clipJob, []clipJob, error) {
	var jobs, skipped []clipJob
	seen := map[string]bool{}
	for _, id := range cardIDs {
		if seen[id] {
			continue
		}
		seen[id] = true
		shot, script, ok := c.shot(id)
		if !ok {
			return nil, nil, s.fail("canvas.clips.notShot")
		}
		job := clipJob{shot: shot, seconds: clipSeconds(shot.Seconds)}
		if shotPicture(shot) == "" {
			skipped = append(skipped, job)
			continue
		}
		var kinds []clipRefKind
		job.refs, kinds, job.cut = clipReferences(c, shot)
		job.input = clipPromptInput{
			Look: script.Look, Visual: shot.Visual, Narration: shot.Narration, Voice: line.Voice,
			Kinds: kinds, Notes: clipRefNotes(c, script.Look, shot.Visual, job.refs, kinds),
		}
		job.key = clipRewriteKey(job.input.rewriteInput(job.seconds, job.refs, nil))
		jobs = append(jobs, job)
	}
	// One order whatever the order of the question: the token must not depend on it.
	sort.Slice(jobs, func(i, j int) bool { return jobs[i].shot.ID < jobs[j].shot.ID })
	return jobs, skipped, nil
}

func (s *Service) clipBlockLocked(line CanvasVideoLine) error {
	if msg := s.licenseBlockMessageLocked(); msg != "" {
		return errors.New(msg)
	}
	if line.Hosted && !line.Ready {
		return s.fail("canvas.clips.hostedNoVideo")
	}
	if !line.Ready {
		return s.fail("canvas.clips.noLine")
	}
	return nil
}

// PlanClips says what making the clips of some shots will do, for the
// confirmation. It reads the saved canvas, so the page saves first.
func (s *Service) PlanClips(canvasID string, cardIDs []string) (ClipPlan, error) {
	if len(cardIDs) == 0 || len(cardIDs) > maxClipRequestsAtOnce {
		return ClipPlan{}, s.fail("canvas.clips.none")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return ClipPlan{}, e
	}
	line := s.videoLineLocked(c)
	plan := ClipPlan{Line: line, Items: []ClipPlanItem{}, Skipped: []ClipPlanItem{}, Resends: maxVideoResends, Priced: line.Priced}
	if line.Hosted && !line.Ready {
		return plan, nil
	}
	// The prompts are written by a 语言模型 after the confirmation: without one
	// the customer is stopped before confirming anything.
	if line.Ready {
		if e = s.clipLLMBlockLocked(); e != nil {
			return ClipPlan{}, e
		}
	}
	jobs, skipped, e := s.clipJobsLocked(c, line, cardIDs)
	if e != nil {
		return ClipPlan{}, e
	}
	for _, j := range jobs {
		plan.Items = append(plan.Items, ClipPlanItem{CardID: j.shot.ID, Order: j.shot.Order, Seconds: j.seconds, Refs: len(j.refs), Cut: j.cut})
		plan.Seconds += j.seconds
		if j.cut > 0 {
			plan.CutShots++
		}
	}
	for _, j := range skipped {
		plan.Skipped = append(plan.Skipped, ClipPlanItem{CardID: j.shot.ID, Order: j.shot.Order, Seconds: j.seconds})
	}
	// In the order of the shots (the token has its own order).
	sort.Slice(plan.Items, func(i, j int) bool { return plan.Items[i].Order < plan.Items[j].Order })
	plan.Clips = len(plan.Items)
	if line.Priced {
		plan.EstimateYuan = roundYuan(float64(plan.Seconds) * line.PerSecond)
	}
	plan.Token = planToken(line, c.Ratio, jobs)
	return plan, nil
}

// ---- asking for the clips ---------------------------------------------------------------

// ClipRequest asks for one clip of one shot. RequestID is made by the page and is
// already on the shot card's clipRequests (that is what lets a restarted program
// find the clip again).
type ClipRequest struct {
	CardID    string `json:"cardID"`
	RequestID string `json:"requestID"`
}

// ClipSubmitted is the answer for one request: Error is empty when it is queued
// (or was queued by an earlier call: a request is never queued twice).
type ClipSubmitted struct {
	CardID    string `json:"cardID"`
	RequestID string `json:"requestID"`
	Error     string `json:"error,omitempty"`
}

// GenerateClips queues the clips from the canvas as saved. Every request must be
// on its shot card already, a shot has one request in a call, and the plan must be
// the one the customer confirmed (token). Nothing is sent from here: the queue
// sends, at most six at a time.
func (s *Service) GenerateClips(canvasID string, reqs []ClipRequest, token string) ([]ClipSubmitted, error) {
	if len(reqs) == 0 || len(reqs) > maxClipRequestsAtOnce {
		return nil, s.fail("canvas.clips.none")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return nil, e
	}
	line := s.videoLineLocked(c)
	if e = s.clipBlockLocked(line); e != nil {
		return nil, e
	}
	if e = s.clipLLMBlockLocked(); e != nil {
		return nil, e
	}
	cardIDs := make([]string, 0, len(reqs))
	byCard := map[string]string{}
	for _, r := range reqs {
		if _, dup := byCard[r.CardID]; dup {
			return nil, s.fail("canvas.clips.duplicateShot")
		}
		byCard[r.CardID] = r.RequestID
		cardIDs = append(cardIDs, r.CardID)
	}
	jobs, _, e := s.clipJobsLocked(c, line, cardIDs)
	if e != nil {
		return nil, e
	}
	// The plan is made from the shots that can make a clip; the customer's
	// confirmation was for exactly these.
	if planToken(line, c.Ratio, jobs) != token {
		return nil, s.fail("canvas.clips.changed")
	}
	if e = s.ensureCanGenerateVideoLocked(len(jobs), line.ConnectionID); e != nil {
		return nil, e
	}
	byShot := map[string]clipJob{}
	for _, j := range jobs {
		byShot[j.shot.ID] = j
	}
	out := make([]ClipSubmitted, 0, len(reqs))
	queued := 0
	s.noteCanvasWorkLocked()
	for _, r := range reqs {
		res := ClipSubmitted{CardID: r.CardID, RequestID: r.RequestID}
		job, ok := byShot[r.CardID]
		var existing VideoTask
		switch {
		case !ok:
			res.Error = s.msg("canvas.clips.noImage")
		case !validCanvasID(r.RequestID) || !slices.Contains(job.shot.ClipRequests, r.RequestID):
			res.Error = s.msg("canvas.clips.notRecorded")
		case s.store.Get("video_task", r.RequestID, &existing) == nil:
			// Already queued by an earlier call: a request is never queued twice.
			if existing.CardID != job.shot.ID || existing.CanvasID != c.ID {
				res.Error = s.msg("canvas.clips.notRecorded")
			}
		default:
			input := job.input
			t := VideoTask{
				ID: r.RequestID, RequestID: r.RequestID, CanvasID: c.ID, CardID: job.shot.ID,
				ConnectionID: line.ConnectionID, Model: line.Model, Resolution: line.Resolution, Ratio: c.Ratio,
				Seconds: job.seconds, References: job.refs, Status: "preparing",
				clipPromptRecord: clipPromptRecord{RewriteKey: job.key, RewriteVersion: clipRewriteVersion}, PromptInput: &input,
				CreatedAt: Now(), UpdatedAt: Now(), Trial: s.trialLocked(),
			}
			if line.Priced {
				t.EstimateYuan = roundYuan(float64(job.seconds) * line.PerSecond)
			}
			if e := s.store.Put("video_task", t.ID, t); e != nil {
				res.Error = s.errText(e)
			} else {
				queued++
				_ = s.store.appendLog("info", "video", t.RequestID, s.msg("video.log.queued", "seconds", t.Seconds, "model", t.Model, "resolution", t.Resolution))
			}
		}
		out = append(out, res)
	}
	if queued > 0 {
		_ = s.store.Put("preferences", videoLastPref, map[string]string{"connectionID": line.ConnectionID})
		s.videoChanged()
	}
	return out, nil
}

// dropUnsentClipsLocked fails the clips of a deleted canvas that were not sent
// yet (being prepared or queued); the ones already sent finish and keep their files.
func (s *Service) dropUnsentClipsLocked(canvasID string) {
	tasks, e := s.listVideoTasks(unsentVideoStatuses...)
	if e != nil {
		return
	}
	for _, t := range tasks {
		if t.CanvasID == canvasID {
			t.end("failed", s.msg("video.err.canvasDeleted"))
			_ = s.store.Put("video_task", t.ID, t)
		}
	}
}

// ---- finding the clips again --------------------------------------------------------------

// ClipState is how a request stands. State is "waiting" (queued, being sent,
// being made or being downloaded, or its prompt is being prepared: Stage says which), "done" (ClipID is the
// finished clip), "failed" (clearly refused or failed; Error says why), "unknown"
// (the result could not be learned even after the automatic resends), or "unsent"
// (the request was never queued, for example when the program closed in
// between). Resends counts the automatic resends so far (a number to show next to
// "result unknown, sent again"). A finished video whose download failed is
// "failed" with Stage "downloadFailed": asking again is free.
type ClipState struct {
	RequestID string `json:"requestID"`
	State     string `json:"state"`
	Stage     string `json:"stage,omitempty"`
	StartedAt string `json:"startedAt,omitempty"`
	// ClipID is the first finished clip of the request; ClipIDs are all of them (more
	// than one when a resend was made and the first try came through after all).
	ClipID  string   `json:"clipID,omitempty"`
	ClipIDs []string `json:"clipIDs,omitempty"`
	// Watching: some attempt of the request is still being worked on or asked about
	// (it may bring a clip or be billed). The page keeps the request on its card
	// meanwhile, and the request cannot be retried or dismissed.
	Watching bool   `json:"watching"`
	Seconds  int    `json:"seconds,omitempty"`
	Resends  int    `json:"resends"`
	Error    string `json:"error,omitempty"`
	// LastUnknown is the reason the result of an earlier attempt is unknown, when a resend followed it.
	LastUnknown string `json:"lastUnknown,omitempty"`
	// Problem is why the last look at the request failed (no network, a bad answer):
	// the program keeps asking, and nothing is resent for it.
	Problem      string  `json:"problem,omitempty"`
	EstimateYuan float64 `json:"estimateYuan,omitempty"`
}

// videoTasksOf reads the tasks of some requests, grouped by request.
func (s *Service) videoTasksOf(requestIDs []string) (map[string][]VideoTask, error) {
	out := map[string][]VideoTask{}
	for from := 0; from < len(requestIDs); from += stateChunk {
		marks, args := placeholders(requestIDs[from:min(from+stateChunk, len(requestIDs))])
		rows, e := s.store.db.Query(`SELECT body FROM objects WHERE kind='video_task' AND json_extract(body,'$.requestID') IN (`+marks+`)`, args...)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			var body string
			if e = rows.Scan(&body); e != nil {
				rows.Close()
				return nil, e
			}
			var t VideoTask
			if json.Unmarshal([]byte(body), &t) == nil {
				out[t.RequestID] = append(out[t.RequestID], t)
			}
		}
		if e = rows.Err(); e != nil {
			rows.Close()
			return nil, e
		}
		rows.Close()
	}
	return out, nil
}

// latestVideoTask is the newest attempt of a request.
func latestVideoTask(tasks []VideoTask) (VideoTask, bool) {
	if len(tasks) == 0 {
		return VideoTask{}, false
	}
	best := tasks[0]
	for _, t := range tasks[1:] {
		if t.Attempt > best.Attempt || (t.Attempt == best.Attempt && t.CreatedAt > best.CreatedAt) {
			best = t
		}
	}
	return best, true
}

// CanvasClipStates looks the requests up. It does not hold the service while it
// reads more than one query.
func (s *Service) CanvasClipStates(requestIDs []string) ([]ClipState, error) {
	if len(requestIDs) > maxStateRequests {
		return nil, s.fail("canvas.images.tooMany", "max", maxStateRequests)
	}
	s.mu.Lock()
	tasks, e := s.videoTasksOf(requestIDs)
	s.askProviderLocked(tasks)
	s.mu.Unlock()
	if e != nil {
		return nil, e
	}
	// A task's reason can carry Go's network error with the service's full address;
	// a card shows the reason, so the address goes (made only when there is one:
	// it reads the saved connections).
	scrub := sync.OnceValue(func() mcpScrubber { return newMCPScrubber(s.store, s.Language()) })
	out := make([]ClipState, 0, len(requestIDs))
	for _, id := range requestIDs {
		st := ClipState{RequestID: id, State: "unsent"}
		list := tasks[id]
		latest, ok := latestVideoTask(list)
		if !ok {
			out = append(out, st)
			continue
		}
		first := list[0]
		// What the request stands at is all of its attempts together: a finished
		// clip of any attempt is a clip of the request (a task given up on as
		// unknown may still have come through); while any attempt is being worked on
		// or asked about, the request is not over, whatever the newest one did.
		var won []VideoTask
		var downloading, downloadFailed, lost, running *VideoTask
		for i, t := range list {
			if t.Attempt < first.Attempt {
				first = t
			}
			// The attempts that were accepted may be billed: the estimate counts them.
			if t.AcceptedAt != "" {
				st.EstimateYuan += t.EstimateYuan
			}
			// (A task given up on keeps Lost when the service later calls it failed.)
			if (t.Status == "unknown" || t.Lost && t.Status != "failed") && t.Attempt < latest.Attempt && t.Error != "" {
				st.LastUnknown = t.Error
			}
			switch t.Status {
			case "succeeded":
				won = append(won, t)
			case "downloading":
				downloading = &list[i]
			case "download_failed":
				downloadFailed = &list[i]
			case "preparing", "queued", "submitting":
				if running == nil || t.Attempt > running.Attempt {
					running = &list[i]
				}
			case "polling":
				if t.Lost {
					if lost == nil || t.Attempt > lost.Attempt {
						lost = &list[i]
					}
				} else if running == nil || t.Attempt > running.Attempt {
					running = &list[i]
				}
			}
			if activeVideo(t.Status) {
				st.Watching = true
			}
		}
		st.StartedAt, st.Resends, st.Seconds = first.CreatedAt, latest.Attempt, latest.Seconds
		if latest.CheckErrors > 0 {
			st.Problem = latest.CheckProblem
		}
		switch {
		case len(won) > 0:
			sort.Slice(won, func(i, j int) bool { return won[i].Attempt < won[j].Attempt })
			st.State, st.ClipID, st.Seconds = "done", won[0].ID, won[0].Seconds
			for _, w := range won {
				st.ClipIDs = append(st.ClipIDs, w.ID)
			}
		case downloading != nil:
			st.State, st.Stage = "waiting", "downloading"
		case downloadFailed != nil:
			st.State, st.Stage, st.Error = "failed", "downloadFailed", downloadFailed.Error
		case running != nil:
			st.State = "waiting"
			switch running.Status {
			case "preparing":
				st.Stage = "preparing"
			case "queued":
				st.Stage = "queued"
			case "submitting":
				st.Stage = "sending"
			default:
				st.Stage = "making"
			}
		case lost != nil:
			// Given up on (and still asked about, free): shown as unknown.
			st.State, st.Error = "unknown", lost.Error
		case latest.Status == "failed":
			st.State, st.Error = "failed", latest.Error
		default:
			st.State, st.Error = "unknown", latest.Error
		}
		if st.Error != "" {
			st.Error = scrub().message(st.Error)
		}
		if st.LastUnknown != "" {
			st.LastUnknown = scrub().message(st.LastUnknown)
		}
		if st.Problem != "" {
			st.Problem = scrub().message(st.Problem)
		}
		if utf8.RuneCountInString(st.Error) > 600 {
			st.Error = string([]rune(st.Error)[:600]) + "…"
		}
		out = append(out, st)
	}
	return out, nil
}

// ---- the last frame ---------------------------------------------------------------------

// maxFrameBytes bounds a last frame sent by the page (a JPEG of one video frame).
const maxFrameBytes = 8 << 20

// SaveClipFrame keeps a picture the page cut out of a clip ("first", "current",
// or "last"; empty defaults to "last") as an image of the canvas's project, and
// returns it. data is the JPEG as base64 (a data: address is accepted); order is
// the number of the shot it comes from.
func (s *Service) SaveClipFrame(canvasID string, order int, data string, kind string) (Asset, error) {
	var nameKey string
	switch kind {
	case "", "last":
		nameKey = "canvas.clips.frameName"
	case "first":
		nameKey = "canvas.clips.frameNameFirst"
	case "current":
		nameKey = "canvas.clips.frameNameCurrent"
	default:
		return Asset{}, s.fail("canvas.clips.frameBad")
	}
	if i := strings.Index(data, ","); strings.HasPrefix(data, "data:") && i > 0 {
		data = data[i+1:]
	}
	if len(data) > maxFrameBytes*4/3+16 {
		return Asset{}, s.fail("canvas.clips.frameBad")
	}
	b, e := base64.StdEncoding.DecodeString(data)
	if e != nil {
		return Asset{}, s.fail("canvas.clips.frameBad")
	}
	// Only a JPEG that decodes: the page makes one with the canvas element.
	if _, e = jpeg.DecodeConfig(bytes.NewReader(b)); e != nil {
		return Asset{}, s.fail("canvas.clips.frameBad")
	}
	if _, _, e = image.Decode(bytes.NewReader(b)); e != nil {
		return Asset{}, s.fail("canvas.clips.frameBad")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return Asset{}, e
	}
	name := filepath.Base(s.msg(nameKey, "n", order)) + ".jpg"
	return s.saveImage(b, name, "reference", "", c.ProjectID, "")
}
