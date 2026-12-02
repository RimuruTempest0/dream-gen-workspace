package core

// The video queue (0.9.2). A clip request is stored as a "video_task" object and
// goes through: preparing (0.9.9: a 语言模型 writes its prompt, see clip_prepare.go;
// nothing is sent and nothing can be billed), queued (written, not sent), submitting (the POST is under way),
// polling (the provider accepted it and gave a task id), downloading, and then
// succeeded, failed (clearly refused or failed: no automatic resend),
// download_failed (the video is made, only the download failed) or unknown (the
// result could not be learned). A request whose result is unknown is sent again
// by itself, at most twice, as a new task of the same request (the 画布's shot
// card only knows the request id; see canvas_clips.go). Money safety:
//
//   - the id of the first task of a request IS the request id, so one request can
//     never be queued twice;
//   - a task is queued first and sent only by the loop below, which moves it to
//     "submitting" and saves that before the POST leaves;
//   - the task id of the provider is saved as soon as it is known; after a restart
//     such a task is polled again, never sent again;
//   - a task that was "submitting" when the program stopped has no task id: its
//     result is unknown (and is handled like any unknown result).

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
)

// VideoTask is one request to the 视频服务 and what became of it.
type VideoTask struct {
	ID string `json:"id"`
	// RequestID is the request the shot card knows (the id of the first task).
	RequestID    string `json:"requestID"`
	CanvasID     string `json:"canvasID"`
	CardID       string `json:"cardID"`
	ConnectionID string `json:"connectionID"`
	Model        string `json:"model"`
	Resolution   string `json:"resolution"`
	Ratio        string `json:"ratio"`
	Seconds      int    `json:"seconds"`
	// Prompt is what the 视频服务 gets as "prompt": empty while the task is
	// "preparing", then the prompt a 语言模型 wrote (0.9.9, see clip_prepare.go);
	// NegativePrompt goes with it ("" on a task made before 0.9.9: videoBody then
	// takes the old constant).
	Prompt         string `json:"prompt"`
	NegativePrompt string `json:"negativePrompt,omitempty"`
	// The record of how the prompt was made: RewriteKey is clipRewriteKey of what
	// it was made from (the same key, the same prompt, so it can be used again),
	// RewriteVersion the version of the rewrite instruction (clipRewriteVersion),
	// RewriteConnection and RewriteModel the 语言模型 that wrote it (the name of the
	// connection as the customer sees it), RewriteReused that the prompt of an
	// earlier task with the same key was used and no model was asked.
	RewriteKey        string `json:"rewriteKey,omitempty"`
	RewriteVersion    string `json:"rewriteVersion,omitempty"`
	RewriteConnection string `json:"rewriteConnection,omitempty"`
	RewriteModel      string `json:"rewriteModel,omitempty"`
	RewriteReused     bool   `json:"rewriteReused,omitempty"`
	// PromptInput is what the prompt is to be made from, kept while the task is
	// "preparing" (the canvas may change meanwhile; the customer confirmed this).
	PromptInput *clipPromptInput `json:"promptInput,omitempty"`
	References  []string         `json:"references,omitempty"`
	Status      string           `json:"status"`
	// Attempt is 0 for the request itself and 1 or 2 for an automatic resend.
	Attempt  int    `json:"attempt"`
	ResendOf string `json:"resendOf,omitempty"`
	ResentAs string `json:"resentAs,omitempty"`
	// RemoteID is the provider's task id (given when the request was accepted).
	RemoteID     string  `json:"remoteID,omitempty"`
	Error        string  `json:"error,omitempty"`
	HTTPStatus   int     `json:"httpStatus,omitempty"`
	File         string  `json:"file,omitempty"`
	Bytes        int64   `json:"bytes,omitempty"`
	EstimateYuan float64 `json:"estimateYuan,omitempty"`
	CreatedAt    string  `json:"createdAt"`
	SubmittedAt  string  `json:"submittedAt,omitempty"`
	AcceptedAt   string  `json:"acceptedAt,omitempty"`
	FinishedAt   string  `json:"finishedAt,omitempty"`
	UpdatedAt    string  `json:"updatedAt"`
	NextPollAt   string  `json:"nextPollAt,omitempty"`
	// AutoDownloads counts the automatic downloads again; DownloadRetryAt is when the next is due.
	AutoDownloads   int    `json:"autoDownloads,omitempty"`
	DownloadRetryAt string `json:"downloadRetryAt,omitempty"`
	// NotBefore is when a resend may first be sent.
	NotBefore string `json:"notBefore,omitempty"`
	// Lost: the result is unknown (shown so), but the provider accepted the task,
	// so it is still asked about now and then; a clip that turns out finished is kept.
	Lost bool `json:"lost,omitempty"`
	// CheckErrors counts the checks in a row that could not be made or read, and
	// CheckProblem says why the last one failed (nothing is resent for these).
	CheckErrors  int    `json:"checkErrors,omitempty"`
	CheckProblem string `json:"checkProblem,omitempty"`
	LastCheckAt  string `json:"lastCheckAt,omitempty"`
	// Trial marks a clip queued during the trial so it counts against TrialVideoClips.
	Trial bool `json:"trial,omitempty"`
}

// activeVideo says whether a task is still being worked on (download_failed waits
// for the customer, so it is not).
func activeVideo(status string) bool {
	return status == "preparing" || status == "queued" || status == "submitting" || status == "polling" || status == "downloading"
}

// startedVideo is a task that counts against the limit of requests under way.
func startedVideo(status string) bool {
	return status == "submitting" || status == "polling" || status == "downloading"
}

// underWay is a task that counts against the limit: started, and not one that is
// only being asked about for a result nobody expects any more.
func underWay(t VideoTask) bool { return startedVideo(t.Status) && !t.Lost }

// clipFile is where the finished video of a task is kept.
func clipFile(id string) string { return videoDir + "/" + id + ".mp4" }

// clipFileOK says whether rel is the file a clip with this id is kept in.
func clipFileOK(rel, id string) bool { return validMediaID(id) && rel == clipFile(id) }

func (s *Service) wakeVideo() {
	select {
	case s.videoWake <- struct{}{}:
	default:
	}
}

