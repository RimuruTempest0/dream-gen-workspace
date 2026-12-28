package core

// 成片 (0.9.3): the clips of a 文字稿, joined in the order of its 镜头 with their
// narration voices, 字幕, 背景音乐, 转场 and 片头标题, made on this computer by
// the bundled ffmpeg. Nothing here is sent anywhere and nothing costs money, so
// there is no confirmation: the page saves the canvas, asks StartFilm, and
// writes the film's id on the 成片 card; the card is what keeps the film (the
// "film" record and its files stay in the data folder).
//
// One film is made at a time, the others wait. A film that was being made when
// the program closed is a failed one the next time (its half-made file is
// deleted); it is made again by asking again.

import (
	"context"
	"errors"
	"fmt"
	"imageworkbench/internal/i18n"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	filmDir  = "films"
	musicDir = "music"
	// A card keeps at most this many films.
	maxFilms          = 3
	maxFilmTitleRunes = 40
	maxMusicNameRunes = 200
	// maxMusicBytes bounds a 背景音乐 file.
	maxMusicBytes = 100 << 20
	defaultMusic  = 30
	// transitions and subtitle switches as the 成片 card stores them ("" is the default).
	transitionFade = "fade"
	transitionCut  = "cut"
	subtitlesOn    = "on"
	subtitlesOff   = "off"
)

// musicExtensions are the audio files a 背景音乐 may be.
var musicExtensions = map[string]bool{".mp3": true, ".m4a": true, ".wav": true, ".aac": true, ".flac": true, ".ogg": true}

// FilmShot is one 镜头 of a film: the clip that is joined for it and the 旁白
// the 字幕 are taken from. Both are written down when the film is asked for, so
// the film is made from what the customer saw.
type FilmShot struct {
	ShotID    string `json:"shotID"`
	Order     int    `json:"order"`
	ClipID    string `json:"clipID"`
	Narration string `json:"narration"`
}

// Film is one 成片 and what became of it. Status is queued, running, succeeded,
// failed or canceled.
type Film struct {
	ID       string `json:"id"`
	CanvasID string `json:"canvasID"`
	CardID   string `json:"cardID"`
	ScriptID string `json:"scriptID"`
	Status   string `json:"status"`
	Error    string `json:"error,omitempty"`
	// The settings the film was made with (a snapshot of the card's).
	Title       string     `json:"title,omitempty"`
	Fade        bool       `json:"fade"`
	Subtitles   bool       `json:"subtitles"`
	MusicID     string     `json:"musicID,omitempty"`
	MusicName   string     `json:"musicName,omitempty"`
	MusicVolume int        `json:"musicVolume,omitempty"`
	Shots       []FilmShot `json:"shots"`
	// What came out.
	Width      int     `json:"width,omitempty"`
	Height     int     `json:"height,omitempty"`
	Seconds    float64 `json:"seconds,omitempty"`
	Bytes      int64   `json:"bytes,omitempty"`
	Captions   int     `json:"captions,omitempty"`
	CreatedAt  string  `json:"createdAt"`
	StartedAt  string  `json:"startedAt,omitempty"`
	FinishedAt string  `json:"finishedAt,omitempty"`
	UpdatedAt  string  `json:"updatedAt"`
}

// MusicFile is a 背景音乐 file taken into the data folder.
type MusicFile struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	File      string `json:"file"`
	Bytes     int64  `json:"bytes"`
	CreatedAt string `json:"createdAt,omitempty"`
}

// HasFFmpeg reports whether ffmpeg is available on this computer.
func (s *Service) HasFFmpeg() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ffmpegLocked(s.programDir) != ""
}

// filmFile is where a film's video (ext ".mp4") or captions (".srt") are kept.
func filmFile(id, ext string) string { return filmDir + "/" + id + ext }

func activeFilm(status string) bool { return status == "queued" || status == "running" }

// filmProgress is what the page may watch while a film is made.
type filmProgress struct {
	Fraction float64
	Stage    string
}

// filmQueue is the film that is being made and its progress. The zero value
// works. running, cancel and canceled belong to Service.mu; the progress has its
// own lock, since it changes many times a second.
type filmQueue struct {
	running  string
	cancel   context.CancelFunc
	canceled map[string]bool
	workers  sync.WaitGroup
	mu       sync.Mutex
	progress map[string]filmProgress
}

func (q *filmQueue) setProgress(id string, p filmProgress) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.progress == nil {
		q.progress = map[string]filmProgress{}
	}
	q.progress[id] = p
}

