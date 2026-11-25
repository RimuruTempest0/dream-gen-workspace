package core

// The video queue (0.9.2). A clip request is stored as a "video_task" object and
// goes through: queued (written, not sent), submitting (the POST is under way),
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
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// VideoTask is one request to the 视频服务 and what became of it.
type VideoTask struct {
	ID string `json:"id"`
	// RequestID is the request the shot card knows (the id of the first task).
	RequestID    string   `json:"requestID"`
	CanvasID     string   `json:"canvasID"`
	CardID       string   `json:"cardID"`
	ConnectionID string   `json:"connectionID"`
	Model        string   `json:"model"`
	Resolution   string   `json:"resolution"`
	Ratio        string   `json:"ratio"`
	Seconds      int      `json:"seconds"`
	Prompt       string   `json:"prompt"`
	References   []string `json:"references,omitempty"`
	Status       string   `json:"status"`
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
}

// activeVideo says whether a task is still being worked on (download_failed waits
// for the customer, so it is not).
func activeVideo(status string) bool {
	return status == "queued" || status == "submitting" || status == "polling" || status == "downloading"
}

// startedVideo is a task that counts against the limit of requests under way.
func startedVideo(status string) bool {
	return status == "submitting" || status == "polling" || status == "downloading"
}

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
	tasks, e := s.listVideoTasks("queued", "submitting", "polling", "downloading")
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
	tasks, e := s.listVideoTasks("queued", "submitting", "polling", "downloading")
	return e == nil && len(tasks) > 0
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
	tasks, e := s.listVideoTasks("queued", "submitting", "polling", "downloading")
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
	started := 0
	for _, t := range tasks {
		// A queued task a goroutine has just taken is under way too, though it is
		// not marked "submitting" yet.
		if startedVideo(t.Status) || s.videoBusy[t.ID] {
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
		case "queued":
			if started < maxVideoInflight {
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

// videoUnknownLocked ends a task whose result cannot be learned. Unless it has
// been resent twice already, a new task of the same request is queued for it
// (the customer is told it may be billed twice). The caller holds the lock.
func (s *Service) videoUnknownLocked(t *VideoTask, reason string) {
	t.Status, t.Error, t.FinishedAt, t.UpdatedAt = "unknown", reason, Now(), Now()
	if t.Attempt >= maxVideoResends {
		_ = s.store.Put("video_task", t.ID, *t)
		_ = s.store.appendLog("warn", "video", t.RequestID, s.msg("video.log.unknownFinal", "n", maxVideoResends, "reason", reason))
		return
	}
	next := *t
	next.ID, next.Attempt, next.ResendOf, next.ResentAs = NewID(), t.Attempt+1, t.ID, ""
	next.RemoteID, next.Error, next.HTTPStatus, next.File, next.Bytes = "", "", 0, "", 0
	next.Status, next.CreatedAt, next.UpdatedAt = "queued", Now(), Now()
	next.SubmittedAt, next.AcceptedAt, next.FinishedAt, next.NextPollAt = "", "", "", ""
	next.AutoDownloads, next.DownloadRetryAt = 0, ""
	t.ResentAs = next.ID
	// The old task first: a task that says "resent" while the new one is missing
	// is harmless; two live tasks for one request would not be.
	_ = s.store.Put("video_task", t.ID, *t)
	_ = s.store.Put("video_task", next.ID, next)
	_ = s.store.appendLog("warn", "video", t.RequestID, s.msg("video.log.resend", "n", next.Attempt, "reason", reason))
}

// recoverVideoTasks runs when the program starts: a task that was being sent has
// no task id, so its result is unknown; the rest go on where they were (accepted
// tasks are polled again, never sent again).
func (s *Service) recoverVideoTasks() error {
	tasks, e := s.listVideoTasks("submitting", "download_failed", "polling")
	if e != nil {
		return e
	}
	for _, t := range tasks {
		switch {
		case t.Status == "polling":
			// Asked for again at once, not at the time the closed program had set.
			t.NextPollAt, t.UpdatedAt = "", Now()
			if e = s.store.Put("video_task", t.ID, t); e != nil {
				return e
			}
		case t.Status == "submitting" && t.RemoteID == "":
			s.videoUnknownLocked(&t, s.msg("video.err.interrupted"))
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
	// The moment of no return: after this the request may have been billed.
	_, ok := s.updateVideo(id, func(cur *VideoTask) bool {
		if cur.Status != "queued" || s.paused {
			return false
		}
		cur.Status, cur.SubmittedAt = "submitting", Now()
		return true
	})
	if !ok {
		return
	}
	s.mu.Lock()
	_ = s.store.appendLog("info", "video", t.RequestID, s.msg("video.log.submit", "attempt", t.Attempt+1, "model", t.Model, "seconds", t.Seconds, "refs", len(refs), "size", len(body)/1024))
	s.mu.Unlock()
	s.videoChanged()
	ctx, cancel := context.WithTimeout(s.ctx, videoPostTimeout)
	status, resp, err := s.videoRequest(ctx, http.MethodPost, conn.BaseURL+"/videos", key, body)
	cancel()
	if s.ctx.Err() != nil {
		return // closing: the task stays "submitting" and is unknown when the program starts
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
	switch {
	case status >= 300:
		// Refused: the provider does not charge for 4xx and 5xx (its published rule);
		// a redirect was not accepted either.
		cur.Status, cur.FinishedAt = "failed", Now()
		cur.Error = s.msg("video.err.refused", "status", status, "error", apiMessage(resp, key, lang))
		_ = s.store.appendLog("error", "video", cur.RequestID, s.msg("video.log.failed", "attempt", cur.Attempt+1, "reason", cur.Error))
	case err != nil && status == 0:
		s.videoUnknownLocked(&cur, s.msg("video.err.noReply", "error", s.redact(err.Error(), key)))
	case remoteID(resp) == "":
		s.videoUnknownLocked(&cur, s.msg("video.err.noTaskID"))
	default:
		cur.Status, cur.RemoteID, cur.AcceptedAt, cur.Error = "polling", remoteID(resp), Now(), ""
		cur.NextPollAt = time.Now().Add(videoFirstPoll).UTC().Format(time.RFC3339Nano)
		cur.UpdatedAt = Now()
		_ = s.store.Put("video_task", cur.ID, cur)
		s.videoLedgerLocked(cur)
		_ = s.store.appendLog("info", "video", cur.RequestID, s.msg("video.log.accepted", "attempt", cur.Attempt+1, "status", status))
		return
	}
	cur.UpdatedAt = Now()
	_ = s.store.Put("video_task", cur.ID, cur)
}

// videoLedgerLocked adds an accepted request, with its estimated cost, to
// videos/video-ledger.jsonl (kept in the data folder, for checking against the
// provider's own account page during the test phase).
func (s *Service) videoLedgerLocked(t VideoTask) {
	dir := filepath.Join(s.store.Root, videoDir)
	if os.MkdirAll(dir, 0700) != nil {
		return
	}
	f, e := os.OpenFile(filepath.Join(dir, "video-ledger.jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if e != nil {
		return
	}
	defer f.Close()
	line, _ := json.Marshal(map[string]any{"at": Now(), "request": t.RequestID, "task": t.ID, "attempt": t.Attempt, "canvas": t.CanvasID, "shot": t.CardID, "model": t.Model, "seconds": t.Seconds, "resolution": t.Resolution, "estimatedYuan": t.EstimateYuan})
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
	case problem == "" && state == "done":
		_, ok := s.updateVideo(id, func(cur *VideoTask) bool {
			if cur.Status != "polling" {
				return false
			}
			cur.Status, cur.NextPollAt, cur.DownloadRetryAt, cur.Error = "downloading", "", "", ""
			return true
		})
		if ok {
			s.mu.Lock()
			_ = s.store.appendLog("info", "video", t.RequestID, s.msg("video.log.completed", "attempt", t.Attempt+1))
			s.mu.Unlock()
			s.videoDownload(id)
		}
	case problem == "" && state == "failed":
		reason := videoFailText(resp, key, lang)
		if reason == "" {
			reason = s.msg("video.err.failedRemote")
		}
		s.videoFail(id, reason, status)
	default:
		accepted, _ := time.Parse(time.RFC3339Nano, t.AcceptedAt)
		if !accepted.IsZero() && time.Since(accepted) > videoGiveUp {
			s.mu.Lock()
			var cur VideoTask
			if s.store.Get("video_task", id, &cur) == nil && cur.Status == "polling" {
				s.videoUnknownLocked(&cur, s.msg("video.err.tooLong", "minutes", int(videoGiveUp/time.Minute)))
			}
			s.mu.Unlock()
			return
		}
		s.updateVideo(id, func(cur *VideoTask) bool {
			if cur.Status != "polling" {
				return false
			}
			cur.NextPollAt = time.Now().Add(videoPollEvery).UTC().Format(time.RFC3339Nano)
			return true
		})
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
	t, ok := latestVideoTask(tasks[requestID])
	if !ok || t.Status != "download_failed" {
		return s.fail("canvas.clips.nothingToDownload")
	}
	t.Status, t.Error, t.AutoDownloads, t.DownloadRetryAt, t.UpdatedAt = "downloading", "", 0, "", Now()
	if e = s.store.Put("video_task", t.ID, t); e != nil {
		return e
	}
	s.videoChanged()
	return nil
}
