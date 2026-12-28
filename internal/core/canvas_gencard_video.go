package core

// 视频卡片 (0.9.18): one video from a prompt and what is linked into the card.
// The page asks for a plan (free: it only reads the saved canvas), the person
// confirms, the page writes a new request id on the card, saves, and only then
// asks GenerateCardClip. The request is a VideoTask like a shot's clip: the same
// queue, resends of unknown results, downloads and CanvasClipStates
// (video_run.go, canvas_clips.go). The prompt is sent as the person wrote it
// (genSentText), so no 语言模型 is needed.

import (
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// cardClipSeconds is the length of a card that does not say.
const cardClipSeconds = 5

// CardClipPlan is what making a card's video would do, for the composer and the
// confirmation. Blocked says why it cannot be asked for (and then there is no
// Token). Token must come back with the request.
type CardClipPlan struct {
	Line    CanvasVideoLine `json:"line"`
	Seconds int             `json:"seconds"`
	Ratio   string          `json:"ratio"`
	// Refs are the pictures that go along, in the order of the links (参考 1, 2, …).
	Refs []string `json:"refs"`
	// Texts is how many linked 文字稿 go into the prompt.
	Texts int `json:"texts"`
	// EstimateYuan is Seconds times the price per second (0 when the line has no price).
	EstimateYuan float64 `json:"estimateYuan"`
	Priced       bool    `json:"priced"`
	// Resends is how many times a request whose result is unknown is sent again by itself.
	Resends int `json:"resends"`
	// Trial says the video counts against the trial, TrialLeft how many are left.
	Trial     bool   `json:"trial"`
	TrialLeft int    `json:"trialLeft"`
	Blocked   string `json:"blocked"`
	Token     string `json:"token"`
	// Repeat: the card's newest request was made of exactly this.
	Repeat bool `json:"repeat"`
}

// cardClipJob is everything of the canvas that goes into a card's request.
type cardClipJob struct {
	cardID  string
	seconds int
	ratio   string
	prompt  string
	// negative follows the words the person put in quotation marks in the card's
	// own prompt, which are to be drawn on screen (clip_rewrite.go).
	negative string
	refs     []string
	texts    int
}

func (c Canvas) videoCard(cardID string) (CanvasCard, bool) {
	for _, card := range c.Cards {
		if card.ID == cardID && card.Kind == cardVideoGen {
			return card, true
		}
	}
	return CanvasCard{}, false
}

// cardClipJobLocked works out the request of a card from the saved canvas. The
// same function makes the plan and the request.
func (s *Service) cardClipJobLocked(c Canvas, card CanvasCard) (cardClipJob, error) {
	job := cardClipJob{cardID: card.ID, seconds: card.Seconds, ratio: card.Ratio, refs: []string{}}
	if job.seconds == 0 {
		job.seconds = cardClipSeconds
	}
	if job.ratio == "" {
		job.ratio = c.Ratio
	}
	pictures, texts := c.genInputs(card.ID)
	job.texts = len(texts)
	for _, from := range texts {
		if strings.TrimSpace(from.Text) == "" {
			return job, s.fail("genVideo.err.emptyRef")
		}
	}
	for _, from := range pictures {
		asset := from.picture()
		if asset == "" {
			return job, s.fail("genVideo.err.emptyRef")
		}
		var a Asset
		if s.store.Get("asset", asset, &a) != nil {
			return job, s.fail("genVideo.err.refs")
		}
		job.refs = append(job.refs, asset)
	}
	job.prompt = s.genSentText(c, card)
	if strings.TrimSpace(job.prompt) == "" {
		return job, s.fail("genVideo.err.empty")
	}
	job.negative = clipNegativePromptFor(clipQuotedText(card.Prompt))
	return job, nil
}

// cardClipToken says what a plan consisted of: a request that follows must still
// be exactly this, so what the person confirmed is what is sent.
func cardClipToken(line CanvasVideoLine, job cardClipJob) string {
	h := fnv.New64a()
	fmt.Fprintf(h, "%s|%s|%s|%v|%v\x00", line.ConnectionID, line.Model, line.Resolution, line.Priced, line.PerSecond)
	fmt.Fprintf(h, "%s|%d|%s|%s\x00%q\x00%s", job.cardID, job.seconds, job.ratio, strings.Join(job.refs, ","), job.prompt, job.negative)
	return fmt.Sprintf("%016x", h.Sum64())
}

// PlanCardClip says what making the video of a card will do. It reads the saved
// canvas (the page saves first), sends nothing and costs nothing.
func (s *Service) PlanCardClip(canvasID, cardID string) (CardClipPlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	plan := CardClipPlan{Refs: []string{}, Resends: maxVideoResends}
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return plan, e
	}
	card, ok := c.videoCard(cardID)
	if !ok {
		plan.Blocked = s.msg("genVideo.err.gone")
		return plan, nil
	}
	line := s.videoLineLocked(c)
	plan.Line, plan.Priced = line, line.Priced
	job, jobErr := s.cardClipJobLocked(c, card)
	plan.Seconds, plan.Ratio, plan.Refs, plan.Texts = job.seconds, job.ratio, job.refs, job.texts
	if line.Priced {
		plan.EstimateYuan = roundYuan(float64(job.seconds) * line.PerSecond)
	}
	if e = s.clipBlockLocked(line); e == nil {
		e = jobErr
	}
	if e == nil {
		e = s.ensureCanGenerateVideoLocked(1, line.ConnectionID)
	}
	if e != nil {
		plan.Blocked = s.errText(e)
		return plan, nil
	}
	if s.trialLocked() {
		plan.Trial, plan.TrialLeft = true, s.licenseStatusLocked().VideoTrialRemaining
	}
	plan.Token = cardClipToken(line, job)
	plan.Repeat, e = s.repeatLocked(cardClipRecords, c.ID, card.ID, plan.Token)
	return plan, e
}

