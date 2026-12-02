package core

// Preparing the prompt of a clip (0.9.9). After the customer confirmed, a clip
// request is first a task that is "preparing": a 语言模型 writes its prompt from
// the 画面说明, the 人物与画风, the 旁白 and the 参考图 (clip_rewrite.go). A prompt
// that passes the checks is stored on the task, which becomes "queued" and goes
// on in the video queue as before; a prompt that cannot be had fails the task
// like a request that was never sent (nothing is billed, nothing counts against
// the trial). No money is at stake while a task is preparing, so up to
// maxClipPreparing are prepared at a time, apart from the limit of requests under
// way. The same input (the same rewrite key) uses the prompt that was written for
// it before and asks no model.

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

const (
	// maxClipPreparing is how many prompts are written at the same time.
	maxClipPreparing = 3
	// clipRewriteTimeout bounds the preparation of one prompt (two asks of the model).
	clipRewriteTimeout = 5 * time.Minute
)

// CanvasNeedsLLMMarker starts the text of the error PlanClips and GenerateClips
// return when no 语言模型 is usable: the page recognises it (a rejected binding
// call carries only text) and offers the way to the language model settings. The
// text after it is in the interface language.
const CanvasNeedsLLMMarker = "[needs-llm] "

// ErrNeedsLLM is what errors.Is finds in that error.
var ErrNeedsLLM = errors.New("no language model for the clip prompts")

// clipLLMBlockLocked refuses the clips of a canvas when no 语言模型 can write their
// prompts. The choice is the one of splitting a script (usableLLMLocked).
func (s *Service) clipLLMBlockLocked() error {
	if _, _, ok := s.usableLLMLocked(Task{}); ok {
		return nil
	}
	return localizedError{CanvasNeedsLLMMarker + s.msg("canvas.clips.noLLM"), ErrNeedsLLM}
}

// clipPromptInput is what the prompt of one clip is made from, as the customer
// confirmed it. The images are not in it: they are read from the 参考图 when the
// prompt is written.
type clipPromptInput struct {
	Look      string        `json:"look,omitempty"`
	Visual    string        `json:"visual,omitempty"`
	Narration string        `json:"narration"`
	Voice     string        `json:"voice,omitempty"`
	Kinds     []clipRefKind `json:"kinds"`
	// Notes say what is known about each 参考图 in words (for a model that cannot
	// see images); one entry for each of Kinds, "" when nothing is known.
	Notes []string `json:"notes,omitempty"`
}

// rewriteInput is the input of the rewrite for a clip of the given seconds with
// the given 参考图 (their assets in the order they are sent), with their images
// when there are some.
func (p clipPromptInput) rewriteInput(seconds int, assets []string, images [][]byte) clipRewriteInput {
	in := clipRewriteInput{Look: p.Look, Visual: p.Visual, Narration: p.Narration, Voice: p.Voice, Seconds: seconds}
	for i, asset := range assets {
		ref := clipRewriteRef{Asset: asset}
		if i < len(p.Kinds) {
			ref.Kind = p.Kinds[i]
		}
		if i < len(p.Notes) {
			ref.Note = p.Notes[i]
		}
		if i < len(images) {
			ref.Image = images[i]
		}
		in.Refs = append(in.Refs, ref)
	}
	return in
}

// clipRefNotes say in words what is known about each 参考图 of a shot: what the
// shot's picture shows (its 画面说明), who the 角色图 are (the script's 人物与画风),
// and for a picture drawn on the canvas the words it was drawn from. A picture
// that was imported has no words.
func clipRefNotes(c Canvas, look, visual string, assets []string, kinds []clipRefKind) []string {
	notes := make([]string, len(assets))
	for i, asset := range assets {
		var parts []string
		switch {
		case kinds[i] == refShot && strings.TrimSpace(visual) != "":
			parts = append(parts, "scene description: "+strings.TrimSpace(visual))
		case kinds[i] == refCharacter && strings.TrimSpace(look) != "":
			parts = append(parts, "style and characters: "+strings.TrimSpace(look))
		}
		for _, g := range c.Generations {
			if slices.Contains(g.Placed, asset) && strings.TrimSpace(g.Prompt) != "" {
				parts = append(parts, "the picture was drawn from this prompt: "+strings.TrimSpace(g.Prompt))
				break
			}
		}
		notes[i] = strings.Join(parts, "; ")
	}
	return notes
}

