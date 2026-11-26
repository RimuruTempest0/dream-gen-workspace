package core

// The bundled ffmpeg (0.9.3, ADR 0007). The program only ever runs it as a
// separate program of its own: it never shows a window, it can be stopped, and
// what it says is read here. Nothing in this file touches the network.

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// ffmpegEnv names a ffmpeg.exe to use when the program folder has none (used for
// development, the tests and the desktop QA).
const ffmpegEnv = "IW_FFMPEG"

// ffmpegRel is where the full package keeps it, below the program folder.
var ffmpegRel = filepath.Join("ffmpeg", "ffmpeg.exe")

// findFFmpeg is the ffmpeg to run: the one in the program folder, else the one
// named by IW_FFMPEG. "" when there is none.
func findFFmpeg(programDir string) string {
	if programDir != "" {
		p := filepath.Join(programDir, ffmpegRel)
		if info, e := os.Stat(p); e == nil && info.Mode().IsRegular() {
			return p
		}
	}
	if p := os.Getenv(ffmpegEnv); p != "" {
		if info, e := os.Stat(p); e == nil && info.Mode().IsRegular() {
			return p
		}
	}
	return ""
}

// ffmpegRun is one run of ffmpeg: its arguments, the folder it works in (the
// files named relatively in the arguments are there), and what to do with the
// lines of its progress report.
type ffmpegRun struct {
	Exe  string
	Dir  string
	Args []string
	// Progress gets the out_time (seconds) of every progress report; nil when
	// the run has none (-progress is not asked for).
	Progress func(seconds float64)
}

// ffmpegResult is what a run said on stderr (the last part only, which is where
// the reason of a failure is) and whether it ended by itself with exit code 0.
type ffmpegResult struct {
	Stderr string
	Tail   string
}

// tailLimit is how much of stderr is kept.
const tailLimit = 24 << 10

// tailBuffer keeps the end of what is written to it.
type tailBuffer struct {
	mu  sync.Mutex
	buf []byte
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	if len(t.buf) > 2*tailLimit {
		t.buf = append([]byte(nil), t.buf[len(t.buf)-tailLimit:]...)
	}
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	b := t.buf
	if len(b) > tailLimit {
		b = b[len(b)-tailLimit:]
	}
	return string(b)
}

// run starts ffmpeg and waits for it. A cancelled ctx stops it (the process is
// killed). The stderr that was read is returned also when the run failed.
func (r ffmpegRun) run(ctx context.Context) (ffmpegResult, error) {
	cmd := exec.CommandContext(ctx, r.Exe, r.Args...)
	cmd.Dir = r.Dir
	configureHiddenCommand(cmd)
	var errs tailBuffer
	cmd.Stderr = &errs
	var out io.ReadCloser
	if r.Progress != nil {
		var e error
		if out, e = cmd.StdoutPipe(); e != nil {
			return ffmpegResult{}, e
		}
	}
	if e := cmd.Start(); e != nil {
		return ffmpegResult{}, e
	}
	done := make(chan struct{})
	if out != nil {
		go func() {
			defer close(done)
			sc := bufio.NewScanner(out)
			for sc.Scan() {
				if v, ok := strings.CutPrefix(sc.Text(), "out_time_us="); ok {
					if us, e := strconv.ParseInt(strings.TrimSpace(v), 10, 64); e == nil && us >= 0 {
						r.Progress(float64(us) / 1e6)
					}
				}
			}
		}()
	} else {
		close(done)
	}
	<-done
	e := cmd.Wait()
	res := ffmpegResult{Stderr: errs.String()}
	if e != nil && ctx.Err() != nil {
		return res, ctx.Err()
	}
	return res, e
}

// ---- what a clip is --------------------------------------------------------------------

// clipInfo is what is learned about a video file before it is joined: how long
// it is, how big, whether it has a sound track, and where the speech is (the
// first and the last moment that are not silent; -1 when that could not be told).
type clipInfo struct {
	Duration  float64
	Width     int
	Height    int
	HasAudio  bool
	SpeechOn  float64
	SpeechOff float64
}

var (
	durationLine = regexp.MustCompile(`Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)`)
	videoLine    = regexp.MustCompile(`Stream #\d+:\d+[^:]*: Video:.*?,\s*(\d{2,5})x(\d{2,5})`)
	audioLine    = regexp.MustCompile(`Stream #\d+:\d+[^:]*: Audio:`)
	silenceStart = regexp.MustCompile(`silence_start:\s*(-?\d+(?:\.\d+)?)`)
	silenceEnd   = regexp.MustCompile(`silence_end:\s*(-?\d+(?:\.\d+)?)`)
)