// GenerateCardClip queues the video of a card from the canvas as saved. The
// request id must be on the card already and the plan must be the one the person
// confirmed (token). A request id is never queued twice. Nothing is sent from
// here: the video queue sends.
func (s *Service) GenerateCardClip(canvasID, cardID, requestID, token string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return e
	}
	card, ok := c.videoCard(cardID)
	if !ok {
		return s.fail("genVideo.err.gone")
	}
	if !validCanvasID(requestID) || !slices.Contains(card.ClipRequests, requestID) {
		return s.fail("genVideo.err.notRecorded")
	}
	var existing VideoTask
	if s.store.Get("video_task", requestID, &existing) == nil {
		if existing.CardID != card.ID || existing.CanvasID != c.ID {
			return s.fail("genVideo.err.notRecorded")
		}
		return nil
	}
	line := s.videoLineLocked(c)
	if e = s.clipBlockLocked(line); e != nil {
		return e
	}
	job, e := s.cardClipJobLocked(c, card)
	if e != nil {
		return e
	}
	if cardClipToken(line, job) != token {
		return s.fail("genVideo.err.changed")
	}
	if e = s.ensureCanGenerateVideoLocked(1, line.ConnectionID); e != nil {
		return e
	}
	t := VideoTask{
		ID: requestID, RequestID: requestID, CanvasID: c.ID, CardID: card.ID,
		ConnectionID: line.ConnectionID, Model: line.Model, Resolution: line.Resolution, Ratio: job.ratio,
		Seconds: job.seconds, References: job.refs, Status: "queued", PlanToken: token,
		clipPromptRecord: clipPromptRecord{Prompt: job.prompt, NegativePrompt: job.negative},
		CreatedAt:        Now(), UpdatedAt: Now(), Trial: s.trialLocked(),
	}
	if line.Priced {
		t.EstimateYuan = roundYuan(float64(job.seconds) * line.PerSecond)
	}
	s.noteCanvasWorkLocked()
	if e = s.store.Put("video_task", t.ID, t); e != nil {
		return errors.New(s.errText(e))
	}
	_ = s.store.appendLog("info", "video", t.RequestID, s.msg("video.log.queued", "seconds", t.Seconds, "model", t.Model, "resolution", t.Resolution))
	_ = s.store.Put("preferences", videoLastPref, map[string]string{"connectionID": line.ConnectionID})
	s.videoChanged()
	return nil
}

// ExportClipToPath copies a finished video to the place the person chose
// (保存到电脑 of a 视频卡片).
func (s *Service) ExportClipToPath(clipID, dest string) error {
	if strings.TrimSpace(dest) == "" {
		return s.fail("genVideo.export.noPath")
	}
	if !strings.EqualFold(filepath.Ext(dest), ".mp4") {
		dest += ".mp4"
	}
	s.mu.Lock()
	var t VideoTask
	e := s.store.Get("video_task", clipID, &t)
	root := s.store.Root
	s.mu.Unlock()
	if e != nil || t.Status != "succeeded" || !clipFileOK(t.File, clipID) {
		return s.fail("genVideo.export.notReady")
	}
	s.media.fs.RLock()
	defer s.media.fs.RUnlock()
	src, e := owned(root, t.File)
	if e != nil {
		return s.fail("genVideo.export.notReady")
	}
	in, e := os.Open(src)
	if e != nil {
		return s.fail("genVideo.export.notReady")
	}
	defer in.Close()
	tmp, e := os.CreateTemp(filepath.Dir(dest), ".clip-*")
	if e != nil {
		return s.fail("genVideo.export.write", "error", e)
	}
	name := tmp.Name()
	defer os.Remove(name)
	if _, e = io.Copy(tmp, in); e == nil {
		e = tmp.Sync()
	}
	if closeErr := tmp.Close(); e == nil {
		e = closeErr
	}
	if e != nil {
		return s.fail("genVideo.export.write", "error", e)
	}
	// An existing file of that name was confirmed by the save dialog.
	_ = os.Remove(dest)
	if e = os.Rename(name, dest); e != nil {
		return s.fail("genVideo.export.write", "error", e)
	}
	return nil
}