// videoChanged tells the queue loop and the page that something changed.
func (s *Service) videoChanged() {
	s.wakeVideo()
	if s.emit != nil {
		s.emit()
	}
}

// waitVideo waits for the loop and the requests it started (the program closes).
func (s *Service) waitVideo() {
	if s.videoStarted {
		<-s.videoDone
	}
	s.videoWorkers.Wait()
}

// listVideoTasks reads the tasks of the given statuses (all when none are named).
func (s *Service) listVideoTasks(statuses ...string) ([]VideoTask, error) {
	query := `SELECT body FROM objects WHERE kind='video_task'`
	args := []any{}
	if len(statuses) > 0 {
		marks, a := placeholders(statuses)
		query += ` AND json_extract(body,'$.status') IN (` + marks + `)`
		args = a
	}
	rows, e := s.store.db.Query(query, args...)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []VideoTask{}
	for rows.Next() {
		var body string
		if e = rows.Scan(&body); e != nil {
			return nil, e
		}
		var t VideoTask
		if json.Unmarshal([]byte(body), &t) == nil {
			out = append(out, t)
		}
	}
	return out, rows.Err()
}

// videoUsesConnectionLocked says whether an unfinished request uses the connection.
func (s *Service) videoUsesConnectionLocked(id string) bool {
	tasks, e := s.listVideoTasks("preparing", "queued", "submitting", "polling", "downloading")
	if e != nil {
		return false
	}
	for _, t := range tasks {
		if t.ConnectionID == id {
			return true
		}
	}
	return false
}

// videoBusyLocked says whether any clip request is unfinished (the data folder
// cannot be moved or replaced meanwhile).
func (s *Service) videoBusyLocked() bool {
	tasks, e := s.listVideoTasks("preparing", "queued", "submitting", "polling", "downloading")
	if e != nil {
		return false
	}
	for _, t := range tasks {
		if !t.Lost {
			return true
		}
	}
	return false
}

// videoUnsentLocked counts the requests that would be lost if the program closed
// now: ones being prepared and queued ones (never sent) and ones being sent (the
// answer with the task id would not be seen). Accepted ones are asked about again
// after a restart.
func (s *Service) videoUnsentLocked() int {
	tasks, e := s.listVideoTasks("preparing", "queued", "submitting")
	if e != nil {
		return 0
	}
	return len(tasks)
}

// videoConnKeyLocked is the 视频服务 a task goes to, with its key.
func (s *Service) videoConnKeyLocked(id string) (Connection, string, error) {
	var c Connection
	if s.store.Get("connection", id, &c) != nil {
		return c, "", s.fail("video.err.serviceDeleted")
	}
	c = normalizeConnection(c)
	if c.Kind != kindVideo {
		return c, "", s.fail("video.err.serviceDeleted")
	}
	if s.hostedLocked() && c.Managed == "" {
		return c, "", s.fail("canvas.clips.hosted")
	}
	if s.trialLocked() && !mainLine(c) {
		return c, "", s.fail("license.trial.linesOnly")
	}
	key, e := s.key(c.Credential)
	if e != nil {
		return c, "", e
	}
	return c, key, nil
}

// ---- the loop --------------------------------------------------------------------------

// videoLoop starts what is due, once a tick or when woken: queued requests (up
// to the limit under way), looks at accepted requests, downloads.
func (s *Service) videoLoop() {
	defer close(s.videoDone)
	for {
		if s.ctx.Err() != nil {
			return
		}
		s.videoPass()
		select {
		case <-s.ctx.Done():
			return
		case <-s.videoWake:
		case <-time.After(videoTick):
		}
	}
}

func (s *Service) videoPass() {
	s.mu.Lock()
	if s.paused || s.ctx.Err() != nil {
		s.mu.Unlock()
		return
	}
	tasks, e := s.listVideoTasks("preparing", "queued", "submitting", "polling", "downloading")
	if e != nil {
		s.mu.Unlock()
		return
	}
	sort.Slice(tasks, func(i, j int) bool {
		if tasks[i].CreatedAt != tasks[j].CreatedAt {
			return tasks[i].CreatedAt < tasks[j].CreatedAt
		}
		return tasks[i].ID < tasks[j].ID
	})
	started, preparing := 0, 0
	for _, t := range tasks {
		// A task being prepared has its own limit: no money is at stake.
		if t.Status == "preparing" {
			if s.videoBusy[t.ID] {
				preparing++
			}
			continue
		}
		// A queued task a goroutine has just taken is under way too, though it is
		// not marked "submitting" yet.
		if underWay(t) || (s.videoBusy[t.ID] && !t.Lost) {
			started++
		}
	}
	now := time.Now()
	due := func(at string) bool {
		when, e := time.Parse(time.RFC3339Nano, at)
		return e != nil || !when.After(now)
	}
	type job struct {
		id  string
		run func(string)
	}
	var run []job
	for _, t := range tasks {
		if s.videoBusy[t.ID] {
			continue
		}
		switch t.Status {
		case "preparing":
			if preparing < maxClipPreparing {
				preparing++
				run = append(run, job{t.ID, s.clipPrepare})
			}
		case "queued":
			if started < maxVideoInflight && due(t.NotBefore) {
				started++
				run = append(run, job{t.ID, s.videoSubmit})
			}
		case "polling":
			if due(t.NextPollAt) {
				run = append(run, job{t.ID, s.videoPoll})
			}
		case "downloading":
			if due(t.DownloadRetryAt) {
				run = append(run, job{t.ID, s.videoDownload})
			}
		}
	}
	for _, j := range run {
		s.videoBusy[j.id] = true
		s.videoWorkers.Add(1)
		go func(j job) {
			defer func() {
				s.mu.Lock()
				delete(s.videoBusy, j.id)
				s.mu.Unlock()
				s.videoWorkers.Done()
				s.videoChanged()
			}()
			j.run(j.id)
		}(j)
	}
	s.mu.Unlock()
}

// updateVideo changes a task under the lock; f returns false for "no change".
func (s *Service) updateVideo(id string, f func(t *VideoTask) bool) (VideoTask, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var t VideoTask
	if s.store.Get("video_task", id, &t) != nil || !f(&t) {
		return t, false
	}
	t.UpdatedAt = Now()
	return t, s.store.Put("video_task", id, t) == nil
}