func (q *filmQueue) getProgress(id string) filmProgress {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.progress[id]
}

func (q *filmQueue) dropProgress(id string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	delete(q.progress, id)
}

// ---- the card's side ----------------------------------------------------------------------

func (c Canvas) filmCard(id string) (CanvasCard, bool) {
	for _, card := range c.Cards {
		if card.ID == id && card.Kind == cardFilm {
			return card, true
		}
	}
	return CanvasCard{}, false
}

// chosenClipOf is the clip a shot shows as its own: the chosen one, else the
// newest.
func chosenClipOf(card CanvasCard) string {
	if card.ChosenClip != "" && slices.Contains(card.Clips, card.ChosenClip) {
		return card.ChosenClip
	}
	if n := len(card.Clips); n > 0 {
		return card.Clips[n-1]
	}
	return ""
}

// filmVolume is the music volume of a card in percent.
func filmVolume(card CanvasCard) int {
	if card.MusicVolume == nil {
		return defaultMusic
	}
	return *card.MusicVolume
}

// FilmPlan says what asking for a film would do now: whether it can be made, and
// if not, why. Missing lists the numbers of the shots that have no clip to join.
type FilmPlan struct {
	// FFmpeg is false when the program has no ffmpeg (the card offers the 成片组件, see component.go).
	FFmpeg bool `json:"ffmpeg"`
	Shots  int  `json:"shots"`
	// WithClip is how many shots have a finished clip.
	WithClip int   `json:"withClip"`
	Missing  []int `json:"missing"`
	// Seconds is the sum of the lengths asked for the clips (the film is as long as the clips really are).
	Seconds int `json:"seconds"`
	// MusicMissing: the card names a 背景音乐 file the program no longer has.
	MusicMissing bool `json:"musicMissing"`
}

// filmPlanLocked looks at a 成片 card: the shots of its script in order with the
// clip each would give. A clip counts when its task finished and its file is there.
func (s *Service) filmPlanLocked(c Canvas, card CanvasCard) (FilmPlan, []FilmShot) {
	plan := FilmPlan{FFmpeg: s.ffmpegLocked(s.programDir) != "", Missing: []int{}}
	var shots []CanvasCard
	for _, x := range c.Cards {
		if x.Kind == cardShot && x.ScriptID == card.ScriptID {
			shots = append(shots, x)
		}
	}
	sort.Slice(shots, func(i, j int) bool { return shots[i].Order < shots[j].Order })
	plan.Shots = len(shots)
	var out []FilmShot
	for _, shot := range shots {
		ids := []string{}
		if first := chosenClipOf(shot); first != "" {
			ids = append(ids, first)
			for i := len(shot.Clips) - 1; i >= 0; i-- {
				if shot.Clips[i] != first {
					ids = append(ids, shot.Clips[i])
				}
			}
		}
		found := false
		for _, id := range ids {
			var t VideoTask
			if s.store.Get("video_task", id, &t) != nil || t.Status != "succeeded" || !clipFileOK(t.File, id) {
				continue
			}
			if p, e := owned(s.store.Root, t.File); e != nil {
				continue
			} else if info, e := os.Stat(p); e != nil || !info.Mode().IsRegular() {
				continue
			}
			out = append(out, FilmShot{ShotID: shot.ID, Order: shot.Order, ClipID: id, Narration: shot.Narration})
			plan.WithClip++
			plan.Seconds += t.Seconds
			found = true
			break
		}
		if !found {
			plan.Missing = append(plan.Missing, shot.Order)
		}
	}
	if card.MusicID != "" {
		var m MusicFile
		if s.store.Get("music", card.MusicID, &m) != nil || !s.musicFileOKLocked(m) {
			plan.MusicMissing = true
		}
	}
	return plan, out
}

func (s *Service) musicFileOKLocked(m MusicFile) bool {
	if !musicFileOK(m) {
		return false
	}
	p, e := owned(s.store.Root, m.File)
	if e != nil {
		return false
	}
	info, e := os.Stat(p)
	return e == nil && info.Mode().IsRegular()
}

// musicFileOK says whether a record names a file the program writes: music/<id><ext>.
func musicFileOK(m MusicFile) bool {
	ext := strings.ToLower(filepath.Ext(m.File))
	return validMediaID(m.ID) && musicExtensions[ext] && m.File == musicDir+"/"+m.ID+ext
}

