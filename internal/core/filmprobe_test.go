//go:build filmprobe

// Film probe (milestone 4, 0.9.3): the program's own film code on the two clips
// the real video service made in the milestone 3 probe, with their narration, an
// opening title, subtitles, the fade transition and a background music made here
// with ffmpeg. Nothing is sent anywhere and nothing is billed. Results in
// <root>/probe/: m4-film.mp4, m4-film.srt, m4-music.wav, m4-film-sheet.jpg (one
// frame a second) and m4-film-report.txt.
//
//	IW_PROBE_ROOT  the canvas test data directory (default ../../.local/canvas-data)
//	IW_FFMPEG      ffmpeg.exe (default ../../.tools/ffmpeg/bin/ffmpeg.exe)
//
//	.tools/go/bin/go.exe test -tags filmprobe -run TestFilmProbe -v ./internal/core
package core

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFilmProbe(t *testing.T) {
	root := os.Getenv("IW_PROBE_ROOT")
	if root == "" {
		root = filepath.Join("..", "..", ".local", "canvas-data")
	}
	if !strings.Contains(strings.ToLower(root), "canvas-data") {
		t.Fatal("IW_PROBE_ROOT must be the canvas test data directory")
	}
	probe := filepath.Join(root, "probe")
	ff := os.Getenv(ffmpegEnv)
	if ff == "" {
		ff = filepath.Join("..", "..", ".tools", "ffmpeg", "bin", "ffmpeg.exe")
	}
	ff, e := filepath.Abs(ff)
	if e != nil {
		t.Fatal(e)
	}
	t.Setenv(ffmpegEnv, ff)
	clips := []string{filepath.Join(probe, "m3-20261126-004317-1.mp4"), filepath.Join(probe, "m3-20261126-004317-2.mp4")}
	// The narration of the two shots of the milestone 3 probe (see clipprobe_test.go).
	narrations := []string{"清晨的海边，一只小狗在沙滩上奔跑。", "它回头望向远方，尾巴摇得很快。"}
	for _, c := range clips {
		if _, e := os.Stat(c); e != nil {
			t.Fatal("the real clips are missing:", e)
		}
	}

	// A soft chord as the music: four sine tones, slowly swelling, low-passed.
	music := filepath.Join(probe, "m4-music.wav")
	run(t, ff, "-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "sine=f=220:d=20:r=44100", "-f", "lavfi", "-i", "sine=f=277.18:d=20:r=44100",
		"-f", "lavfi", "-i", "sine=f=329.63:d=20:r=44100", "-f", "lavfi", "-i", "sine=f=440:d=20:r=44100",
		"-filter_complex", "[0][1][2][3]amix=inputs=4:normalize=0,tremolo=f=0.3:d=0.4,lowpass=f=1800,volume=0.6,aformat=channel_layouts=stereo,afade=t=in:d=2,afade=t=out:st=18:d=2",
		music)

	dir, e := os.MkdirTemp("", "iw-filmprobe-")
	if e != nil {
		t.Fatal(e)
	}
	defer os.RemoveAll(dir)
	s, e := NewService(filepath.Join(dir, "data"))
	if e != nil {
		t.Fatal(e)
	}
	defer s.Dispose()
	s.Start(nil)
	canvas, e := s.CreateCanvas("成片实测")
	if e != nil {
		t.Fatal(e)
	}
	script := scriptCard("s1", strings.Join(narrations, ""))
	canvas.Cards = []CanvasCard{script}
	for i, n := range narrations {
		shot := shotCard(fmt.Sprintf("h%d", i+1), "s1", i+1)
		shot.Narration = n
		id := fmt.Sprintf("probeclip%d", i+1)
		data, e := os.ReadFile(clips[i])
		if e != nil {
			t.Fatal(e)
		}
		if e = os.WriteFile(filepath.Join(s.Root(), clipFile(id)), data, 0o600); e != nil {
			t.Fatal(e)
		}
		s.mu.Lock()
		s.store.Put("video_task", id, VideoTask{ID: id, RequestID: id, CanvasID: canvas.ID, CardID: shot.ID, Status: "succeeded", File: clipFile(id), Bytes: int64(len(data)), Seconds: 5 + i, CreatedAt: Now(), UpdatedAt: Now()})
		s.mu.Unlock()
		shot.Clips = []string{id}
		canvas.Cards = append(canvas.Cards, shot)
	}
	m, e := s.ImportMusic(music)
	if e != nil {
		t.Fatal(e)
	}
	vol := 30
	canvas.Cards = append(canvas.Cards, CanvasCard{ID: "f1", Kind: "film", X: 0, Y: 900, W: 380, H: 620, ScriptID: "s1",
		Title: "海边的小狗", MusicID: m.ID, MusicName: m.Name, MusicVolume: &vol})
	if canvas, e = s.SaveCanvas(canvas); e != nil {
		t.Fatal(e)
	}
	started := time.Now()
	st, e := s.StartFilm(canvas.ID, "f1")
	if e != nil {
		t.Fatal(e)
	}
	var done FilmState
	for time.Since(started) < 2*time.Minute {
		states, _ := s.CanvasFilmStates([]string{st.ID})
		done = states[0]
		if done.State != "queued" && done.State != "running" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if done.State != "done" {
		t.Fatalf("the film did not finish: %+v", done)
	}
	made := time.Since(started)
	outMP4, outSRT := filepath.Join(probe, "m4-film.mp4"), filepath.Join(probe, "m4-film.srt")
	if e = s.ExportFilmToPath(st.ID, "mp4", outMP4); e != nil {
		t.Fatal(e)
	}
	if e = s.ExportFilmToPath(st.ID, "srt", outSRT); e != nil {
		t.Fatal(e)
	}
	// A contact sheet: one frame a second.
	sheet := filepath.Join(probe, "m4-film-sheet.jpg")
	run(t, ff, "-hide_banner", "-loglevel", "error", "-y", "-i", outMP4, "-vf", "fps=1,scale=240:-1,tile=6x2:padding=4:color=black", "-frames:v", "1", "-q:v", "3", sheet)

	// The report: duration, size, codecs (ffprobe is a tool of the tests only).
	var report strings.Builder
	info, _ := os.Stat(outMP4)
	head, _ := ffmpegRun{Exe: ff, Args: []string{"-hide_banner", "-i", outMP4}}.run(context.Background())
	fmt.Fprintf(&report, "made in %s, %d bytes, %.2f s, %dx%d, %d captions\n", made.Round(10*time.Millisecond), info.Size(), done.Seconds, done.Width, done.Height, done.Captions)
	for _, l := range strings.Split(head.Stderr, "\n") {
		if strings.Contains(l, "Stream #") || strings.Contains(l, "Duration:") {
			report.WriteString(strings.TrimSpace(l) + "\n")
		}
	}
	ffprobe := filepath.Join(filepath.Dir(ff), "ffprobe.exe")
	if b, e := exec.Command(ffprobe, "-v", "error", "-show_entries", "stream=codec_name,codec_type,profile,width,height,r_frame_rate,sample_rate,channels,bit_rate,duration:format=duration,size,bit_rate", "-of", "compact", outMP4).CombinedOutput(); e == nil {
		report.WriteString("ffprobe:\n" + string(b))
	}
	srt, _ := os.ReadFile(outSRT)
	report.WriteString("\n.srt:\n" + string(srt))
	if e = os.WriteFile(filepath.Join(probe, "m4-film-report.txt"), []byte(report.String()), 0o644); e != nil {
		t.Fatal(e)
	}
	t.Log("\n" + report.String())

	// Second verification pass: multilingual opening title (Korean + Vietnamese + Japanese + Chinese)
	// proving libass/DirectWrite renders without tofu boxes.
	canvas, e = s.GetCanvas(canvas.ID)
	if e != nil {
		t.Fatal(e)
	}
	for i := range canvas.Cards {
		if canvas.Cards[i].ID == "f1" {
			canvas.Cards[i].Title = "한국어 제목 Tiếng Việt 日本語 中文"
		}
	}
	if canvas, e = s.SaveCanvas(canvas); e != nil {
		t.Fatal(e)
	}
	started = time.Now()
	st2, e := s.StartFilm(canvas.ID, "f1")
	if e != nil {
		t.Fatal(e)
	}
	var done2 FilmState
	for time.Since(started) < 2*time.Minute {
		states, _ := s.CanvasFilmStates([]string{st2.ID})
		done2 = states[0]
		if done2.State != "queued" && done2.State != "running" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if done2.State != "done" {
		t.Fatalf("the ko-vi film did not finish: %+v", done2)
	}
	koViMP4 := filepath.Join(probe, "m4-film-ko-vi.mp4")
	if e = s.ExportFilmToPath(st2.ID, "mp4", koViMP4); e != nil {
		t.Fatal(e)
	}
	koViSheet := filepath.Join(probe, "m4-film-ko-vi-sheet.jpg")
	run(t, ff, "-hide_banner", "-loglevel", "error", "-y", "-ss", "0.4", "-t", "3", "-i", koViMP4, "-vf", "fps=2,scale=360:-1,tile=3x2:padding=4:color=black", "-frames:v", "1", "-q:v", "2", koViSheet)
}

func run(t *testing.T, exe string, args ...string) {
	t.Helper()
	cmd := exec.Command(exe, args...)
	configureHiddenCommand(cmd)
	if out, e := cmd.CombinedOutput(); e != nil {
		t.Fatalf("%s: %v\n%s", filepath.Base(exe), e, out)
	}
}