// videoFail ends a task as clearly failed: nothing was accepted, so nothing is
// billed and nothing is resent by itself.
func (s *Service) videoFail(id, reason string, status int) {
	t, ok := s.updateVideo(id, func(t *VideoTask) bool {
		if !activeVideo(t.Status) {
			return false
		}
		t.Status, t.Error, t.HTTPStatus, t.FinishedAt = "failed", reason, status, Now()
		return true
	})
	if ok {
		s.mu.Lock()
		_ = s.store.appendLog("error", "video", t.RequestID, s.msg("video.log.failed", "attempt", t.Attempt+1, "reason", reason))
		s.mu.Unlock()
	}
}

// requestHeldLocked says whether the shot card still holds the request: a request
// of a canvas or shot that was deleted meanwhile is never sent, and never sent
// again. The caller holds the lock.
func (s *Service) requestHeldLocked(t VideoTask) bool {
	c, e := s.loadCanvas(t.CanvasID)
	if e != nil {
		return false
	}
	for _, card := range c.Cards {
		if card.ID == t.CardID && card.Kind == cardShot && slices.Contains(card.ClipRequests, t.RequestID) {
			return true
		}
	}
	return false
}

// requestHasClipLocked says whether an earlier attempt of the request has its
// video (finished, on its way, or only waiting to be downloaded again).
func (s *Service) requestHasClipLocked(t VideoTask) bool {
	all, e := s.videoTasksOf([]string{t.RequestID})
	if e != nil {
		return false
	}
	for _, x := range all[t.RequestID] {
		if x.ID != t.ID && (x.Status == "succeeded" || x.Status == "downloading" || x.Status == "download_failed") {
			return true
		}
	}
	return false
}

// videoUnknownLocked records that the result of a task cannot be learned. Unless
// noResend is set, it has been resent twice already, or the shot is gone, a new
// task of the same request is queued for it, to be sent after videoResendWait
// (the customer is told it may be billed twice). A task the provider accepted is
// still asked about now and then (free): if it turns out finished, its clip is
// kept. A task that never got a task id is "unknown" for good. The caller holds
// the lock.
func (s *Service) videoUnknownLocked(t *VideoTask, reason string, noResend bool) {
	t.Error, t.UpdatedAt = reason, Now()
	if t.RemoteID != "" {
		t.Lost = true
		t.NextPollAt = time.Now().Add(videoLostPollEvery).UTC().Format(time.RFC3339Nano)
	} else {
		t.Status, t.FinishedAt = "unknown", Now()
	}
	if noResend || t.Attempt >= maxVideoResends || !s.requestHeldLocked(*t) {
		_ = s.store.Put("video_task", t.ID, *t)
		key := "video.log.unknownStop"
		if t.Attempt >= maxVideoResends {
			key = "video.log.unknownFinal"
		}
		if key == "video.log.unknownFinal" {
			_ = s.store.appendLog("warn", "video", t.RequestID, s.msg(key, "n", t.Attempt, "reason", reason))
		} else {
			_ = s.store.appendLog("warn", "video", t.RequestID, s.msg(key, "reason", reason))
		}
		return
	}
	if s.trialLocked() {
		// Persist t as unknown/Lost first so videoTrialCountLocked accounts for it.
		_ = s.store.Put("video_task", t.ID, *t)
		if s.videoTrialStopLocked() {
			t.Error = s.msg("video.err.trialResendStopped", "reason", reason)
			_ = s.store.Put("video_task", t.ID, *t)
			_ = s.store.appendLog("warn", "video", t.RequestID, s.msg("video.log.trialResendStopped", "reason", reason))
			return
		}
	}
	next := *t
	next.ID, next.Attempt, next.ResendOf, next.ResentAs = NewID(), t.Attempt+1, t.ID, ""
	next.RemoteID, next.Error, next.HTTPStatus, next.File, next.Bytes = "", "", 0, "", 0
	next.Status, next.CreatedAt, next.UpdatedAt = "queued", Now(), Now()
	next.NotBefore = time.Now().Add(videoResendWait).UTC().Format(time.RFC3339Nano)
	next.SubmittedAt, next.AcceptedAt, next.FinishedAt, next.NextPollAt = "", "", "", ""
	next.AutoDownloads, next.DownloadRetryAt = 0, ""
	next.Lost, next.CheckErrors, next.CheckProblem, next.LastCheckAt = false, 0, "", ""
	next.Trial = s.trialLocked()
	t.ResentAs = next.ID
	// The old task first: a task that says "resent" while the new one is missing
	// is harmless; two live tasks for one request would not be.
	_ = s.store.Put("video_task", t.ID, *t)
	_ = s.store.Put("video_task", next.ID, next)
	_ = s.store.appendLog("warn", "video", t.RequestID, s.msg("video.log.resend", "n", next.Attempt, "reason", reason))
}

// videoStopWatchingLocked ends a task the program has asked about for a day
// without learning anything: "unknown", and never sent again. The caller holds
// the lock.
func (s *Service) videoStopWatchingLocked(t *VideoTask, reason string) {
	t.Status, t.Lost, t.Error, t.FinishedAt, t.UpdatedAt = "unknown", false, reason, Now(), Now()
	_ = s.store.Put("video_task", t.ID, *t)
	_ = s.store.appendLog("warn", "video", t.RequestID, s.msg("video.log.unknownStop", "reason", reason))
}

