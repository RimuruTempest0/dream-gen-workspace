package core

// The progress ring of the 画布 item in the left rail: how far the canvas's
// current round of work is. A round is the 出图 (the 候选图 of the shots, and
// whatever else the canvas draws, see submitFromCanvas), the 片段 and the 成片
// made from the canvases. It starts with the first canvas task while none was
// under way and ends when none of the three is; a task that succeeded, failed or
// was canceled is finished alike. The next round counts from zero.

import (
	"slices"
	"time"
)

// originCanvas marks the image tasks the canvas asked for (Task.Origin). Clips
// and films are only ever made from a canvas, so they need no mark.
const originCanvas = "canvas"

// canvasProgressTail is how long a finished round can still be read (the rail
// shows a tick for a moment); after that the ring is idle.
const canvasProgressTail = 10 * time.Second

// ProgressCount is how many of a class are finished, of how many in the round.
type ProgressCount struct {
	Done  int `json:"done"`
	Total int `json:"total"`
}

// FilmsProgress is the 成片 of the round: a film that is being made is as far as
// it has come, a finished one is whole; Fraction is the average over the films.
type FilmsProgress struct {
	Done     int     `json:"done"`
	Total    int     `json:"total"`
	Fraction float64 `json:"fraction"`
}

// ScriptProgress is the 出图 and 片段 of one 文字稿 card in the round, counted by
// the same rule as the whole round (CanvasProgress.Images and Clips): the card of
// a script says only its own work.
type ScriptProgress struct {
	Images ProgressCount `json:"images"`
	Clips  ProgressCount `json:"clips"`
}

// CanvasProgress is what the rail shows. State is "idle" (no round), "running"
// (a round is under way) or "done" (the round has just ended). Round names the
// round, so a page can tell one from the next. Scripts is the same count for each
// script that has work in the round (by the script card's id; the images of 生成图片
// belong to none).
type CanvasProgress struct {
	State   string                    `json:"state"`
	Round   string                    `json:"round,omitempty"`
	Images  ProgressCount             `json:"images"`
	Clips   ProgressCount             `json:"clips"`
	Films   FilmsProgress             `json:"films"`
	Scripts map[string]ScriptProgress `json:"scripts,omitempty"`
}

// canvasRound is the round the service is in. pending is when canvas work was
// last queued while no round was open, so work that finishes before the first
// look still belongs to its round.
type canvasRound struct {
	id      string
	start   string
	pending string
	open    bool
	endedAt time.Time
	last    CanvasProgress
}

// noteCanvasWorkLocked is called when the canvas queues work: it marks where a
// new round begins. The caller holds the lock.
func (s *Service) noteCanvasWorkLocked() {
	if !s.round.open && s.round.pending == "" {
		s.round.pending = Now()
	}
}

// submitFromCanvas queues images for the canvas: the tasks are marked as the
// canvas's, so the rail counts them. Every image the canvas draws goes this way.
// The caller holds the lock.
func (s *Service) submitFromCanvas(in GenerateInput) (string, error) {
	s.noteCanvasWorkLocked()
	in.origin = originCanvas
	return s.submit(in)
}

// CanvasProgress is the state of the canvas's current round of work.
func (s *Service) CanvasProgress() (CanvasProgress, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.canvasProgressLocked()
}

func (s *Service) progressNow() time.Time {
	if s.progressClock != nil {
		return s.progressClock()
	}
	return time.Now()
}

// canvasWork is the canvas work of a round, read from the store.
type canvasWork struct {
	images []Task
	clips  map[string][]VideoTask
	films  []Film
}

// imageUnderWay: an image that is queued, being made or being downloaded. One
// that is paused (blocked: not sent, it waits for the customer's 重试 or 忽略, or
// for the pause to end) does not keep the round open, or the ring would never
// come round after a restart: it counts as finished, and is read only when it
// was queued in the round.
func imageUnderWay(status string) bool { return active(status) }

// clipUnderWay: a request with an attempt still being worked on (one only asked
// about for a result nobody expects any more is finished).
func clipUnderWay(attempts []VideoTask) bool {
	return slices.ContainsFunc(attempts, func(t VideoTask) bool { return activeVideo(t.Status) && !t.Lost })
}

// firstAttempt is when a clip request was queued.
func firstAttempt(attempts []VideoTask) string {
	first := attempts[0].CreatedAt
	for _, t := range attempts[1:] {
		if t.CreatedAt < first {
			first = t.CreatedAt
		}
	}
	return first
}

// readCanvasWorkLocked reads what is under way now and, from start on (when
// given), what was queued since. Images are read through the task indexes: a
// canvas can leave thousands of finished ones behind.
func (s *Service) readCanvasWorkLocked(start string) (canvasWork, error) {
	w := canvasWork{clips: map[string][]VideoTask{}}
	where := `id IN (SELECT id FROM objects INDEXED BY task_status WHERE kind='task' AND ` + taskStatusExpr + ` IN (` + activeStatusSQL + `)`
	args := []any{}
	if start != "" {
		where += ` UNION SELECT id FROM objects INDEXED BY task_created WHERE kind='task' AND created>=?`
		args = append(args, start)
	}
	tasks, e := listTasksWhere(s.store, where+`)`, args...)
	if e != nil {
		return w, e
	}
	for _, t := range tasks {
		// An image sent again stands in the place of the one it replaces.
		if t.Origin == originCanvas && t.AutoRetriedAs == "" && t.PolicyRetriedAs == "" {
			w.images = append(w.images, t)
		}
	}
	videos, e := s.listVideoTasks()
	if e != nil {
		return w, e
	}
	byRequest := map[string][]VideoTask{}
	for _, v := range videos {
		byRequest[v.RequestID] = append(byRequest[v.RequestID], v)
	}
	for id, attempts := range byRequest {
		if clipUnderWay(attempts) || (start != "" && firstAttempt(attempts) >= start) {
			w.clips[id] = attempts
		}
	}
	films, e := List[Film](s.store, "film")
	if e != nil {
		return w, e
	}
	for _, f := range films {
		if activeFilm(f.Status) || (start != "" && f.CreatedAt >= start) {
			w.films = append(w.films, f)
		}
	}
	return w, nil
}