// PlanFilm tells what a 成片 card can do now (see FilmPlan). It reads the saved canvas.
func (s *Service) PlanFilm(canvasID, cardID string) (FilmPlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return FilmPlan{}, e
	}
	card, ok := c.filmCard(cardID)
	if !ok {
		return FilmPlan{}, s.fail("canvas.film.notFilm")
	}
	plan, _ := s.filmPlanLocked(c, card)
	return plan, nil
}

// ---- asking for a film -------------------------------------------------------------------

// FilmState is how a film stands, for the card. State is queued, running, done,
// failed, canceled or gone (no such film). Position counts the films ahead of a
// queued one (0 = it is next).
type FilmState struct {
	ID       string  `json:"id"`
	State    string  `json:"state"`
	Progress float64 `json:"progress"`
	Stage    string  `json:"stage,omitempty"`
	Position int     `json:"position"`
	Error    string  `json:"error,omitempty"`
	Seconds  float64 `json:"seconds,omitempty"`
	Bytes    int64   `json:"bytes,omitempty"`
	Width    int     `json:"width,omitempty"`
	Height   int     `json:"height,omitempty"`
	Shots    int     `json:"shots"`
	Captions int     `json:"captions"`
	// The settings the film was made with.
	Title     string `json:"title,omitempty"`
	Fade      bool   `json:"fade"`
	Subtitles bool   `json:"subtitles"`
	Music     string `json:"music,omitempty"`
	CardID    string `json:"cardID"`
	CreatedAt string `json:"createdAt"`
}

func (s *Service) filmStateLocked(f Film, queue []Film) FilmState {
	st := FilmState{ID: f.ID, Error: f.Error, Seconds: f.Seconds, Bytes: f.Bytes, Width: f.Width, Height: f.Height, Shots: len(f.Shots),
		Captions: f.Captions, Title: f.Title, Fade: f.Fade, Subtitles: f.Subtitles, Music: f.MusicName, CardID: f.CardID, CreatedAt: f.CreatedAt}
	switch f.Status {
	case "succeeded":
		st.State = "done"
	case "queued":
		st.State = "queued"
		for _, q := range queue {
			if q.ID != f.ID && q.ID != s.film.running && q.Status == "queued" && (q.CreatedAt < f.CreatedAt || (q.CreatedAt == f.CreatedAt && q.ID < f.ID)) {
				st.Position++
			}
		}
		// The film being made is ahead of every queued one.
		if s.film.running != "" && s.film.running != f.ID {
			st.Position++
		}
	case "running":
		st.State = "running"
		p := s.film.getProgress(f.ID)
		st.Progress, st.Stage = p.Fraction, p.Stage
	default:
		st.State = f.Status
	}
	return st
}

// filmSnapshot is what a film asked for now would be made from: the card's
// settings and the shots of its plan. StartFilm writes it into the new film, and
// CanvasFilmsCurrent holds an earlier film against it.
func filmSnapshot(card CanvasCard, shots []FilmShot) Film {
	f := Film{Title: card.Title, Fade: card.Transition != transitionCut, Subtitles: card.Subtitles != subtitlesOff, Shots: shots}
	if card.MusicID != "" && filmVolume(card) > 0 {
		f.MusicID, f.MusicName, f.MusicVolume = card.MusicID, card.MusicName, filmVolume(card)
	}
	return f
}

// sameFilm says whether two films are made of the same things. The name of the
// music file and the number of a shot change nothing that is seen or heard.
func sameFilm(a, b Film) bool {
	return a.Title == b.Title && a.Fade == b.Fade && a.Subtitles == b.Subtitles && a.MusicID == b.MusicID && a.MusicVolume == b.MusicVolume &&
		slices.EqualFunc(a.Shots, b.Shots, func(x, y FilmShot) bool {
			return x.ShotID == y.ShotID && x.ClipID == y.ClipID && x.Narration == y.Narration
		})
}