// reusablePromptLocked finds a task of the same rewrite key that has a prompt.
func (s *Service) reusablePromptLocked(t VideoTask) (VideoTask, bool) {
	if t.RewriteKey == "" {
		return VideoTask{}, false
	}
	rows, e := s.store.db.Query(`SELECT body FROM objects WHERE kind='video_task' AND json_extract(body,'$.rewriteKey')=? AND json_extract(body,'$.prompt')<>'' AND id<>? LIMIT 1`, t.RewriteKey, t.ID)
	if e != nil {
		return VideoTask{}, false
	}
	defer rows.Close()
	for rows.Next() {
		var body string
		var prior VideoTask
		if rows.Scan(&body) == nil && json.Unmarshal([]byte(body), &prior) == nil && prior.Prompt != "" {
			return prior, true
		}
	}
	return VideoTask{}, false
}

// clipPrepare writes the prompt of a "preparing" task (the queue loop runs it, up
// to maxClipPreparing at a time).
func (s *Service) clipPrepare(id string) {
	s.mu.Lock()
	var t VideoTask
	if s.store.Get("video_task", id, &t) != nil || t.Status != "preparing" || s.paused {
		s.mu.Unlock()
		return
	}
	if !s.requestHeldLocked(t) {
		s.clipUnpreparedLocked(&t, s.msg("video.err.cardGone"))
		s.mu.Unlock()
		return
	}
	if prior, ok := s.reusablePromptLocked(t); ok {
		t.Prompt, t.NegativePrompt = prior.Prompt, prior.NegativePrompt
		t.RewriteConnection, t.RewriteModel, t.RewriteReused = prior.RewriteConnection, prior.RewriteModel, true
		s.clipPreparedLocked(&t)
		s.mu.Unlock()
		return
	}
	llm, llmKey, ok := s.usableLLMLocked(Task{})
	if !ok || t.PromptInput == nil {
		s.clipUnpreparedLocked(&t, s.fail("canvas.clip.rewrite.error", "reason", s.msg("canvas.clips.noLLM")).Error())
		s.mu.Unlock()
		return
	}
	// The images go along when the model sees them: the same compressed copies the
	// video model gets.
	var paths []string
	if takesImages(llm) {
		for _, assetID := range t.References {
			var a Asset
			if s.store.Get("asset", assetID, &a) != nil {
				paths = append(paths, "")
				continue
			}
			paths = append(paths, a.Path)
		}
	}
	root, input := s.store.Root, *t.PromptInput
	s.mu.Unlock()

	images := make([][]byte, len(paths))
	for i, p := range paths {
		if p == "" {
			continue
		}
		if raw, e := readOwned(root, p); e == nil {
			if small, e := compressReference(raw); e == nil {
				images[i] = small
			}
		}
	}
	ctx, cancel := context.WithTimeout(s.ctx, clipRewriteTimeout)
	result, e := s.rewriteClipPrompt(ctx, llm, llmKey, input.rewriteInput(t.Seconds, t.References, images))
	cancel()
	if s.ctx.Err() != nil {
		return // closing: the task is "not sent" when the program starts again
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	var cur VideoTask
	if s.store.Get("video_task", id, &cur) != nil || cur.Status != "preparing" {
		return // the canvas was deleted meanwhile
	}
	if e != nil {
		s.clipUnpreparedLocked(&cur, s.redact(e.Error(), llmKey))
		return
	}
	cur.Prompt, cur.NegativePrompt, cur.RewriteKey = result.Prompt, result.NegativePrompt, result.Key
	cur.RewriteConnection, cur.RewriteModel, cur.RewriteReused = llm.Name, llm.Model, false
	s.clipPreparedLocked(&cur)
}

// clipPreparedLocked hands a task whose prompt is there to the video queue.
func (s *Service) clipPreparedLocked(t *VideoTask) {
	t.Status, t.RewriteVersion, t.PromptInput, t.UpdatedAt = "queued", clipRewriteVersion, nil, Now()
	if s.store.Put("video_task", t.ID, *t) != nil {
		return
	}
	key := "video.log.prepared"
	if t.RewriteReused {
		key = "video.log.preparedAgain"
	}
	_ = s.store.appendLog("info", "video", t.RequestID, s.msg(key, "model", t.RewriteModel))
}

// clipUnpreparedLocked ends a task whose prompt could not be had: it was never
// sent, so nothing is billed and it does not count against the trial.
func (s *Service) clipUnpreparedLocked(t *VideoTask, reason string) {
	t.Status, t.Error, t.FinishedAt, t.UpdatedAt, t.PromptInput = "failed", reason, Now(), Now(), nil
	if s.store.Put("video_task", t.ID, *t) != nil {
		return
	}
	_ = s.store.appendLog("error", "video", t.RequestID, s.msg("video.log.failed", "attempt", t.Attempt+1, "reason", reason))
}
