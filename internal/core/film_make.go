package core

// Making one film (0.9.3): ask ffmpeg about every clip, work out the 字幕 and the
// filter graph, run ffmpeg with progress, and put the result in films/.

import (
	"context"
	"errors"
	"math"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// filmTestDelay is zero except in the desktop QA build (see video_qa.go).
var filmTestDelay time.Duration

// filmTestNoFFmpeg makes the program behave as if it had no ffmpeg; only the desktop QA sets it.
var filmTestNoFFmpeg bool

// filmOutput is what a finished film is.
type filmOutput struct {
	Width, Height int
	Seconds       float64
	Bytes         int64
	Captions      int
}

// filmGeometry is the size of the film: that of its first clip, made even.
func filmGeometry(first clipInfo) (int, int, error) {
	w, h := first.Width&^1, first.Height&^1
	if w < 16 || h < 16 {
		return 0, 0, errors.New("no size")
	}
	return w, h, nil
}

// framesOf is the number of frames a clip takes in the film.
func framesOf(seconds float64) int { return max(1, int(math.Round(seconds*filmFPS))) }

func (s *Service) makeFilm(ctx context.Context, f Film, st *Store, root, programDir string) (filmOutput, error) {
	s.mu.Lock()
	ff, why := s.ffmpegLocked(programDir), error(nil)
	if ff == "" {
		why = s.noFFmpegLocked()
	}
	s.mu.Unlock()
	if why != nil {
		return filmOutput{}, why
	}
	// Every clip: where it is, how long, how big, where it speaks.
	paths := make([]string, len(f.Shots))
	infos := make([]clipInfo, len(f.Shots))
	for i, sh := range f.Shots {
		p, e := owned(root, clipFile(sh.ClipID))
		if e != nil {
			return filmOutput{}, s.fail("film.err.clipMissing", "n", sh.Order)
		}
		if info, e := os.Stat(p); e != nil || !info.Mode().IsRegular() {
			return filmOutput{}, s.fail("film.err.clipMissing", "n", sh.Order)
		}
		paths[i] = p
		got, e := probeClip(ctx, ff, p)
		if ctx.Err() != nil {
			return filmOutput{}, ctx.Err()
		}
		if e != nil || got.Duration <= 0 {
			return filmOutput{}, s.fail("film.err.clipUnreadable", "n", sh.Order)
		}
		infos[i] = got
		s.film.setProgress(f.ID, filmProgress{Fraction: 0, Stage: "probing"})
	}
	w, h, e := filmGeometry(infos[0])
	if e != nil {
		return filmOutput{}, s.fail("film.err.clipUnreadable", "n", f.Shots[0].Order)
	}
	spec := filmSpec{Width: w, Height: h, Fade: f.Fade, HighProfile: true}
	var caps []Caption
	offset := 0.0
	for i, sh := range f.Shots {
		frames := framesOf(infos[i].Duration)
		length := float64(frames) / filmFPS
		spec.Clips = append(spec.Clips, filmClip{Frames: frames, HasAudio: infos[i].HasAudio})
		caps = append(caps, captionsOfShot(sh.Narration, infos[i], offset, length, f.Fade)...)
		offset += length
	}
	total := spec.seconds()

	// The working folder holds the files the graph reads, named relatively so no
	// path (with a colon, a space or Chinese characters in it) has to be escaped.
	work, e := os.MkdirTemp("", "iw-film-")
	if e != nil {
		return filmOutput{}, s.fail("film.err.work", "error", e)
	}
	defer os.RemoveAll(work)
	title := oneLine(f.Title)
	var burnCaps []Caption
	if f.Subtitles {
		burnCaps = caps
	}
	if len(burnCaps) > 0 || title != "" {
		spec.Overlay = true
		if e = os.WriteFile(filepath.Join(work, "sub.ass"), []byte(writeASS(burnCaps, title, w, h)), 0o600); e != nil {
			return filmOutput{}, s.fail("film.err.work", "error", e)
		}
	}
	music := ""
	if f.MusicID != "" && f.MusicVolume > 0 {
		s.mu.Lock()
		var m MusicFile
		got := st.Get("music", f.MusicID, &m) == nil && musicFileOK(m)
		s.mu.Unlock()
		p := ""
		if got {
			p, _ = owned(root, m.File)
		}
		if info, e := os.Stat(p); !got || p == "" || e != nil || !info.Mode().IsRegular() {
			return filmOutput{}, s.fail("canvas.film.musicMissing")
		}
		music = p
		spec.Music, spec.MusicInput, spec.MusicVolume = true, len(paths), float64(f.MusicVolume)/100
	}
	// Desktop QA only: a film waits (and says how far it is) before ffmpeg runs.
	if filmTestDelay > 0 {
		start := time.Now()
		for time.Since(start) < filmTestDelay {
			s.film.setProgress(f.ID, filmProgress{Fraction: 0.5 * float64(time.Since(start)) / float64(filmTestDelay), Stage: "encoding"})
			select {
			case <-ctx.Done():
				return filmOutput{}, ctx.Err()
			case <-time.After(50 * time.Millisecond):
			}
		}
	}
	graph := spec.graph()
	if e = os.WriteFile(filepath.Join(work, "graph.txt"), []byte(graph), 0o600); e != nil {
		return filmOutput{}, s.fail("film.err.work", "error", e)
	}

	films := filepath.Join(root, filmDir)
	if e = os.MkdirAll(films, 0o700); e != nil {
		return filmOutput{}, s.fail("film.err.work", "error", e)
	}
	partial := filepath.Join(films, ".partial-"+f.ID+".mp4")
	defer os.Remove(partial)
	args := spec.args(paths, music, partial)
	_ = st.appendLog("info", "film", f.ID, s.msg("film.log.command", "command", quoteArgs(ff, args), "graph", graph))
	s.film.setProgress(f.ID, filmProgress{Stage: "encoding"})
	res, runErr := ffmpegRun{Exe: ff, Dir: work, Args: args, Progress: func(sec float64) {
		s.film.setProgress(f.ID, filmProgress{Fraction: math.Min(0.99, sec/total), Stage: "encoding"})
	}}.run(ctx)
	if ctx.Err() != nil {
		return filmOutput{}, ctx.Err()
	}
	if runErr != nil && spec.HighProfile {
		_ = st.appendLog("info", "film", f.ID, s.msg("film.log.output", "output", strings.TrimSpace(res.Stderr)))
		spec.HighProfile = false
		args = spec.args(paths, music, partial)
		_ = st.appendLog("info", "film", f.ID, s.msg("film.log.command", "command", quoteArgs(ff, args), "graph", graph))
		res, runErr = ffmpegRun{Exe: ff, Dir: work, Args: args, Progress: func(sec float64) {
			s.film.setProgress(f.ID, filmProgress{Fraction: math.Min(0.99, sec/total), Stage: "encoding"})
		}}.run(ctx)
		if ctx.Err() != nil {
			return filmOutput{}, ctx.Err()
		}
	}
	if runErr != nil {
		_ = st.appendLog("error", "film", f.ID, s.msg("film.log.output", "output", strings.TrimSpace(res.Stderr)))
		if mentionsEncoder(res.Stderr) {
			return filmOutput{}, s.fail("film.err.encoderMissing")
		}
		return filmOutput{}, s.fail("film.err.encode", "reason", shortFFmpegError(res.Stderr))
	}
	_ = st.appendLog("info", "film", f.ID, s.msg("film.log.output", "output", lastLines(res.Stderr, 4)))
	info, e := os.Stat(partial)
	if e != nil || info.Size() == 0 {
		return filmOutput{}, s.fail("film.err.noOutput")
	}
	head, e := probeHeader(ctx, ff, partial)
	if ctx.Err() != nil {
		return filmOutput{}, ctx.Err()
	}
	if e != nil || head.Duration <= 0 {
		return filmOutput{}, s.fail("film.err.noOutput")
	}
	// The captions first, then the video: a finished film always has both.
	srt, e := owned(root, filmFile(f.ID, ".srt"))
	if e != nil {
		return filmOutput{}, e
	}
	if e = atomicWrite(srt, []byte(writeSRT(caps))); e != nil {
		return filmOutput{}, s.fail("film.err.work", "error", e)
	}
	final := filepath.Join(films, f.ID+".mp4")
	if e = os.Rename(partial, final); e != nil {
		os.Remove(srt)
		return filmOutput{}, s.fail("film.err.work", "error", e)
	}
	return filmOutput{Width: w, Height: h, Seconds: head.Duration, Bytes: info.Size(), Captions: len(caps)}, nil
}

// mentionsEncoder says whether an ffmpeg failure is about the H.264 encoder of
// Windows (it is missing on Windows N editions without the Media Feature Pack).
func mentionsEncoder(tail string) bool {
	l := strings.ToLower(tail)
	return strings.Contains(l, "h264_mf") && (strings.Contains(l, "error") || strings.Contains(l, "could not") || strings.Contains(l, "failed") || strings.Contains(l, "unknown encoder") || strings.Contains(l, "not found"))
}

// shortFFmpegError extracts a concise single-line reason from ffmpeg's stderr
// for the card, leaving the full output in the log.
func shortFFmpegError(stderr string) string {
	lines := strings.Split(strings.ReplaceAll(strings.ReplaceAll(stderr, "\r\n", "\n"), "\r", "\n"), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" || line == "Conversion failed!" || strings.HasPrefix(line, "Error exiting") || strings.HasPrefix(line, "Exiting") || strings.HasPrefix(line, "frame=") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			if close := strings.Index(line, "] "); close > 0 && strings.Contains(line[:close], "@") {
				line = strings.TrimSpace(line[close+2:])
			}
		}
		if line == "" {
			continue
		}
		rs := []rune(line)
		if len(rs) > 140 {
			return string(rs[:137]) + "..."
		}
		return line
	}
	return "ffmpeg error"
}