// StartFilm asks for a film of a 成片 card, from the canvas as saved (the page
// saves first). It refuses when a shot has no clip, when ffmpeg is missing, when
// the music file is gone, or when the card has a film in the making.
func (s *Service) StartFilm(canvasID, cardID string) (FilmState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return FilmState{}, e
	}
	card, ok := c.filmCard(cardID)
	if !ok {
		return FilmState{}, s.fail("canvas.film.notFilm")
	}
	all, e := List[Film](s.store, "film")
	if e != nil {
		return FilmState{}, e
	}
	for _, f := range all {
		if f.CardID == cardID && activeFilm(f.Status) {
			return FilmState{}, s.fail("canvas.film.busy")
		}
	}
	plan, shots := s.filmPlanLocked(c, card)
	switch {
	case !plan.FFmpeg:
		return FilmState{}, s.noFFmpegLocked()
	case plan.Shots == 0:
		return FilmState{}, s.fail("canvas.film.noShots")
	case len(plan.Missing) > 0:
		nums := make([]string, len(plan.Missing))
		for i, n := range plan.Missing {
			nums[i] = fmt.Sprint(n)
		}
		return FilmState{}, s.fail("canvas.film.missing", "count", len(plan.Missing), "shots", strings.Join(nums, ", "))
	case plan.MusicMissing:
		return FilmState{}, s.fail("canvas.film.musicMissing")
	}
	now := Now()
	f := filmSnapshot(card, shots)
	f.ID, f.CanvasID, f.CardID, f.ScriptID, f.Status = NewID(), c.ID, card.ID, card.ScriptID, "queued"
	f.CreatedAt, f.UpdatedAt = now, now
	s.noteCanvasWorkLocked()
	if e = s.store.Put("film", f.ID, f); e != nil {
		return FilmState{}, e
	}
	_ = s.store.appendLog("info", "film", f.ID, s.msg("film.log.queued", "shots", len(f.Shots)))
	s.startFilmLocked()
	if s.emit != nil {
		s.emit()
	}
	queue, _ := List[Film](s.store, "film")
	return s.filmStateLocked(f, queue), nil
}