// parseClipInfo reads the header ffmpeg prints about an input (what "ffmpeg -i"
// says before it complains that there is no output) and, when silencedetect ran,
// its lines. The speech is what remains after the silence at the start and at
// the end; where there is no such silence (or nothing could be told) the fields
// are -1.
func parseClipInfo(stderr string) (clipInfo, error) {
	info := clipInfo{SpeechOn: -1, SpeechOff: -1}
	m := durationLine.FindStringSubmatch(stderr)
	if m == nil {
		return info, errors.New("no duration")
	}
	h, _ := strconv.Atoi(m[1])
	mi, _ := strconv.Atoi(m[2])
	sec, _ := strconv.ParseFloat(m[3], 64)
	info.Duration = float64(h*3600+mi*60) + sec
	if v := videoLine.FindStringSubmatch(stderr); v != nil {
		info.Width, _ = strconv.Atoi(v[1])
		info.Height, _ = strconv.Atoi(v[2])
	}
	info.HasAudio = audioLine.MatchString(stderr)
	return info, nil
}

// applySilence sets SpeechOn and SpeechOff from silencedetect's lines: the end
// of a silence that begins at the very start, and the start of a silence that
// runs to the very end. Silences in between (pauses) are part of the speech.
func (c *clipInfo) applySilence(stderr string) {
	type span struct{ from, to float64 }
	var spans []span
	open := -1.0
	for _, line := range strings.Split(stderr, "\n") {
		if m := silenceStart.FindStringSubmatch(line); m != nil {
			open, _ = strconv.ParseFloat(m[1], 64)
		}
		if m := silenceEnd.FindStringSubmatch(line); m != nil {
			to, _ := strconv.ParseFloat(m[1], 64)
			if open >= 0 || len(spans) == 0 {
				from := open
				if from < 0 {
					from = 0
				}
				spans = append(spans, span{from, to})
			}
			open = -1
		}
	}
	// A silence that was still open when the file ended has no silence_end.
	if open >= 0 {
		spans = append(spans, span{open, c.Duration})
	}
	for _, sp := range spans {
		if sp.from <= 0.05 && sp.to > 0 {
			c.SpeechOn = sp.to
		}
		if sp.to >= c.Duration-0.1 && sp.from > 0.05 {
			c.SpeechOff = sp.from
		}
	}
}

// probeHeader asks ffmpeg about a file: its size, whether it has a sound track,
// and how long it is.
func probeHeader(ctx context.Context, exe, path string) (clipInfo, error) {
	head, _ := ffmpegRun{Exe: exe, Args: []string{"-hide_banner", "-nostdin", "-i", path}}.run(ctx)
	if ctx.Err() != nil {
		return clipInfo{}, ctx.Err()
	}
	return parseClipInfo(head.Stderr)
}

// probeClip is probeHeader and, when there is sound, where the speech is.
func probeClip(ctx context.Context, exe, path string) (clipInfo, error) {
	info, e := probeHeader(ctx, exe, path)
	if e != nil {
		return clipInfo{}, e
	}
	if info.HasAudio {
		res, _ := ffmpegRun{Exe: exe, Args: []string{"-hide_banner", "-nostdin", "-i", path, "-vn", "-af", "silencedetect=noise=-35dB:d=0.2", "-f", "null", "-"}}.run(ctx)
		if ctx.Err() != nil {
			return clipInfo{}, ctx.Err()
		}
		info.applySilence(res.Stderr)
	}
	return info, nil
}

// lastLines is the last n lines of text, trimmed (the reason of a failure is
// there).
func lastLines(text string, n int) string {
	text = strings.TrimSpace(strings.ReplaceAll(text, "\r\n", "\n"))
	lines := strings.Split(text, "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}

// quoteArgs shows a command line for the log (arguments with spaces in quotes).
func quoteArgs(exe string, args []string) string {
	var b bytes.Buffer
	b.WriteString(exe)
	for _, a := range args {
		b.WriteByte(' ')
		if strings.ContainsAny(a, " \t\"") {
			b.WriteString(strconv.Quote(a))
		} else {
			b.WriteString(a)
		}
	}
	return b.String()
}