// underWay counts what is not finished, and earliest is when the oldest of it was queued.
func (w canvasWork) underWay() (n int, earliest string) {
	note := func(created string) {
		n++
		if earliest == "" || created < earliest {
			earliest = created
		}
	}
	for _, t := range w.images {
		if imageUnderWay(t.Status) {
			note(t.CreatedAt)
		}
	}
	for _, attempts := range w.clips {
		if clipUnderWay(attempts) {
			note(firstAttempt(attempts))
		}
	}
	for _, f := range w.films {
		if activeFilm(f.Status) {
			note(f.CreatedAt)
		}
	}
	return n, earliest
}

func (w canvasWork) total() int { return len(w.images) + len(w.clips) + len(w.films) }

// snapshotLocked turns the work into the numbers the rail shows.
func (s *Service) snapshotLocked(w canvasWork, state, round string) CanvasProgress {
	p := CanvasProgress{State: state, Round: round}
	// Each script is counted by the rule of the round: done is "not under way".
	p.Images.Total = len(w.images)
	for _, t := range w.images {
		finished := !imageUnderWay(t.Status)
		if finished {
			p.Images.Done++
		}
		p.addScript(t.ScriptID, finished, false)
	}
	p.Clips.Total = len(w.clips)
	canvases := map[string]*Canvas{}
	for _, attempts := range w.clips {
		finished := !clipUnderWay(attempts)
		if finished {
			p.Clips.Done++
		}
		p.addScript(s.scriptOfClipLocked(canvases, attempts[0]), finished, true)
	}
	p.Films.Total = len(w.films)
	sum := 0.0
	for _, f := range w.films {
		switch {
		case !activeFilm(f.Status):
			p.Films.Done++
			sum++
		case f.Status == "running":
			sum += min(max(s.film.getProgress(f.ID).Fraction, 0), 1)
		}
	}
	if p.Films.Total > 0 {
		p.Films.Fraction = sum / float64(p.Films.Total)
	}
	return p
}

// add counts one more image or clip, finished or not.
func (c *ProgressCount) add(finished bool) {
	c.Total++
	if finished {
		c.Done++
	}
}

// addScript counts an image or a clip for its script (none: it belongs to no
// script, as the images of 生成图片).
func (p *CanvasProgress) addScript(script string, finished bool, clip bool) {
	if script == "" {
		return
	}
	if p.Scripts == nil {
		p.Scripts = map[string]ScriptProgress{}
	}
	sp := p.Scripts[script]
	if clip {
		sp.Clips.add(finished)
	} else {
		sp.Images.add(finished)
	}
	p.Scripts[script] = sp
}

// scriptOfClipLocked is the script card of the shot a clip request is for ("" when
// the canvas or the shot is gone). Canvases are read once per count.
func (s *Service) scriptOfClipLocked(canvases map[string]*Canvas, t VideoTask) string {
	c, seen := canvases[t.CanvasID]
	if !seen {
		if loaded, e := s.loadCanvas(t.CanvasID); e == nil {
			c = &loaded
		}
		canvases[t.CanvasID] = c
	}
	if c == nil {
		return ""
	}
	shot, _, ok := c.shot(t.CardID)
	if !ok {
		return ""
	}
	return shot.ScriptID
}

func (s *Service) canvasProgressLocked() (CanvasProgress, error) {
	r := &s.round
	start := r.pending
	if r.open {
		start = r.start
	}
	w, e := s.readCanvasWorkLocked(start)
	if e != nil {
		return CanvasProgress{}, e
	}
	n, earliest := w.underWay()
	if !r.open {
		if n == 0 && w.total() == 0 {
			// Nothing was under way and nothing came of the mark: no round.
			r.pending = ""
			return s.idleLocked(), nil
		}
		if earliest != "" && (start == "" || earliest < start) {
			start = earliest
			if w, e = s.readCanvasWorkLocked(start); e != nil {
				return CanvasProgress{}, e
			}
		}
		r.open, r.id, r.start, r.pending, r.last = true, NewID(), start, "", CanvasProgress{}
	}
	if n > 0 {
		return s.snapshotLocked(w, "running", r.id), nil
	}
	// None of the three is under way any more: the round is over.
	r.open, r.endedAt = false, s.progressNow()
	r.last = s.snapshotLocked(w, "done", r.id)
	if w.total() == 0 {
		r.last = CanvasProgress{}
		return s.idleLocked(), nil
	}
	return r.last, nil
}

// idleLocked is the answer when no round is open: the tick of a round that has
// just ended, or nothing.
func (s *Service) idleLocked() CanvasProgress {
	r := &s.round
	if r.last.State == "done" && s.progressNow().Sub(r.endedAt) < canvasProgressTail {
		return r.last
	}
	r.last = CanvasProgress{}
	return CanvasProgress{State: "idle"}
}