// CanvasFilmStates looks films up by id; one that does not exist is "gone".
func (s *Service) CanvasFilmStates(ids []string) ([]FilmState, error) {
	if len(ids) > maxScriptCards*maxFilms*2 {
		return nil, s.fail("canvas.images.tooMany", "max", maxScriptCards*maxFilms*2)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	queue, e := List[Film](s.store, "film")
	if e != nil {
		return nil, e
	}
	byID := map[string]Film{}
	for _, f := range queue {
		byID[f.ID] = f
	}
	out := make([]FilmState, 0, len(ids))
	for _, id := range ids {
		f, ok := byID[id]
		if !ok {
			out = append(out, FilmState{ID: id, State: "gone"})
			continue
		}
		out = append(out, s.filmStateLocked(f, queue))
	}
	return out, nil
}

// CanvasFilmsCurrent returns those of the films that are still what a film made
// now would be: their card on the saved canvas, planned as StartFilm plans it,
// gives the settings and the shots the film was made with. A film that is not
// finished, or whose card is gone, is not in the answer. A card whose own
// contents would be refused now (no shots, a shot without a clip to join, or a
// music file that is gone) has nothing newer to offer, so its films count as
// current. A missing ffmpeg is not looked at here: the page knows whether it can
// be downloaded. It only reads.
func (s *Service) CanvasFilmsCurrent(canvasID string, ids []string) ([]string, error) {
	if len(ids) > maxScriptCards*maxFilms*2 {
		return nil, s.fail("canvas.images.tooMany", "max", maxScriptCards*maxFilms*2)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return nil, e
	}
	// A card is planned once for all of its films.
	type planned struct {
		film     Film
		makeable bool
	}
	cards := map[string]planned{}
	out := []string{}
	for _, id := range ids {
		var f Film
		if s.store.Get("film", id, &f) != nil || f.Status != "succeeded" {
			continue
		}
		card, ok := c.filmCard(f.CardID)
		if !ok {
			continue
		}
		now, ok := cards[card.ID]
		if !ok {
			plan, shots := s.filmPlanLocked(c, card)
			now = planned{filmSnapshot(card, shots), plan.Shots > 0 && len(plan.Missing) == 0 && !plan.MusicMissing}
			cards[card.ID] = now
		}
		if !now.makeable || sameFilm(f, now.film) {
			out = append(out, id)
		}
	}
	return out, nil
}

// CancelFilm stops a film that waits or is being made. Its half-made file is deleted.
func (s *Service) CancelFilm(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var f Film
	if s.store.Get("film", id, &f) != nil {
		return s.fail("canvas.film.gone")
	}
	return s.cancelFilmLocked(f)
}

// cancelFilmsOfLocked stops the films of a canvas that is deleted: with no card to
// land on they would only fill the data folder.
func (s *Service) cancelFilmsOfLocked(canvasID string) {
	all, e := List[Film](s.store, "film")
	if e != nil {
		return
	}
	for _, f := range all {
		if f.CanvasID == canvasID && activeFilm(f.Status) {
			_ = s.cancelFilmLocked(f)
		}
	}
}

func (s *Service) cancelFilmLocked(f Film) error {
	id := f.ID
	switch f.Status {
	case "queued":
		f.Status, f.Error, f.FinishedAt, f.UpdatedAt = "canceled", s.msg("film.err.canceled"), Now(), Now()
		if e := s.store.Put("film", id, f); e != nil {
			return e
		}
		_ = s.store.appendLog("info", "film", id, s.msg("film.log.canceled"))
		if s.emit != nil {
			s.emit()
		}
	case "running":
		if s.film.canceled == nil {
			s.film.canceled = map[string]bool{}
		}
		s.film.canceled[id] = true
		if s.film.running == id && s.film.cancel != nil {
			s.film.cancel()
		}
	}
	return nil
}

// filmBusyLocked says whether a film is waiting or being made (the data folder
// cannot be moved or replaced meanwhile).
func (s *Service) filmBusyLocked() bool { return s.filmActiveLocked() > 0 }

// filmActiveLocked counts the films waiting or being made: closing the program
// now would stop them.
func (s *Service) filmActiveLocked() int {
	all, e := List[Film](s.store, "film")
	if e != nil {
		return 0
	}
	n := 0
	for _, f := range all {
		if activeFilm(f.Status) {
			n++
		}
	}
	return n
}

// waitFilms waits for the film being made (the program closes).
func (s *Service) waitFilms() { s.film.workers.Wait() }

var (
	filmPruneGrace = 10 * time.Minute
	filmTempMaxAge = time.Hour
)

// recoverFilms runs when the program starts: a film that was waiting or being
// made did not finish, half-written files and old temp folders are deleted, and
// old films/music no longer held by any card are removed.
func (s *Service) recoverFilms() error {
	all, e := List[Film](s.store, "film")
	if e != nil {
		return e
	}
	for _, f := range all {
		if activeFilm(f.Status) {
			f.Status, f.Error, f.FinishedAt, f.UpdatedAt = "failed", s.msg("film.err.interrupted"), Now(), Now()
			if e = s.store.Put("film", f.ID, f); e != nil {
				return e
			}
		}
	}
	if entries, err := os.ReadDir(filepath.Join(s.store.Root, filmDir)); err == nil {
		for _, d := range entries {
			if strings.HasPrefix(d.Name(), ".partial-") {
				_ = os.Remove(filepath.Join(s.store.Root, filmDir, d.Name()))
			}
		}
	}
	if entries, err := os.ReadDir(filepath.Join(s.store.Root, musicDir)); err == nil {
		for _, d := range entries {
			if strings.HasPrefix(d.Name(), ".tmp-") {
				_ = os.Remove(filepath.Join(s.store.Root, musicDir, d.Name()))
			}
		}
	}
	cleanStaleFilmTemp(os.TempDir(), time.Now(), filmTempMaxAge)
	s.pruneUnusedFilmMediaLocked(time.Now())
	return nil
}

// cleanStaleFilmTemp removes orphaned iw-film-* working folders older than maxAge.
func cleanStaleFilmTemp(tempDir string, now time.Time, maxAge time.Duration) {
	entries, err := os.ReadDir(tempDir)
	if err != nil {
		return
	}
	for _, d := range entries {
		if !d.IsDir() || !strings.HasPrefix(d.Name(), "iw-film-") {
			continue
		}
		info, e := d.Info()
		if e != nil || now.Sub(info.ModTime()) <= maxAge {
			continue
		}
		_ = os.RemoveAll(filepath.Join(tempDir, d.Name()))
	}
}

// pruneUnusedFilmMediaLocked removes old film and music records (and their files)
// that no canvas card references and no active film is using.
func (s *Service) pruneUnusedFilmMediaLocked(now time.Time) {
	usedFilms, usedMusic, e := heldFilms(s.store)
	if e != nil {
		return
	}
	films, e := List[Film](s.store, "film")
	if e != nil {
		return
	}
	for _, f := range films {
		ts, ok := parseFilmTime(f.FinishedAt, f.UpdatedAt, f.CreatedAt)
		inGrace := !ok || now.Sub(ts) < filmPruneGrace
		if activeFilm(f.Status) || usedFilms[f.ID] || inGrace {
			if f.MusicID != "" {
				usedMusic[f.MusicID] = true
			}
		}
	}
	for _, f := range films {
		if activeFilm(f.Status) || usedFilms[f.ID] || !validMediaID(f.ID) {
			continue
		}
		ts, ok := parseFilmTime(f.FinishedAt, f.UpdatedAt, f.CreatedAt)
		if !ok || now.Sub(ts) < filmPruneGrace {
			continue
		}
		if mp4, err := owned(s.store.Root, filmFile(f.ID, ".mp4")); err == nil {
			if err = os.Remove(mp4); err != nil && !errors.Is(err, os.ErrNotExist) {
				continue
			}
		}
		if srt, err := owned(s.store.Root, filmFile(f.ID, ".srt")); err == nil {
			if err = os.Remove(srt); err != nil && !errors.Is(err, os.ErrNotExist) {
				continue
			}
		}
		_ = s.store.Delete("film", f.ID)
	}
	ms, e := List[MusicFile](s.store, "music")
	if e != nil {
		return
	}
	for _, m := range ms {
		if usedMusic[m.ID] || !musicFileOK(m) {
			continue
		}
		p, err := owned(s.store.Root, m.File)
		if err != nil {
			continue
		}
		ts, ok := parseFilmTime(m.CreatedAt)
		if !ok {
			info, err := os.Stat(p)
			if err != nil {
				if errors.Is(err, os.ErrNotExist) {
					_ = s.store.Delete("music", m.ID)
				}
				continue
			}
			ts = info.ModTime()
		}
		if now.Sub(ts) < filmPruneGrace {
			continue
		}
		if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
			continue
		}
		_ = s.store.Delete("music", m.ID)
	}
}