// recoverVideoTasks runs when the program starts: a task that was being sent has
// no task id, so its result is unknown; a request that was only queued was never
// sent, and is not sent now (the customer asked for it in another session: it
// fails, free, and can be asked for again); the rest go on where they were
// (accepted tasks are asked about again, never sent again).
func (s *Service) recoverVideoTasks() error {
	tasks, e := s.listVideoTasks("preparing", "queued", "submitting", "download_failed", "polling")
	if e != nil {
		return e
	}
	for _, t := range tasks {
		switch {
		case t.Status == "preparing" || t.Status == "queued":
			t.Status, t.Error, t.FinishedAt, t.UpdatedAt, t.PromptInput = "failed", s.msg("video.err.notSentOnExit"), Now(), Now(), nil
			if e = s.store.Put("video_task", t.ID, t); e != nil {
				return e
			}
		case t.Status == "polling":
			// Asked for again at once, not at the time the closed program had set.
			t.NextPollAt, t.UpdatedAt = "", Now()
			if e = s.store.Put("video_task", t.ID, t); e != nil {
				return e
			}
		case t.Status == "submitting" && t.RemoteID == "":
			// The program stopped while it was sending: whether the provider took it is
			// not known, and it is not sent again by itself (that could be a second charge
			// after an update or a quit); the customer checks the provider's console.
			s.videoUnknownLocked(&t, s.msg("video.err.interrupted"), true)
			s.videoLedgerLocked(t, false, "interrupted")
		case t.Status == "download_failed" && t.RemoteID != "":
			// A recent result that could not be saved is fetched again (a free GET).
			if when, err := time.Parse(time.RFC3339Nano, t.UpdatedAt); err == nil && time.Since(when) < autoDownloadWindow {
				t.Status, t.Error, t.AutoDownloads, t.DownloadRetryAt, t.UpdatedAt = "downloading", "", 0, "", Now()
				if e = s.store.Put("video_task", t.ID, t); e != nil {
					return e
				}
			}
		}
	}
	return nil
}

// ---- sending ---------------------------------------------------------------------------

// videoRequest is one call to the provider.
func (s *Service) videoRequest(ctx context.Context, method, address, key string, body []byte) (int, []byte, error) {
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, e := http.NewRequestWithContext(ctx, method, address, reader)
	if e != nil {
		return 0, nil, e
	}
	req.Header.Set("Authorization", "Bearer "+key)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, e := s.provider.Client.Do(req)
	if e != nil {
		return 0, nil, e
	}
	defer resp.Body.Close()
	b, e := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	return resp.StatusCode, b, e
}

// notSent says whether an error of the POST proves that nothing was sent: the
// connection was never made (dial, proxy, DNS) or never got past the TLS
// handshake. Such a request cannot have been received, so it is a clear failure
// (nothing to charge, nothing to send again by itself), not an unknown result.
func notSent(err error) bool {
	if err == nil {
		return false
	}
	var op *net.OpError
	if errors.As(err, &op) && (op.Op == "dial" || op.Op == "proxyconnect") {
		return true
	}
	var dns *net.DNSError
	if errors.As(err, &dns) {
		return true
	}
	var unknownAuthority x509.UnknownAuthorityError
	var hostname x509.HostnameError
	var invalid x509.CertificateInvalidError
	var verify *tls.CertificateVerificationError
	var header tls.RecordHeaderError
	if errors.As(err, &unknownAuthority) || errors.As(err, &hostname) || errors.As(err, &invalid) || errors.As(err, &verify) || errors.As(err, &header) {
		return true
	}
	text := err.Error()
	return strings.Contains(text, "TLS handshake") || strings.Contains(text, "proxyconnect") || strings.Contains(text, "tls: failed to verify")
}

// bodyError is the message of a JSON answer that carries an "error" (a 2xx answer
// with an error and no task id is a refusal), or "".
func bodyError(b []byte, key, lang string) string {
	var r struct {
		Error json.RawMessage `json:"error"`
	}
	if json.Unmarshal(b, &r) != nil || len(r.Error) == 0 || string(r.Error) == "null" || string(r.Error) == "false" {
		return ""
	}
	if m := videoFailText(b, key, lang); m != "" {
		return m
	}
	return redactIn(lang, strings.Trim(string(r.Error), `"`), key)
}

// maybeAccepted says whether a refusal status leaves it open that the request was
// received after all: a gateway (502, 504, 520-524) may answer for a provider
// that took the request. These are still never sent again by themselves.
func maybeAccepted(status int) bool {
	return status == 502 || status == 504 || (status >= 520 && status <= 524)
}

type videoPostKind int

const (
	videoPostAccepted videoPostKind = iota
	videoPostUnbilledFail
	videoPostMaybeAcceptedFail
	videoPostUnknown
)

type videoPostOutcome struct {
	kind   videoPostKind
	reason string // localized error/unknown reason for videoSent
	detail string // redacted failure detail for failover logging
	note   string // short ledger note for unknown results
	remote string // provider task ID when accepted
}

// classifyVideoPost classifies the response to POST /videos once so failover
// eligibility (videoSubmit) and final task state handling (videoSent) share one
// source of truth.
func classifyVideoPost(s *Service, status int, resp []byte, key, lang string, err error) videoPostOutcome {
	redact := func(msg string) string {
		return redactIn(lang, msg, key)
	}
	errStr := func(e error) string {
		if s != nil {
			return s.errText(e)
		}
		return e.Error()
	}
	msg := func(k string, args ...any) string {
		if s != nil {
			return s.msg(k, args...)
		}
		return k
	}
	switch {
	case status >= 300:
		// Refused: the provider does not charge for 4xx and 5xx (its published rule);
		// a redirect was not accepted either. A gateway's 502, 504 or 520-524 may
		// have been answered for a provider that took the request: it is not sent
		// again by itself, and the customer is told to look at the provider's page.
		apiMsg := apiMessage(resp, key, lang)
		if maybeAccepted(status) {
			return videoPostOutcome{kind: videoPostMaybeAcceptedFail, reason: msg("video.err.refusedMaybe", "status", status, "error", apiMsg)}
		}
		detail := fmt.Sprintf("HTTP %d", status)
		if apiMsg != "" {
			detail += ": " + apiMsg
		}
		return videoPostOutcome{kind: videoPostUnbilledFail, reason: msg("video.err.refused", "status", status, "error", apiMsg), detail: detail}
	case err != nil && status == 0 && notSent(err):
		detail := redact(errStr(err))
		return videoPostOutcome{kind: videoPostUnbilledFail, reason: msg("video.err.notSent", "error", redact(err.Error())), detail: detail}
	case err != nil && status == 0:
		return videoPostOutcome{kind: videoPostUnknown, reason: msg("video.err.noReply", "error", redact(err.Error())), note: "no reply"}
	case remoteID(resp) == "":
		if m := bodyError(resp, key, lang); m != "" {
			// An error in the body of a 2xx answer is a refusal like any other.
			return videoPostOutcome{kind: videoPostUnbilledFail, reason: msg("video.err.refused", "status", status, "error", m), detail: m}
		}
		return videoPostOutcome{kind: videoPostUnknown, reason: msg("video.err.noTaskID"), note: "no task id"}
	default:
		return videoPostOutcome{kind: videoPostAccepted, remote: remoteID(resp)}
	}
}

func (s *Service) backupVideoLineLocked() (Connection, string, bool) {
	lines, e := List[Connection](s.store, "connection")
	if e != nil {
		return Connection{}, "", false
	}
	for _, raw := range lines {
		c := normalizeConnection(raw)
		if c.Kind != kindVideo || c.Managed != "video-2" {
			continue
		}
		key, e := s.key(c.Credential)
		if e != nil || key == "" {
			return Connection{}, "", false
		}
		return c, key, true
	}
	return Connection{}, "", false
}

// videoSubmit sends a queued task once. Before anything leaves the program the
// task is saved as "submitting"; what the provider answers decides the rest.
func (s *Service) videoSubmit(id string) {
	s.mu.Lock()
	var t VideoTask
	if s.store.Get("video_task", id, &t) != nil || t.Status != "queued" || s.paused {
		s.mu.Unlock()
		return
	}
	conn, key, e := s.videoConnKeyLocked(t.ConnectionID)
	root := s.store.Root
	resend := t.Attempt > 0 && e == nil
	paths := []string{}
	for _, assetID := range t.References {
		var a Asset
		if s.store.Get("asset", assetID, &a) != nil {
			e = s.fail("video.err.refsUnreadable")
			break
		}
		paths = append(paths, a.Path)
	}
	s.mu.Unlock()
	if e != nil {
		s.videoFail(id, s.redact(s.errText(e), key), 0)
		return
	}
	if resend && s.beforeResend(t, conn, key) != "send" {
		return
	}
	// The 参考图 are read and shrunk before the task is marked as sent: a picture
	// that cannot be read fails the request while nothing has been sent yet.
	refs := make([][]byte, 0, len(paths))
	for _, p := range paths {
		raw, err := readOwned(root, p)
		if err == nil {
			var small []byte
			if small, err = compressReference(raw); err == nil {
				refs = append(refs, small)
			}
		}
		if err != nil {
			s.videoFail(id, s.msg("video.err.refsUnreadable"), 0)
			return
		}
	}
	body, e := videoBody(t, refs)
	if e != nil {
		s.videoFail(id, s.redact(e.Error(), key), 0)
		return
	}
	// The moment of no return: after this the request may have been billed. A
	// request whose canvas or shot is gone (deleted while it waited) is not sent.
	s.mu.Lock()
	var cur VideoTask
	if s.store.Get("video_task", id, &cur) != nil || cur.Status != "queued" || s.paused {
		s.mu.Unlock()
		return
	}
	if !s.requestHeldLocked(cur) {
		cur.Status, cur.Error, cur.FinishedAt, cur.UpdatedAt = "failed", s.msg("video.err.cardGone"), Now(), Now()
		_ = s.store.Put("video_task", cur.ID, cur)
		_ = s.store.appendLog("warn", "video", cur.RequestID, s.msg("video.log.failed", "attempt", cur.Attempt+1, "reason", cur.Error))
		s.mu.Unlock()
		return
	}
	if cur.Attempt > 0 && s.requestHasClipLocked(cur) {
		cur.Status, cur.Error, cur.FinishedAt, cur.UpdatedAt = "failed", s.msg("video.err.notNeeded"), Now(), Now()
		_ = s.store.Put("video_task", cur.ID, cur)
		s.mu.Unlock()
		return
	}
	if s.videoTrialStopLocked() {
		cur.Status, cur.Error, cur.FinishedAt, cur.UpdatedAt = "failed", s.videoTrialStopReasonLocked(), Now(), Now()
		_ = s.store.Put("video_task", cur.ID, cur)
		_ = s.store.appendLog("warn", "video", cur.RequestID, s.msg("video.log.failed", "attempt", cur.Attempt+1, "reason", cur.Error))
		s.mu.Unlock()
		return
	}
	cur.Status, cur.SubmittedAt, cur.UpdatedAt = "submitting", Now(), Now()
	if s.store.Put("video_task", cur.ID, cur) != nil {
		s.mu.Unlock()
		return
	}
	_ = s.store.appendLog("info", "video", t.RequestID, s.msg("video.log.submit", "attempt", t.Attempt+1, "model", t.Model, "seconds", t.Seconds, "refs", len(refs), "size", len(body)/1024))
	s.mu.Unlock()
	s.videoChanged()
	ctx, cancel := context.WithTimeout(s.ctx, videoPostTimeout)
	status, resp, err := s.videoRequest(ctx, http.MethodPost, conn.BaseURL+"/videos", key, body)
	cancel()
	// Closing: an answer that came is still recorded (it carries the task id); with
	// none, the task stays "submitting" and is unknown when the program starts.
	if s.ctx.Err() != nil && err != nil {
		return
	}
	if out := classifyVideoPost(s, status, resp, key, s.Language(), err); s.ctx.Err() == nil && conn.Managed == "video-1" && out.kind == videoPostUnbilledFail {
		rawReason := out.detail
		s.mu.Lock()
		lang := s.Language()
		var latest VideoTask
		if s.hostedLocked() && s.lic.mode == "active" && s.store.Get("video_task", id, &latest) == nil && latest.Status == "submitting" {
			if backup, backupKey, ok := s.backupVideoLineLocked(); ok {
				reason := redactIn(lang, rawReason, backupKey)
				note := "failover video-1 -> video-2"
				if reason != "" {
					note += ": " + reason
				}
				attempt1 := latest
				attempt1.HTTPStatus = status
				s.videoLedgerLocked(attempt1, false, note)
				latest.ConnectionID = backup.ID
				latest.UpdatedAt = Now()
				if s.store.Put("video_task", latest.ID, latest) == nil {
					_ = s.store.appendLog("warn", "video", latest.RequestID, s.msg("video.log.failover", "from", conn.Managed, "to", backup.Managed, "reason", reason))
					s.mu.Unlock()
					ctx2, cancel2 := context.WithTimeout(s.ctx, videoPostTimeout)
					status2, resp2, err2 := s.videoRequest(ctx2, http.MethodPost, backup.BaseURL+"/videos", backupKey, body)
					cancel2()
					if s.ctx.Err() != nil && err2 != nil {
						return
					}
					s.videoSent(latest, backupKey, status2, resp2, err2)
					return
				}
			}
		}
		s.mu.Unlock()
	}
	s.videoSent(t, key, status, resp, err)
}