func parseFilmTime(candidates ...string) (time.Time, bool) {
	for _, s := range candidates {
		if s == "" {
			continue
		}
		if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
			return t, true
		}
		if t, err := time.Parse(time.RFC3339, s); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

// ---- the queue -----------------------------------------------------------------------------

// startFilmLocked starts the oldest waiting film when none is being made.
func (s *Service) startFilmLocked() {
	if s.film.running != "" || s.ctx.Err() != nil || s.paused {
		return
	}
	all, e := List[Film](s.store, "film")
	if e != nil {
		return
	}
	var next *Film
	for i := range all {
		f := &all[i]
		if f.Status == "queued" && (next == nil || f.CreatedAt < next.CreatedAt) {
			next = f
		}
	}
	if next == nil {
		return
	}
	next.Status, next.StartedAt, next.UpdatedAt = "running", Now(), Now()
	if e = s.store.Put("film", next.ID, *next); e != nil {
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	s.film.running, s.film.cancel = next.ID, cancel
	s.film.workers.Add(1)
	st, root, programDir := s.store, s.store.Root, s.programDir
	go func(f Film) {
		defer s.film.workers.Done()
		s.runFilm(ctx, f, st, root, programDir)
		cancel()
		s.mu.Lock()
		s.film.running, s.film.cancel = "", nil
		delete(s.film.canceled, f.ID)
		s.film.dropProgress(f.ID)
		s.startFilmLocked()
		s.mu.Unlock()
		if s.emit != nil {
			s.emit()
		}
	}(*next)
}

// setFilm changes a film's record under the lock.
func (s *Service) setFilm(st *Store, id string, change func(f *Film)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var f Film
	if st.Get("film", id, &f) != nil {
		return
	}
	change(&f)
	f.UpdatedAt = Now()
	_ = st.Put("film", id, f)
}

// runFilm makes one film and writes down how it went.
func (s *Service) runFilm(ctx context.Context, f Film, st *Store, root, programDir string) {
	if s.emit != nil {
		s.emit()
	}
	_ = st.appendLog("info", "film", f.ID, s.msg("film.log.started", "shots", len(f.Shots)))
	s.film.setProgress(f.ID, filmProgress{Stage: "probing"})
	out, e := s.makeFilm(ctx, f, st, root, programDir)
	s.mu.Lock()
	canceled := s.film.canceled[f.ID]
	s.mu.Unlock()
	switch {
	case e == nil:
		s.setFilm(st, f.ID, func(r *Film) {
			r.Status, r.Error, r.FinishedAt = "succeeded", "", Now()
			r.Width, r.Height, r.Seconds, r.Bytes, r.Captions = out.Width, out.Height, out.Seconds, out.Bytes, out.Captions
		})
		_ = st.appendLog("info", "film", f.ID, s.msg("film.log.done", "seconds", fmt.Sprintf("%.1f", out.Seconds), "bytes", out.Bytes))
		s.mu.Lock()
		if s.store == st {
			s.pruneUnusedFilmMediaLocked(time.Now())
		}
		s.mu.Unlock()
	case canceled && errors.Is(e, context.Canceled):
		s.setFilm(st, f.ID, func(r *Film) { r.Status, r.Error, r.FinishedAt = "canceled", s.msg("film.err.canceled"), Now() })
		_ = st.appendLog("info", "film", f.ID, s.msg("film.log.canceled"))
	case errors.Is(e, context.Canceled):
		// The program is closing.
		s.setFilm(st, f.ID, func(r *Film) { r.Status, r.Error, r.FinishedAt = "failed", s.msg("film.err.interrupted"), Now() })
	default:
		text := s.errText(e)
		s.setFilm(st, f.ID, func(r *Film) { r.Status, r.Error, r.FinishedAt = "failed", text, Now() })
		_ = st.appendLog("error", "film", f.ID, s.msg("film.log.failed", "error", text))
	}
}

// ---- export and music -------------------------------------------------------------------

// ExportFilmToPath copies the film's video (kind "mp4") or its captions (kind
// "srt") to a file the customer chose.
func (s *Service) ExportFilmToPath(id, kind, dest string) error {
	ext := ".mp4"
	if kind == "srt" {
		ext = ".srt"
	} else if kind != "mp4" {
		return s.fail("film.export.kind")
	}
	if strings.TrimSpace(dest) == "" {
		return s.fail("film.export.noPath")
	}
	if !strings.EqualFold(filepath.Ext(dest), ext) {
		dest += ext
	}
	s.mu.Lock()
	var f Film
	e := s.store.Get("film", id, &f)
	root := s.store.Root
	s.mu.Unlock()
	if e != nil || f.Status != "succeeded" {
		return s.fail("film.export.notReady")
	}
	s.media.fs.RLock()
	defer s.media.fs.RUnlock()
	src, e := owned(root, filmFile(id, ext))
	if e != nil {
		return e
	}
	in, e := os.Open(src)
	if e != nil {
		return s.fail("film.export.notReady")
	}
	defer in.Close()
	tmp, e := os.CreateTemp(filepath.Dir(dest), ".film-*")
	if e != nil {
		return s.fail("film.export.write", "error", e)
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
		return s.fail("film.export.write", "error", e)
	}
	// An existing file of that name was confirmed by the save dialog.
	_ = os.Remove(dest)
	if e = os.Rename(name, dest); e != nil {
		return s.fail("film.export.write", "error", e)
	}
	return nil
}

// FilmFilePath is where a finished film's video is, for showing it in a folder.
func (s *Service) FilmFilePath(id string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var f Film
	if s.store.Get("film", id, &f) != nil || f.Status != "succeeded" {
		return "", s.fail("film.export.notReady")
	}
	p, e := owned(s.store.Root, filmFile(id, ".mp4"))
	if e != nil {
		return "", e
	}
	if _, e = os.Stat(p); e != nil {
		return "", s.fail("film.export.notReady")
	}
	return p, nil
}

// ImportMusic takes a 背景音乐 file into the data folder (music/<id>.<ext>) and
// returns its id and the file's own name; the 成片 card keeps both.
func (s *Service) ImportMusic(path string) (MusicFile, error) {
	ext := strings.ToLower(filepath.Ext(path))
	if !musicExtensions[ext] {
		return MusicFile{}, s.fail("film.music.format")
	}
	info, e := os.Stat(path)
	if e != nil || !info.Mode().IsRegular() {
		return MusicFile{}, s.fail("film.music.unreadable")
	}
	if info.Size() > maxMusicBytes {
		return MusicFile{}, s.fail("film.music.tooLarge", "max", maxMusicBytes>>20)
	}
	if info.Size() == 0 {
		return MusicFile{}, s.fail("film.music.unreadable")
	}
	// When ffmpeg is here, the file must have a sound track.
	s.mu.Lock()
	ff := s.ffmpegLocked(s.programDir)
	st := s.store
	root := s.store.Root
	epoch := s.media.epoch.Load()
	s.mu.Unlock()
	if ff != "" {
		ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
		head, _ := ffmpegRun{Exe: ff, Args: []string{"-hide_banner", "-nostdin", "-i", path}}.run(ctx)
		cancel()
		if got, e := parseClipInfo(head.Stderr); e != nil || !got.HasAudio {
			return MusicFile{}, s.fail("film.music.unreadable")
		}
	}
	id := NewID()
	m := MusicFile{ID: id, Name: musicName(path), File: musicDir + "/" + id + ext, Bytes: info.Size(), CreatedAt: Now()}
	musicRoot, e := owned(root, musicDir)
	if e != nil {
		return MusicFile{}, e
	}
	tmpPath := filepath.Join(musicRoot, ".tmp-"+id+ext)
	s.media.fs.RLock()
	if s.media.epoch.Load() != epoch {
		s.media.fs.RUnlock()
		return MusicFile{}, s.fail("film.music.write", "error", errors.New("data directory changed"))
	}
	if e = os.MkdirAll(musicRoot, 0o700); e != nil {
		s.media.fs.RUnlock()
		return MusicFile{}, s.fail("film.music.write", "error", e)
	}
	if e = copyExclusive(path, tmpPath); e != nil {
		_ = os.Remove(tmpPath)
		s.media.fs.RUnlock()
		return MusicFile{}, s.fail("film.music.write", "error", e)
	}
	s.media.fs.RUnlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.store != st || s.store.Root != root || s.media.epoch.Load() != epoch {
		_ = os.Remove(tmpPath)
		return MusicFile{}, s.fail("film.music.write", "error", errors.New("data directory changed"))
	}
	dest, e := owned(s.store.Root, m.File)
	if e != nil {
		_ = os.Remove(tmpPath)
		return MusicFile{}, e
	}
	if e = os.Rename(tmpPath, dest); e != nil {
		_ = os.Remove(tmpPath)
		return MusicFile{}, s.fail("film.music.write", "error", e)
	}
	if e = s.store.Put("music", id, m); e != nil {
		_ = os.Remove(dest)
		return MusicFile{}, e
	}
	return m, nil
}

// musicName is a file's own name for the card, at most 200 characters, without control characters.
func musicName(path string) string {
	name := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, filepath.Base(path))
	if utf8.RuneCountInString(name) > maxMusicNameRunes {
		name = string([]rune(name)[:maxMusicNameRunes])
	}
	return name
}

// ---- what a backup keeps ---------------------------------------------------------------------

// heldFilms are the films and 背景音乐 files the cards use.
func heldFilms(st *Store) (films, music map[string]bool, e error) {
	canvases, e := List[Canvas](st, "canvas")
	if e != nil {
		return nil, nil, e
	}
	films, music = map[string]bool{}, map[string]bool{}
	for _, c := range canvases {
		for _, card := range c.Cards {
			if card.Kind != cardFilm {
				continue
			}
			for _, id := range card.Films {
				films[id] = true
			}
			if card.ChosenFilm != "" {
				films[card.ChosenFilm] = true
			}
			if card.MusicID != "" {
				music[card.MusicID] = true
			}
		}
	}
	return films, music, nil
}

// sanitizeFilms keeps in a backup only the films and music a card uses; a film
// that was being made is a failed one (it is not continued from a copy).
func sanitizeFilms(st *Store, lang string) error {
	films, music, e := heldFilms(st)
	if e != nil {
		return e
	}
	all, e := List[Film](st, "film")
	if e != nil {
		return e
	}
	for _, f := range all {
		switch {
		case !films[f.ID]:
			if e = st.Delete("film", f.ID); e != nil {
				return e
			}
		case activeFilm(f.Status):
			f.Status, f.Error, f.FinishedAt = "failed", i18n.T(lang, "data.backup.filmInterrupted"), Now()
			if e = st.Put("film", f.ID, f); e != nil {
				return e
			}
		}
	}
	ms, e := List[MusicFile](st, "music")
	if e != nil {
		return e
	}
	for _, m := range ms {
		if !music[m.ID] {
			if e = st.Delete("music", m.ID); e != nil {
				return e
			}
		}
	}
	return nil
}

// keptFilmFiles are the ids (file names without extension) of the films and
// music a backup carries.
func keptFilmFiles(st *Store) (map[string]bool, error) {
	keep := map[string]bool{}
	films, e := List[Film](st, "film")
	if e != nil {
		return nil, e
	}
	for _, f := range films {
		if f.Status == "succeeded" {
			keep[f.ID] = true
		}
	}
	ms, e := List[MusicFile](st, "music")
	if e != nil {
		return nil, e
	}
	for _, m := range ms {
		keep[m.ID] = true
	}
	return keep, nil
}