// remoteID reads the task id out of a provider answer.
func remoteID(b []byte) string {
	var r struct {
		ID      string `json:"id"`
		TaskID  string `json:"task_id"`
		VideoID string `json:"video_id"`
	}
	if json.Unmarshal(b, &r) != nil {
		return ""
	}
	for _, v := range []string{r.ID, r.TaskID, r.VideoID} {
		if v != "" {
			return v
		}
	}
	return ""
}

// videoSent records what the provider answered to a request.
func (s *Service) videoSent(t VideoTask, key string, status int, resp []byte, err error) {
	lang := s.Language()
	s.mu.Lock()
	defer s.mu.Unlock()
	var cur VideoTask
	if s.store.Get("video_task", t.ID, &cur) != nil || cur.Status != "submitting" {
		return
	}
	cur.HTTPStatus = status
	fail := func(reason string, accepted bool) {
		cur.Status, cur.FinishedAt, cur.Error = "failed", Now(), reason
		_ = s.store.appendLog("error", "video", cur.RequestID, s.msg("video.log.failed", "attempt", cur.Attempt+1, "reason", cur.Error))
		s.videoLedgerLocked(cur, accepted, reason)
	}
	out := classifyVideoPost(s, status, resp, key, lang, err)
	switch out.kind {
	case videoPostUnbilledFail, videoPostMaybeAcceptedFail:
		fail(out.reason, false)
	case videoPostUnknown:
		s.videoLedgerLocked(cur, false, out.note)
		s.videoUnknownLocked(&cur, out.reason, false)
		return
	case videoPostAccepted:
		cur.Status, cur.RemoteID, cur.AcceptedAt, cur.Error = "polling", out.remote, Now(), ""
		cur.NextPollAt = time.Now().Add(videoFirstPoll).UTC().Format(time.RFC3339Nano)
		cur.UpdatedAt = Now()
		_ = s.store.Put("video_task", cur.ID, cur)
		s.videoLedgerLocked(cur, true, "")
		_ = s.store.appendLog("info", "video", cur.RequestID, s.msg("video.log.accepted", "attempt", cur.Attempt+1, "status", status))
		return
	}
	cur.UpdatedAt = Now()
	_ = s.store.Put("video_task", cur.ID, cur)
}

// videoLedgerLocked adds a sent request, with its estimated cost, to
// videos/video-ledger.jsonl (kept in the data folder, for checking against the
// provider's own account page during the test phase). Requests the provider did
// not clearly accept are written too (accepted: false, with the note): they may
// still have been billed.
func (s *Service) videoLedgerLocked(t VideoTask, accepted bool, note string) {
	dir := filepath.Join(s.store.Root, videoDir)
	if os.MkdirAll(dir, 0700) != nil {
		return
	}
	f, e := os.OpenFile(filepath.Join(dir, "video-ledger.jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if e != nil {
		return
	}
	defer f.Close()
	line, _ := json.Marshal(map[string]any{"at": Now(), "request": t.RequestID, "task": t.ID, "attempt": t.Attempt, "canvas": t.CanvasID, "shot": t.CardID, "model": t.Model, "seconds": t.Seconds, "resolution": t.Resolution, "estimatedYuan": t.EstimateYuan, "accepted": accepted, "status": t.HTTPStatus, "note": note})
	fmt.Fprintln(f, string(line))
}

// ---- looking at an accepted request ---------------------------------------------------

// videoFailText is the reason a failed task states.
func videoFailText(b []byte, key, lang string) string {
	var r struct {
		Error      json.RawMessage `json:"error"`
		Message    string          `json:"message"`
		FailReason string          `json:"fail_reason"`
	}
	if json.Unmarshal(b, &r) == nil {
		var o struct {
			Message string `json:"message"`
		}
		var str string
		switch {
		case json.Unmarshal(r.Error, &o) == nil && o.Message != "":
			return redactIn(lang, o.Message, key)
		case json.Unmarshal(r.Error, &str) == nil && str != "":
			return redactIn(lang, str, key)
		case r.FailReason != "":
			return redactIn(lang, r.FailReason, key)
		case r.Message != "":
			return redactIn(lang, r.Message, key)
		}
	}
	return ""
}

// checkBackoff is the wait after the n-th failed check in a row: the usual
// interval, doubling up to videoCheckBackoffMax.
func checkBackoff(n int) time.Duration {
	wait := videoPollEvery
	for i := 1; i < n && wait < videoCheckBackoffMax; i++ {
		wait *= 2
	}
	return min(wait, videoCheckBackoffMax)
}

// videoCheckFailed records a check that could not be made or read (no network, a
// bad answer): nothing is learned from it, so nothing is resent. The program
// asks again later, with a growing wait, for up to a day.
func (s *Service) videoCheckFailed(id, problem string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var cur VideoTask
	if s.store.Get("video_task", id, &cur) != nil || cur.Status != "polling" {
		return
	}
	cur.CheckErrors++
	cur.CheckProblem, cur.LastCheckAt, cur.UpdatedAt = problem, Now(), Now()
	if accepted, _ := time.Parse(time.RFC3339Nano, cur.AcceptedAt); !accepted.IsZero() && time.Since(accepted) > videoWatchMax {
		s.videoStopWatchingLocked(&cur, s.msg("video.err.checkGaveUp", "hours", int(videoWatchMax/time.Hour), "reason", problem))
		return
	}
	wait := checkBackoff(cur.CheckErrors)
	if cur.Lost {
		wait = max(wait, videoLostPollEvery)
	}
	cur.NextPollAt = time.Now().Add(wait).UTC().Format(time.RFC3339Nano)
	_ = s.store.Put("video_task", cur.ID, cur)
	if cur.CheckErrors <= 3 || cur.CheckErrors%10 == 0 {
		_ = s.store.appendLog("warn", "video", cur.RequestID, s.msg("video.log.checkFailed", "attempt", cur.Attempt+1, "n", cur.CheckErrors, "seconds", int(wait.Seconds()), "reason", problem))
	}
}

// videoStillRunning handles a check that succeeded and said "not finished". Only
// this can make the result unknown by waiting: more than videoGiveUp since the
// request was accepted, and the provider says it is still not done.
func (s *Service) videoStillRunning(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var cur VideoTask
	if s.store.Get("video_task", id, &cur) != nil || cur.Status != "polling" {
		return
	}
	cur.CheckErrors, cur.CheckProblem, cur.LastCheckAt, cur.UpdatedAt = 0, "", Now(), Now()
	accepted, _ := time.Parse(time.RFC3339Nano, cur.AcceptedAt)
	since := time.Since(accepted)
	switch {
	case accepted.IsZero():
	case since > videoWatchMax:
		s.videoStopWatchingLocked(&cur, s.msg("video.err.watchEnded", "hours", int(videoWatchMax/time.Hour)))
		return
	case since > videoGiveUp && !cur.Lost:
		s.videoUnknownLocked(&cur, s.msg("video.err.tooLong", "minutes", int(videoGiveUp/time.Minute)), false)
		return
	}
	every := videoPollEvery
	if cur.Lost {
		every = videoLostPollEvery
	}
	cur.NextPollAt = time.Now().Add(every).UTC().Format(time.RFC3339Nano)
	_ = s.store.Put("video_task", cur.ID, cur)
}

// cancelQueuedSiblingsLocked fails the resends of a request that were not sent
// yet: the request has a clip (or a finished video on its way), so another paid
// try is not needed. The caller holds the lock.
func (s *Service) cancelQueuedSiblingsLocked(t VideoTask) {
	siblings, e := s.videoTasksOf([]string{t.RequestID})
	if e != nil {
		return
	}
	for _, x := range siblings[t.RequestID] {
		if x.ID != t.ID && x.Status == "queued" {
			x.Status, x.Error, x.FinishedAt, x.UpdatedAt = "failed", s.msg("video.err.notNeeded"), Now(), Now()
			_ = s.store.Put("video_task", x.ID, x)
		}
	}
}

// videoCompleted records that the provider says a task is finished: it goes to
// downloading, and in the same step the resends that were not sent yet are
// cancelled (a slow or failing download must not let a second paid try go out).
func (s *Service) videoCompleted(id string) bool {
	t, ok := s.updateVideo(id, func(cur *VideoTask) bool {
		if cur.Status != "polling" {
			return false
		}
		cur.Status, cur.NextPollAt, cur.DownloadRetryAt, cur.Error = "downloading", "", "", ""
		cur.Lost, cur.CheckErrors, cur.CheckProblem = false, 0, ""
		s.cancelQueuedSiblingsLocked(*cur)
		return true
	})
	if ok {
		s.mu.Lock()
		_ = s.store.appendLog("info", "video", t.RequestID, s.msg("video.log.completed", "attempt", t.Attempt+1))
		s.mu.Unlock()
		s.videoChanged()
	}
	return ok
}

// beforeResend looks at the earlier attempts of a request once more, for free,
// right before a resend would go out: if one of them has finished (or its video
// is on its way) the resend is not needed ("skip"); if an earlier attempt cannot
// be asked about now, the resend waits ("defer") rather than go out blind. After
// a few deferrals it goes anyway. Otherwise "send".
func (s *Service) beforeResend(t VideoTask, conn Connection, key string) string {
	s.mu.Lock()
	all, e := s.videoTasksOf([]string{t.RequestID})
	s.mu.Unlock()
	if e != nil {
		return "send"
	}
	for _, x := range all[t.RequestID] {
		if x.Attempt >= t.Attempt {
			continue
		}
		switch x.Status {
		case "succeeded", "downloading", "download_failed":
			s.videoFail(t.ID, s.msg("video.err.notNeeded"), 0)
			return "skip"
		case "polling":
			ctx, cancel := context.WithTimeout(s.ctx, time.Minute)
			status, resp, err := s.videoRequest(ctx, http.MethodGet, conn.BaseURL+"/videos/"+url.PathEscape(x.RemoteID), key, nil)
			cancel()
			if s.ctx.Err() != nil {
				return "skip"
			}
			var r struct {
				Status string `json:"status"`
			}
			switch {
			case err != nil || status < 200 || status >= 300 || json.Unmarshal(resp, &r) != nil:
				if status == 404 {
					s.videoFail(x.ID, s.msg("video.err.taskGone"), status)
					continue
				}
				if t.CheckErrors >= 5 {
					continue
				}
				s.updateVideo(t.ID, func(cur *VideoTask) bool {
					if cur.Status != "queued" {
						return false
					}
					cur.CheckErrors++
					cur.NotBefore = time.Now().Add(checkBackoff(cur.CheckErrors)).UTC().Format(time.RFC3339Nano)
					return true
				})
				return "defer"
			case asyncState(r.Status) == "done":
				s.videoCompleted(x.ID) // also cancels this resend
				return "skip"
			case asyncState(r.Status) == "failed":
				s.videoFail(x.ID, s.msg("video.err.failedRemote"), status)
			}
		}
	}
	return "send"
}

// videoPoll asks for an accepted task once.
func (s *Service) videoPoll(id string) {
	s.mu.Lock()
	var t VideoTask
	if s.store.Get("video_task", id, &t) != nil || t.Status != "polling" || s.paused {
		s.mu.Unlock()
		return
	}
	conn, key, e := s.videoConnKeyLocked(t.ConnectionID)
	s.mu.Unlock()
	lang := s.Language()
	var status int
	var resp []byte
	if e == nil {
		ctx, cancel := context.WithTimeout(s.ctx, time.Minute)
		status, resp, e = s.videoRequest(ctx, http.MethodGet, conn.BaseURL+"/videos/"+url.PathEscape(t.RemoteID), key, nil)
		cancel()
		if s.ctx.Err() != nil {
			return
		}
	}
	state, problem := "running", ""
	switch {
	case e != nil:
		problem = s.redact(s.errText(e), key)
	case status == 404:
		s.videoFail(id, s.msg("video.err.taskGone"), status)
		return
	case status < 200 || status >= 300:
		problem = fmt.Sprintf("HTTP %d", status)
	default:
		var r struct {
			Status string `json:"status"`
		}
		if json.Unmarshal(resp, &r) != nil {
			problem = s.msg("video.err.pollNotJSON")
		} else {
			state = asyncState(r.Status)
		}
	}
	switch {
	case problem != "":
		s.videoCheckFailed(id, problem)
	case state == "done":
		if s.videoCompleted(id) {
			s.videoDownload(id)
		}
	case state == "failed":
		reason := videoFailText(resp, key, lang)
		if reason == "" {
			reason = s.msg("video.err.failedRemote")
		}
		s.videoFail(id, reason, status)
	default:
		s.videoStillRunning(id)
	}
}

// ---- downloading -----------------------------------------------------------------------

// videoDownload fetches the finished video of a task (a free GET): it never
// generates again. A failed download is tried again after 30 seconds, 2 minutes
// and 5 minutes; after that the customer can ask again.
func (s *Service) videoDownload(id string) {
	s.mu.Lock()
	var t VideoTask
	if s.store.Get("video_task", id, &t) != nil || t.Status != "downloading" || s.paused {
		s.mu.Unlock()
		return
	}
	conn, key, e := s.videoConnKeyLocked(t.ConnectionID)
	root, epoch := s.store.Root, s.media.epoch.Load()
	s.mu.Unlock()
	if e != nil {
		s.videoDownloadFailed(id, s.redact(s.errText(e), key), false)
		return
	}
	data, retryable, e := s.fetchClip(conn.BaseURL+"/videos/"+url.PathEscape(t.RemoteID)+"/content", key)
	if s.ctx.Err() != nil {
		return
	}
	if e != nil {
		s.videoDownloadFailed(id, s.redact(s.errText(e), key), retryable)
		return
	}
	// The file is written while the data folder cannot be swapped under it.
	m := &s.media
	m.fs.RLock()
	if m.epoch.Load() != epoch {
		m.fs.RUnlock()
		return // the folder was moved or restored meanwhile: the next pass starts over
	}
	path, e := owned(root, clipFile(id))
	if e == nil {
		if e = os.MkdirAll(filepath.Dir(path), 0700); e == nil {
			e = atomicWrite(path, data)
		}
	}
	m.fs.RUnlock()
	if e != nil {
		s.videoDownloadFailed(id, s.redact(e.Error(), key), false)
		return
	}
	done, ok := s.updateVideo(id, func(cur *VideoTask) bool {
		if cur.Status != "downloading" {
			return false
		}
		cur.Status, cur.File, cur.Bytes, cur.FinishedAt, cur.Error, cur.DownloadRetryAt = "succeeded", clipFile(id), int64(len(data)), Now(), "", ""
		return true
	})
	if ok {
		s.mu.Lock()
		_ = s.store.appendLog("info", "video", done.RequestID, s.msg("video.log.downloaded", "attempt", done.Attempt+1, "kb", len(data)/1024))
		s.mu.Unlock()
	}
}

// fetchClip downloads the video; retryable says whether another try can help.
func (s *Service) fetchClip(address, key string) ([]byte, bool, error) {
	client := imageDownloadClient()
	defer client.CloseIdleConnections()
	ctx, cancel := context.WithTimeout(s.ctx, imageDownloadTimeout)
	defer cancel()
	req, e := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if e != nil {
		return nil, false, e
	}
	req.Header.Set("Authorization", "Bearer "+key)
	resp, e := client.Do(req)
	if e != nil {
		return nil, true, s.fail("video.err.downloadConnect")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		retry := resp.StatusCode == 408 || resp.StatusCode == 429 || resp.StatusCode >= 500
		return nil, retry, s.fail("video.err.downloadStatus", "status", resp.StatusCode)
	}
	if resp.ContentLength > maxClipBytes {
		return nil, false, s.fail("video.err.downloadLarge")
	}
	b, e := io.ReadAll(io.LimitReader(resp.Body, maxClipBytes+1))
	switch {
	case len(b) > maxClipBytes:
		return nil, false, s.fail("video.err.downloadLarge")
	case e != nil:
		return nil, true, s.fail("video.err.downloadCut", "bytes", len(b))
	case !looksLikeMP4(b):
		return nil, false, s.fail("video.err.notVideo")
	}
	return b, false, nil
}

// looksLikeMP4 recognises an MP4 (or QuickTime) file by its "ftyp" box.
func looksLikeMP4(b []byte) bool {
	return len(b) > 1000 && bytes.Equal(b[4:8], []byte("ftyp"))
}

func (s *Service) videoDownloadFailed(id, reason string, retryable bool) {
	t, ok := s.updateVideo(id, func(cur *VideoTask) bool {
		if cur.Status != "downloading" {
			return false
		}
		cur.Error = reason
		if retryable && cur.AutoDownloads < len(autoDownloadDelays) {
			wait := autoDownloadDelays[cur.AutoDownloads]
			cur.AutoDownloads++
			cur.DownloadRetryAt = time.Now().Add(wait).UTC().Format(time.RFC3339Nano)
		} else {
			cur.Status, cur.DownloadRetryAt = "download_failed", ""
		}
		return true
	})
	if ok {
		s.mu.Lock()
		_ = s.store.appendLog("warn", "video", t.RequestID, s.msg("video.log.downloadFailed", "attempt", t.Attempt+1, "reason", reason))
		s.mu.Unlock()
	}
}

// RetryClipDownload asks again for the video of a request whose download failed
// (free: the video is already made).
func (s *Service) RetryClipDownload(requestID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tasks, e := s.videoTasksOf([]string{requestID})
	if e != nil {
		return e
	}
	var t VideoTask
	ok := false
	for _, x := range tasks[requestID] {
		if x.Status == "download_failed" && (!ok || x.Attempt > t.Attempt) {
			t, ok = x, true
		}
	}
	if !ok {
		return s.fail("canvas.clips.nothingToDownload")
	}
	t.Status, t.Error, t.AutoDownloads, t.DownloadRetryAt, t.UpdatedAt = "downloading", "", 0, "", Now()
	if e = s.store.Put("video_task", t.ID, t); e != nil {
		return e
	}
	s.videoChanged()
	return nil
}
