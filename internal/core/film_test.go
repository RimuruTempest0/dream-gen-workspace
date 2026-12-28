package core

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

// ---- the filter graph and the arguments (text only) ----------------------------------------------

func TestFilmGraphForTheCombinations(t *testing.T) {
	base := filmSpec{Width: 768, Height: 1376, Clips: []filmClip{{Frames: 197, HasAudio: true}, {Frames: 155, HasAudio: false}}}
	cut := base
	g := cut.graph()
	for _, want := range []string{
		"[0:v:0]scale=768:1376:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=768:1376:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30,tpad=stop_mode=clone:stop=-1,trim=end_frame=197,setpts=PTS-STARTPTS[v0]",
		"[0:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=6.56667,atrim=end=6.56667,asetpts=PTS-STARTPTS[a0]",
		// A clip without a sound track gets the same length of silence.
		"anullsrc=r=48000:cl=stereo:d=5.16667,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[a1]",
		"[v0][a0][v1][a1]concat=n=2:v=1:a=1[vc][ac]",
		"[vc]format=nv12[vout]",
		"[ac]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]",
	} {
		if !strings.Contains(g, want) {
			t.Errorf("the graph of a hard cut lacks %q:\n%s", want, g)
		}
	}
	if strings.Contains(g, "fade") || strings.Contains(g, "subtitles") || strings.Contains(g, "drawtext") || strings.Contains(g, "sidechain") {
		t.Errorf("a plain film has no fade, subtitles, title or music:\n%s", g)
	}
	// The fade goes through black: 0.3 s in and out of every clip, picture and sound.
	fade := base
	fade.Fade = true
	g = fade.graph()
	for _, want := range []string{
		"setpts=PTS-STARTPTS,fade=t=in:st=0:d=0.3,fade=t=out:st=6.26667:d=0.3[v0]",
		"asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.3,afade=t=out:st=6.26667:d=0.3[a0]",
		"asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.3,afade=t=out:st=4.86667:d=0.3[a1]",
	} {
		if !strings.Contains(g, want) {
			t.Errorf("the fading graph lacks %q:\n%s", want, g)
		}
	}
	// Overlay (captions and/or title via ASS) and music (narration-only loudnorm + limiter).
	full := fade
	full.Overlay, full.HighProfile = true, true
	full.Music, full.MusicInput, full.MusicVolume = true, 2, 0.3
	g = full.graph()
	for _, want := range []string{
		"[vc]subtitles=sub.ass,format=nv12[vout]",
		"[ac]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,asplit=2[nar][sc]",
		"[2:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=11.73333,asetpts=PTS-STARTPTS,volume=0.3,afade=t=in:st=0:d=1,afade=t=out:st=9.73333:d=2[mus]",
		"[mus][sc]sidechaincompress=",
		"[nar][duck]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:attack=5:release=50:level=disabled,aresample=48000[aout]",
	} {
		if !strings.Contains(g, want) {
			t.Errorf("the full graph lacks %q:\n%s", want, g)
		}
	}
	if strings.Contains(g, "drawtext") {
		t.Errorf("drawtext must not appear in graph:\n%s", g)
	}
	args := full.args([]string{`D:\数据 文件\a.mp4`, `D:\数据 文件\b.mp4`}, `D:\音乐\m.mp3`, `D:\out.mp4`)
	joined := strings.Join(args, " ")
	for _, want := range []string{"-nostdin", "-progress pipe:1", `-i D:\数据 文件\a.mp4`, `-stream_loop -1 -i D:\音乐\m.mp3`, "-/filter_complex graph.txt",
		"-c:v h264_mf -profile:v 100 -b:v 6000000", "-c:a aac -b:a 192k -ar 48000 -ac 2", "-movflags +faststart", "-t 11.73333", `-f mp4 D:\out.mp4`} {
		if !strings.Contains(joined, want) {
			t.Errorf("the arguments lack %q:\n%s", want, joined)
		}
	}
	// The music comes after the clips, so its input number is the number of clips.
	if strings.Index(joined, "-i D:\\数据 文件\\b.mp4") > strings.Index(joined, "m.mp3") {
		t.Error("the music must be the last input")
	}
	full.HighProfile = false
	if joinedNoProf := strings.Join(full.args([]string{"a.mp4"}, "m.mp3", "out.mp4"), " "); strings.Contains(joinedNoProf, "-profile:v") {
		t.Error("fallback args must omit -profile:v")
	}
}

func TestFilmSizesAndBitrates(t *testing.T) {
	if b := bitrate(768, 1376); b != 6_000_000 {
		t.Fatal(b)
	}
	if b := bitrate(160, 90); b != minBitrate {
		t.Fatal(b)
	}
	if b := bitrate(7680, 4320); b != maxBitrate {
		t.Fatal(b)
	}
	// A title is 7% of the height; a long one is made smaller to fit 90% of the width.
	if got := titleFontSize("清晨", 768, 1376); got != 96 {
		t.Fatal(got)
	}
	long := strings.Repeat("海", 12)
	if got := titleFontSize(long, 768, 1376); got != 57 || got*12 > 768*9/10 {
		t.Fatal(got)
	}
	if got := titleFontSize(strings.Repeat("海", 400), 768, 1376); got != 12 {
		t.Fatal(got)
	}
	if w, h, e := filmGeometry(clipInfo{Width: 769, Height: 1377}); e != nil || w != 768 || h != 1376 {
		t.Fatal(w, h, e)
	}
	if _, _, e := filmGeometry(clipInfo{}); e == nil {
		t.Fatal("no size, and it said yes")
	}
	if framesOf(6.58) != 197 || framesOf(0) != 1 {
		t.Fatal(framesOf(6.58), framesOf(0))
	}
}

// ---- running ffmpeg on small test clips ------------------------------------------------------------

// testFFmpeg is the ffmpeg of the tests: IW_FFMPEG, or the one of the development tools.
func testFFmpeg(t testing.TB) string {
	t.Helper()
	p := os.Getenv(ffmpegEnv)
	if p == "" {
		p = filepath.Join("..", "..", ".tools", "ffmpeg", "bin", "ffmpeg.exe")
	}
	if info, e := os.Stat(p); e != nil || !info.Mode().IsRegular() {
		t.Skip("no ffmpeg for the tests (set IW_FFMPEG)")
	}
	abs, e := filepath.Abs(p)
	if e != nil {
		t.Fatal(e)
	}
	t.Setenv(ffmpegEnv, abs)
	return abs
}

// makeTestClip makes a small clip with ffmpeg: size, seconds, and a sound track
// (silent for the first lead seconds, then a tone) or none.
func makeTestClip(t testing.TB, ff, path string, w, h int, seconds, lead float64, audio bool) {
	t.Helper()
	args := []string{"-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", fmt.Sprintf("testsrc2=size=%dx%d:rate=24:duration=%g", w, h, seconds)}
	if audio {
		args = append(args, "-f", "lavfi", "-i", fmt.Sprintf("sine=frequency=440:sample_rate=32000:duration=%g,adelay=%d|%d,apad=whole_dur=%g", seconds-lead-0.5, int(lead*1000), int(lead*1000), seconds))
	}
	args = append(args, "-c:v", "mpeg4", "-q:v", "5", "-pix_fmt", "yuv420p")
	if audio {
		args = append(args, "-c:a", "aac", "-b:a", "64k", "-shortest")
	}
	args = append(args, path)
	cmd := exec.Command(ff, args...)
	configureHiddenCommand(cmd)
	if out, e := cmd.CombinedOutput(); e != nil {
		t.Fatalf("test clip: %v\n%s", e, out)
	}
}

type filmSetup struct {
	s       *Service
	canvas  Canvas
	script  CanvasCard
	film    CanvasCard
	shotIDs []string
	clips   []string
}

// filmCanvas makes a canvas with one script of n shots, each with a finished
// clip (made by ffmpeg, in the data folder) and a 成片 card.
func filmCanvas(t *testing.T, s *Service, ff string, sizes [][2]int, audio []bool, narrations []string, seconds float64) filmSetup {
	t.Helper()
	c := newCanvas(t, s, "成片画布")
	script := scriptCard("s1", strings.Join(narrations, ""))
	c.Cards = []CanvasCard{script}
	var shotIDs, clips []string
	for i, n := range narrations {
		shot := shotCard(fmt.Sprintf("h%d", i+1), "s1", i+1)
		shot.Narration = n
		id := fmt.Sprintf("clip%d", i+1)
		path := filepath.Join(s.Root(), clipFile(id))
		makeTestClip(t, ff, path, sizes[i][0], sizes[i][1], seconds, 0.4, audio[i])
		info, _ := os.Stat(path)
		s.mu.Lock()
		s.store.Put("video_task", id, VideoTask{ID: id, RequestID: id, CanvasID: c.ID, CardID: shot.ID, Status: "succeeded", File: clipFile(id), Bytes: info.Size(), Seconds: int(seconds), CreatedAt: Now(), UpdatedAt: Now()})
		s.mu.Unlock()
		shot.Clips = []string{id}
		c.Cards = append(c.Cards, shot)
		shotIDs = append(shotIDs, shot.ID)
		clips = append(clips, id)
	}
	film := CanvasCard{ID: "f1", Kind: "film", X: 0, Y: 900, W: 380, H: 420, ScriptID: "s1"}
	c.Cards = append(c.Cards, film)
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	return filmSetup{s: s, canvas: saved, script: script, film: film, shotIDs: shotIDs, clips: clips}
}

func (f filmSetup) waitFilm(t *testing.T, id, state string) FilmState {
	t.Helper()
	var last FilmState
	deadline := time.Now().Add(60 * time.Second)
	for time.Now().Before(deadline) {
		states, e := f.s.CanvasFilmStates([]string{id})
		if e != nil {
			t.Fatal(e)
		}
		last = states[0]
		if last.State == state {
			return last
		}
		if last.State == "failed" || last.State == "canceled" || last.State == "done" {
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	t.Fatalf("film %s is %+v, want %s", id, last, state)
	return last
}

func probeFile(t *testing.T, ff, path string) clipInfo {
	t.Helper()
	info, e := probeHeader(context.Background(), ff, path)
	if e != nil {
		t.Fatal(e)
	}
	return info
}

func TestFilmIsMadeFromClipsOfDifferentSizesAndSoundTracks(t *testing.T) {
	ff := testFFmpeg(t)
	s := testService(t)
	s.Start(nil)
	f := filmCanvas(t, s, ff, [][2]int{{320, 568}, {480, 270}, {320, 568}}, []bool{true, false, true},
		[]string{"清晨的海边，一只小狗在沙滩上奔跑。", "它回头望向远方。", "The dog is happy."}, 2.5)
	// The card's settings: a title, the fade, subtitles on (the defaults).
	canvas := f.canvas
	for i := range canvas.Cards {
		if canvas.Cards[i].ID == "f1" {
			canvas.Cards[i].Title = "海边的小狗 Dog"
		}
	}
	canvas, e := s.SaveCanvas(canvas)
	if e != nil {
		t.Fatal(e)
	}
	plan, e := s.PlanFilm(canvas.ID, "f1")
	if e != nil || !plan.FFmpeg || plan.Shots != 3 || plan.WithClip != 3 || len(plan.Missing) != 0 || plan.MusicMissing {
		t.Fatal(plan, e)
	}
	st, e := s.StartFilm(canvas.ID, "f1")
	if e != nil || st.State != "queued" && st.State != "running" {
		t.Fatal(st, e)
	}
	// A second request for the same card is refused while this one is under way.
	if _, e = s.StartFilm(canvas.ID, "f1"); e == nil || !strings.Contains(e.Error(), "正在拼成片") {
		t.Fatal(e)
	}
	done := f.waitFilm(t, st.ID, "done")
	// The length is the sum of the clips (3 x 2.5 s, to the frame), the size is the first clip's.
	if done.Seconds < 7.4 || done.Seconds > 7.6 || done.Width != 320 || done.Height != 568 || done.Bytes <= 0 || done.Shots != 3 || done.Captions < 3 || done.Title != "海边的小狗 Dog" || !done.Fade || !done.Subtitles {
		t.Fatal(done)
	}
	out := filepath.Join(s.Root(), filmFile(st.ID, ".mp4"))
	info := probeFile(t, ff, out)
	if info.Duration < 7.4 || info.Duration > 7.6 || info.Width != 320 || info.Height != 568 || !info.HasAudio {
		t.Fatal("output:", info)
	}
	head, _ := ffmpegRun{Exe: ff, Args: []string{"-hide_banner", "-i", out}}.run(context.Background())
	for _, want := range []string{"Video: h264", "Audio: aac", "48000 Hz", "stereo", "30 fps"} {
		if !strings.Contains(head.Stderr, want) {
			t.Errorf("the film lacks %q:\n%s", want, head.Stderr)
		}
	}
	// The .srt has the same lines as the picture: UTF-8 BOM, numbered, with times, taken from the narration.
	srt, e := os.ReadFile(filepath.Join(s.Root(), filmFile(st.ID, ".srt")))
	if e != nil {
		t.Fatal(e)
	}
	if !bytes.HasPrefix(srt, []byte{0xef, 0xbb, 0xbf}) {
		t.Fatal("the .srt lacks UTF-8 BOM")
	}
	text := string(srt)
	for _, want := range []string{"1\r\n00:00:00,", "清晨的海边，一只小狗在沙滩上奔跑", "它回头望向远方", "The dog is happy"} {
		if !strings.Contains(text, want) {
			t.Errorf("the .srt lacks %q:\n%s", want, text)
		}
	}
	// No half-made file and no working folder is left.
	entries, _ := os.ReadDir(filepath.Join(s.Root(), filmDir))
	for _, d := range entries {
		if strings.HasPrefix(d.Name(), ".partial-") {
			t.Errorf("left behind: %s", d.Name())
		}
	}
	// The log has the command and the graph.
	logs, _ := s.ListLogs("", "film", "", 0, 50)
	var all string
	for _, l := range logs.Items {
		all += l.Message + "\n"
	}
	for _, want := range []string{"h264_mf", "-/filter_complex", "concat=n=3", "subtitles=sub.ass"} {
		if !strings.Contains(all, want) {
			t.Errorf("the log lacks %q", want)
		}
	}
	// The second film of the card can be asked for now.
	if _, e = s.StartFilm(canvas.ID, "f1"); e != nil {
		t.Fatal(e)
	}
}

func TestFilmWithMusicIsMixedAndTheSubtitlesCanBeLeftOut(t *testing.T) {
	ff := testFFmpeg(t)
	s := testService(t)
	s.Start(nil)
	f := filmCanvas(t, s, ff, [][2]int{{240, 426}, {240, 426}}, []bool{true, true}, []string{"第一句。", "第二句。"}, 2)
	// A music file of the customer's: a tone made by ffmpeg.
	musicPath := filepath.Join(t.TempDir(), "音乐 文件.mp3")
	cmd := exec.Command(ff, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=1", "-c:a", "libmp3lame", musicPath)
	configureHiddenCommand(cmd)
	if out, e := cmd.CombinedOutput(); e != nil {
		t.Skip("cannot make a test mp3:", e, string(out))
	}
	music, e := s.ImportMusic(musicPath)
	if e != nil || music.Name != "音乐 文件.mp3" || music.File != "music/"+music.ID+".mp3" {
		t.Fatal(music, e)
	}
	canvas := f.canvas
	vol := 50
	for i := range canvas.Cards {
		if canvas.Cards[i].ID == "f1" {
			canvas.Cards[i].MusicID, canvas.Cards[i].MusicName, canvas.Cards[i].MusicVolume = music.ID, music.Name, &vol
			canvas.Cards[i].Subtitles, canvas.Cards[i].Transition = subtitlesOff, transitionCut
		}
	}
	canvas, e = s.SaveCanvas(canvas)
	if e != nil {
		t.Fatal(e)
	}
	st, e := s.StartFilm(canvas.ID, "f1")
	if e != nil {
		t.Fatal(e)
	}
	done := f.waitFilm(t, st.ID, "done")
	// The music (1 s, looped) does not make the film longer: it is the clips' 4 s.
	if done.Seconds < 3.9 || done.Seconds > 4.1 || done.Music != music.Name || done.Fade || done.Subtitles {
		t.Fatal(done)
	}
	// The captions are still written for the .srt, but not burned in.
	if _, e = os.Stat(filepath.Join(s.Root(), filmFile(st.ID, ".srt"))); e != nil {
		t.Fatal(e)
	}
	logs, _ := s.ListLogs("", "film", "", 0, 50)
	for _, l := range logs.Items {
		if strings.Contains(l.Message, "subtitles=sub.ass") {
			t.Error("the subtitles were burned in although they are off")
		}
		if strings.Contains(l.Message, "-stream_loop") && !strings.Contains(l.Message, "sidechaincompress") {
			t.Error("the music is not lowered under the narration")
		}
	}
	// The file the music import refuses.
	for name, path := range map[string]string{"wrong kind": filepath.Join(t.TempDir(), "x.txt"), "missing": filepath.Join(t.TempDir(), "missing.mp3")} {
		if _, e = s.ImportMusic(path); e == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	notMusic := filepath.Join(t.TempDir(), "silent.mp3")
	os.WriteFile(notMusic, []byte("not sound at all"), 0o600)
	if _, e = s.ImportMusic(notMusic); e == nil || !strings.Contains(e.Error(), "读不出声音") {
		t.Fatal(e)
	}
}

func TestFilmRefusesWhatCannotBeMade(t *testing.T) {
	ff := testFFmpeg(t)
	s := testService(t)
	s.Start(nil)
	f := filmCanvas(t, s, ff, [][2]int{{240, 426}, {240, 426}}, []bool{true, true}, []string{"第一句。", "第二句。"}, 2)
	// A shot without a finished clip: the shots are named.
	canvas := f.canvas
	for i := range canvas.Cards {
		if canvas.Cards[i].ID == "h2" {
			canvas.Cards[i].Clips, canvas.Cards[i].ChosenClip = nil, ""
		}
	}
	canvas, e := s.SaveCanvas(canvas)
	if e != nil {
		t.Fatal(e)
	}
	plan, _ := s.PlanFilm(canvas.ID, "f1")
	if plan.WithClip != 1 || len(plan.Missing) != 1 || plan.Missing[0] != 2 {
		t.Fatal(plan)
	}
	if _, e = s.StartFilm(canvas.ID, "f1"); e == nil || !strings.Contains(e.Error(), "1 个镜头还没有可用的片段") || !strings.Contains(e.Error(), "2") {
		t.Fatal(e)
	}
	// A clip whose file is gone counts as missing too.
	for i := range canvas.Cards {
		if canvas.Cards[i].ID == "h2" {
			canvas.Cards[i].Clips = []string{"clip2"}
		}
	}
	if canvas, e = s.SaveCanvas(canvas); e != nil {
		t.Fatal(e)
	}
	os.Remove(filepath.Join(s.Root(), clipFile("clip2")))
	if _, e = s.StartFilm(canvas.ID, "f1"); e == nil {
		t.Fatal("a clip without a file, and it said yes")
	}
	// Not a film card; unknown card; a script with no shots.
	if _, e = s.StartFilm(canvas.ID, "s1"); e == nil {
		t.Fatal("a script is no film card")
	}
	if _, e = s.StartFilm(canvas.ID, "nothing"); e == nil {
		t.Fatal("unknown card")
	}
	// No ffmpeg.
	t.Setenv(ffmpegEnv, filepath.Join(t.TempDir(), "no-ffmpeg.exe"))
	if plan, _ = s.PlanFilm(canvas.ID, "f1"); plan.FFmpeg {
		t.Fatal("ffmpeg found where there is none")
	}
	if _, e = s.StartFilm(canvas.ID, "f1"); e == nil || !strings.Contains(e.Error(), "ffmpeg") || !strings.Contains(e.Error(), "完整包") {
		t.Fatal(e)
	}
	// The music file is gone.
	t.Setenv(ffmpegEnv, ff)
	for i := range canvas.Cards {
		if canvas.Cards[i].ID == "f1" {
			canvas.Cards[i].MusicID, canvas.Cards[i].MusicName = "nomusic", "x.mp3"
		}
		if canvas.Cards[i].ID == "h2" {
			canvas.Cards[i].Clips = nil
		}
	}
	if _, e = s.SaveCanvas(canvas); e != nil {
		t.Fatal(e)
	}
	// (h2 still has no clip, so the shots are what is named first.)
	if plan, _ = s.PlanFilm(canvas.ID, "f1"); !plan.MusicMissing {
		t.Fatal(plan)
	}
}

func TestFilmCanBeCanceledAndLeavesNothingBehind(t *testing.T) {
	ff := testFFmpeg(t)
	s := testService(t)
	s.Start(nil)
	// Four 20-second clips take a while: the film is stopped while it is made.
	f := filmCanvas(t, s, ff, [][2]int{{640, 1136}, {640, 1136}, {640, 1136}, {640, 1136}}, []bool{true, true, true, true}, []string{"一。", "二。", "三。", "四。"}, 20)
	first, e := s.StartFilm(f.canvas.ID, "f1")
	if e != nil {
		t.Fatal(e)
	}
	// A second film (of another card) waits behind the first.
	waitFor(t, "the film to run", func() bool {
		st, _ := s.CanvasFilmStates([]string{first.ID})
		return st[0].State == "running"
	})
	if s.Dashboard2().Active != 1 {
		t.Fatal("a film being made must count as a running task")
	}
	// The data folder cannot be moved or replaced meanwhile.
	if e = s.CreateBackup(filepath.Join(t.TempDir(), "b.zip")); e != nil {
		t.Fatal(e)
	}
	if e = s.RestoreBackup(filepath.Join(t.TempDir(), "none.zip")); e == nil {
		t.Fatal("restore while a film is made:", e)
	}
	if e = s.ChangeDataDirectory(filepath.Join(t.TempDir(), "elsewhere"), func(string) error { return nil }); e == nil {
		t.Fatal("moving the folder while a film is made")
	}
	if e = s.CancelFilm(first.ID); e != nil {
		t.Fatal(e)
	}
	st := f.waitFilm(t, first.ID, "canceled")
	if st.Error == "" {
		t.Fatal(st)
	}
	waitFor(t, "the worker to finish", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.film.running == ""
	})
	entries, _ := os.ReadDir(filepath.Join(s.Root(), filmDir))
	if len(entries) != 0 {
		t.Fatalf("a canceled film left files behind: %v", entries)
	}
	if s.Dashboard2().Active != 0 {
		t.Fatal("nothing runs now")
	}
	// Canceling a film that is over, or unknown, is harmless or refused.
	if e = s.CancelFilm(first.ID); e != nil {
		t.Fatal(e)
	}
	if e = s.CancelFilm("unknown"); e == nil {
		t.Fatal("unknown film")
	}
}

func (s *Service) Dashboard2() Summary {
	r, _ := s.Dashboard()
	return r
}

func TestFilmWaitsForTheFilmBeforeIt(t *testing.T) {
	ff := testFFmpeg(t)
	s := testService(t)
	s.Start(nil)
	f := filmCanvas(t, s, ff, [][2]int{{320, 568}, {320, 568}}, []bool{true, true}, []string{"一。", "二。"}, 2)
	// A second card (another script) on the same canvas.
	canvas := f.canvas
	script2 := scriptCard("s2", "另一篇")
	shot := shotCard("h9", "s2", 1)
	shot.Clips = []string{"clip1"}
	canvas.Cards = append(canvas.Cards, script2, shot, CanvasCard{ID: "f2", Kind: "film", X: 0, Y: 2000, W: 380, H: 420, ScriptID: "s2"})
	canvas, e := s.SaveCanvas(canvas)
	if e != nil {
		t.Fatal(e)
	}
	a, e := s.StartFilm(canvas.ID, "f1")
	if e != nil {
		t.Fatal(e)
	}
	b, e := s.StartFilm(canvas.ID, "f2")
	if e != nil {
		t.Fatal(e)
	}
	if b.State != "queued" || b.Position != 1 {
		// The first may already be done on a fast machine.
		if st, _ := s.CanvasFilmStates([]string{a.ID}); st[0].State == "running" || st[0].State == "queued" {
			t.Fatal("the second film must wait:", b)
		}
	}
	f.waitFilm(t, a.ID, "done")
	f.waitFilm(t, b.ID, "done")
}

// ---- the rest of the program: backup, media, closing, validation --------------------------------

func TestFilmFilesAreServedExportedAndBackedUp(t *testing.T) {
	ff := testFFmpeg(t)
	s := testService(t)
	s.Start(nil)
	f := filmCanvas(t, s, ff, [][2]int{{240, 426}, {240, 426}}, []bool{true, true}, []string{"第一句。", "第二句。"}, 2)
	st, e := s.StartFilm(f.canvas.ID, "f1")
	if e != nil {
		t.Fatal(e)
	}
	f.waitFilm(t, st.ID, "done")
	// Served with Range, and only what is a finished film of the database.
	full := getMedia(s, "GET", "/media/film/"+st.ID)
	want, _ := os.ReadFile(filepath.Join(s.Root(), filmFile(st.ID, ".mp4")))
	if full.Code != 200 || !bytes.Equal(full.Body.Bytes(), want) || full.Header().Get("Content-Type") != "video/mp4" || full.Header().Get("Accept-Ranges") != "bytes" || full.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal(full.Code, full.Header())
	}
	part := getMedia(s, "GET", "/media/film/"+st.ID, "Range", "bytes=10-59")
	if part.Code != 206 || !bytes.Equal(part.Body.Bytes(), want[10:60]) {
		t.Fatal(part.Code, part.Header())
	}
	s.mu.Lock()
	s.store.Put("film", "running1", Film{ID: "running1", Status: "failed"})
	s.mu.Unlock()
	for _, target := range []string{"/media/film/unknown", "/media/film/", "/media/film/../app.db", "/media/film/running1", "/media/film/" + strings.Repeat("a", 70)} {
		if r := getMedia(s, "GET", target); r.Code != 404 {
			t.Errorf("%s answered %d", target, r.Code)
		}
	}
	// The card holds the film and a music file; the backup then has them, stored, and nothing else of the kind.
	musicPath := filepath.Join(t.TempDir(), "m.wav")
	cmd := exec.Command(ff, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=1", musicPath)
	configureHiddenCommand(cmd)
	if out, e := cmd.CombinedOutput(); e != nil {
		t.Fatal(e, string(out))
	}
	music, e := s.ImportMusic(musicPath)
	if e != nil {
		t.Fatal(e)
	}
	stray, e := s.ImportMusic(musicPath)
	if e != nil {
		t.Fatal(e)
	}
	canvas := f.canvas
	for i := range canvas.Cards {
		if canvas.Cards[i].ID == "f1" {
			canvas.Cards[i].Films, canvas.Cards[i].MusicID, canvas.Cards[i].MusicName = []string{st.ID}, music.ID, music.Name
		}
	}
	if canvas, e = s.SaveCanvas(canvas); e != nil {
		t.Fatal(e)
	}
	// Another film nobody holds (a failed try, an earlier one).
	other, e := s.StartFilm(canvas.ID, "f1")
	if e != nil {
		t.Fatal(e)
	}
	f.waitFilm(t, other.ID, "done")
	backup := filepath.Join(t.TempDir(), "backup.zip")
	if e = s.CreateBackup(backup); e != nil {
		t.Fatal(e)
	}
	z, e := zip.OpenReader(backup)
	if e != nil {
		t.Fatal(e)
	}
	defer z.Close()
	names := map[string]uint16{}
	for _, file := range z.File {
		names[file.Name] = file.Method
	}
	if names["films/"+st.ID+".mp4"] != zip.Store || names["music/"+music.ID+".wav"] != zip.Store {
		t.Fatal("the held film and music must be stored:", names)
	}
	if _, ok := names["films/"+st.ID+".srt"]; !ok {
		t.Fatal("the captions are in the backup")
	}
	for name := range names {
		if strings.Contains(name, other.ID) || strings.Contains(name, stray.ID) {
			t.Errorf("a film or music no card holds is in the backup: %s", name)
		}
	}
	// Restoring gives back the held film, served again.
	if e = s.RestoreBackup(backup); e != nil {
		t.Fatal(e)
	}
	if r := getMedia(s, "GET", "/media/film/"+st.ID); r.Code != 200 {
		t.Fatal("restored film:", r.Code)
	}
	if r := getMedia(s, "GET", "/media/film/"+other.ID); r.Code != 404 {
		t.Fatal("a film nobody held is not restored:", r.Code)
	}
	// Export: the video and the captions, with the extension added when it is missing.
	dir := t.TempDir()
	if e = s.ExportFilmToPath(st.ID, "mp4", filepath.Join(dir, "成片 一")); e != nil {
		t.Fatal(e)
	}
	if b, e := os.ReadFile(filepath.Join(dir, "成片 一.mp4")); e != nil || !bytes.Equal(b, want) {
		t.Fatal("exported video differs", e)
	}
	if e = s.ExportFilmToPath(st.ID, "srt", filepath.Join(dir, "字幕.srt")); e != nil {
		t.Fatal(e)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "字幕.srt")); !strings.Contains(string(b), "第一句") {
		t.Fatal(string(b))
	}
	for _, bad := range [][3]string{{st.ID, "avi", filepath.Join(dir, "x.avi")}, {st.ID, "mp4", ""}, {"running1", "mp4", filepath.Join(dir, "y.mp4")}, {"unknown", "mp4", filepath.Join(dir, "z.mp4")}} {
		if e = s.ExportFilmToPath(bad[0], bad[1], bad[2]); e == nil {
			t.Errorf("%v: accepted", bad)
		}
	}
	// Over an existing file: replaced.
	os.WriteFile(filepath.Join(dir, "old.mp4"), []byte("old"), 0o600)
	if e = s.ExportFilmToPath(st.ID, "mp4", filepath.Join(dir, "old.mp4")); e != nil {
		t.Fatal(e)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "old.mp4")); !bytes.Equal(b, want) {
		t.Fatal("the old file was not replaced")
	}
	if p, e := s.FilmFilePath(st.ID); e != nil || filepath.Base(p) != st.ID+".mp4" {
		t.Fatal(p, e)
	}
}

// A finished film is current while a film made now would be the same one.
func TestFilmsCurrentFollowsTheCard(t *testing.T) {
	ff := testFFmpeg(t)
	s := testService(t)
	s.Start(nil)
	f := filmCanvas(t, s, ff, [][2]int{{240, 426}, {240, 426}}, []bool{true, true}, []string{"第一句。", "第二句。"}, 2)
	tone := filepath.Join(t.TempDir(), "tone.wav")
	cmd := exec.Command(ff, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=1", "-c:a", "pcm_s16le", tone)
	configureHiddenCommand(cmd)
	if out, e := cmd.CombinedOutput(); e != nil {
		t.Fatal(e, string(out))
	}
	music, e := s.ImportMusic(tone)
	if e != nil {
		t.Fatal(e)
	}
	// Two more clips, as files the plan takes: a second one of the first shot, and one of a third shot.
	addClip := func(id, shotID string) {
		data, e := os.ReadFile(filepath.Join(s.Root(), clipFile("clip1")))
		if e != nil {
			t.Fatal(e)
		}
		if e = os.WriteFile(filepath.Join(s.Root(), clipFile(id)), data, 0o600); e != nil {
			t.Fatal(e)
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if e = s.store.Put("video_task", id, VideoTask{ID: id, RequestID: id, CanvasID: f.canvas.ID, CardID: shotID, Status: "succeeded", File: clipFile(id), Bytes: int64(len(data)), Seconds: 2, CreatedAt: Now(), UpdatedAt: Now()}); e != nil {
			t.Fatal(e)
		}
	}
	addClip("clip1b", "h1")
	addClip("clip3", "h3")
	card := func(c *Canvas, id string) *CanvasCard {
		for i := range c.Cards {
			if c.Cards[i].ID == id {
				return &c.Cards[i]
			}
		}
		t.Fatal("no card", id)
		return nil
	}
	// Saves the canvas as it is now, changed.
	save := func(change func(c *Canvas)) {
		t.Helper()
		c, e := s.GetCanvas(f.canvas.ID)
		if e != nil {
			t.Fatal(e)
		}
		change(&c)
		if _, e = s.SaveCanvas(c); e != nil {
			t.Fatal(e)
		}
	}
	current := func(ids ...string) []string {
		t.Helper()
		got, e := s.CanvasFilmsCurrent(f.canvas.ID, ids)
		if e != nil || got == nil {
			t.Fatal(got, e)
		}
		return got
	}
	volume := 50
	save(func(c *Canvas) {
		film := card(c, "f1")
		film.Title, film.MusicID, film.MusicName, film.MusicVolume = "海边", music.ID, music.Name, &volume
		card(c, "h1").Clips, card(c, "h1").ChosenClip = []string{"clip1"}, "clip1"
	})
	st, e := s.StartFilm(f.canvas.ID, "f1")
	if e != nil {
		t.Fatal(e)
	}
	// One that is not finished is not in the answer.
	if got := current(st.ID, "nothing"); len(got) != 0 {
		t.Fatal("unfinished:", got)
	}
	f.waitFilm(t, st.ID, "done")
	if got := current(st.ID); len(got) != 1 || got[0] != st.ID {
		t.Fatal("the unchanged card:", got)
	}
	original, e := s.GetCanvas(f.canvas.ID)
	if e != nil {
		t.Fatal(e)
	}
	restore := func() {
		save(func(c *Canvas) {
			c.Cards = append([]CanvasCard(nil), original.Cards...)
		})
	}
	other, off := 60, 0
	third := shotCard("h3", "s1", 3)
	third.Narration, third.Clips = "第三句。", []string{"clip3"}
	for name, change := range map[string]func(c *Canvas){
		"the title":      func(c *Canvas) { card(c, "f1").Title = "海边的一天" },
		"the transition": func(c *Canvas) { card(c, "f1").Transition = transitionCut },
		"the subtitles":  func(c *Canvas) { card(c, "f1").Subtitles = subtitlesOff },
		"no music":       func(c *Canvas) { x := card(c, "f1"); x.MusicID, x.MusicName, x.MusicVolume = "", "", nil },
		"the volume":     func(c *Canvas) { card(c, "f1").MusicVolume = &other },
		"the music off":  func(c *Canvas) { card(c, "f1").MusicVolume = &off },
		"a narration":    func(c *Canvas) { card(c, "h2").Narration = "改过的第二句。" },
		"another clip":   func(c *Canvas) { x := card(c, "h1"); x.Clips, x.ChosenClip = []string{"clip1", "clip1b"}, "clip1b" },
		"a newer clip":   func(c *Canvas) { x := card(c, "h1"); x.Clips, x.ChosenClip = []string{"clip1", "clip1b"}, "" },
		"a shot added":   func(c *Canvas) { c.Cards = append(c.Cards, third) },
		"a shot removed": func(c *Canvas) {
			c.Cards = slices.DeleteFunc(c.Cards, func(x CanvasCard) bool { return x.ID == "h2" })
		},
	} {
		save(change)
		if got := current(st.ID); len(got) != 0 {
			t.Errorf("%s: still current", name)
		}
		restore()
		if got := current(st.ID); len(got) != 1 {
			t.Fatalf("%s undone: not current", name)
		}
	}
	// A newer clip that is not the chosen one changes nothing.
	save(func(c *Canvas) { card(c, "h1").Clips = []string{"clip1", "clip1b"} })
	if got := current(st.ID); len(got) != 1 {
		t.Error("a newer clip beside the chosen one: not current")
	}
	// The chosen clip's file is gone and the plan falls back to the clip the film used.
	save(func(c *Canvas) { card(c, "h1").ChosenClip = "clip1b" })
	if got := current(st.ID); len(got) != 0 {
		t.Error("the other clip chosen: still current")
	}
	if e = os.Remove(filepath.Join(s.Root(), clipFile("clip1b"))); e != nil {
		t.Fatal(e)
	}
	if got := current(st.ID); len(got) != 1 {
		t.Error("the fallback the film used: not current")
	}
	restore()
	// The card's music file is gone: 重拼 would be refused, so nothing is out of date.
	save(func(c *Canvas) {
		x := card(c, "f1")
		x.Title, x.MusicID, x.MusicName = "海边的一天", "nomusic", "x.mp3"
	})
	if got := current(st.ID); len(got) != 1 {
		t.Error("the music file gone: not current")
	}
	restore()
	// No clip left to join: no film could be made now, so this one is not out of date.
	if e = os.Remove(filepath.Join(s.Root(), clipFile("clip1"))); e != nil {
		t.Fatal(e)
	}
	save(func(c *Canvas) { card(c, "f1").Title = "海边的一天" })
	if got := current(st.ID); len(got) != 1 {
		t.Error("nothing could be made now: not current")
	}
	// The card is gone, and its film with it.
	save(func(c *Canvas) {
		c.Cards = slices.DeleteFunc(c.Cards, func(x CanvasCard) bool { return x.ID == "f1" })
	})
	if got := current(st.ID); len(got) != 0 {
		t.Error("no card:", got)
	}
	if _, e = s.CanvasFilmsCurrent(f.canvas.ID, make([]string, maxScriptCards*maxFilms*2+1)); e == nil {
		t.Error("too many ids were taken")
	}
}

func TestFilmLeftoversAreGivenUpWhenTheProgramStarts(t *testing.T) {
	root := filepath.Join(t.TempDir(), "数据")
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	closedFirst := false
	t.Cleanup(func() {
		if !closedFirst {
			s.Dispose()
		}
	})
	s.mu.Lock()
	s.store.Put("film", "q1", Film{ID: "q1", Status: "queued", CreatedAt: Now(), UpdatedAt: Now()})
	s.store.Put("film", "r1", Film{ID: "r1", Status: "running", CreatedAt: Now(), UpdatedAt: Now()})
	s.store.Put("film", "ok1", Film{ID: "ok1", Status: "succeeded", CreatedAt: Now(), UpdatedAt: Now()})
	s.mu.Unlock()
	partial := filepath.Join(root, filmDir, ".partial-r1.mp4")
	os.WriteFile(partial, []byte("half"), 0o600)
	s.Dispose()
	s, e = NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Dispose()
	states, _ := s.CanvasFilmStates([]string{"q1", "r1", "ok1", "none"})
	if states[0].State != "failed" || states[1].State != "failed" || states[2].State != "done" || states[3].State != "gone" || states[0].Error == "" {
		t.Fatal(states)
	}
	if _, e := os.Stat(partial); e == nil {
		t.Fatal("the half-made file is still there")
	}
}

func TestSaveCanvasChecksFilmCards(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "画布")
	base := func(mut func(f *CanvasCard)) Canvas {
		film := CanvasCard{ID: "f1", Kind: "film", X: 0, Y: 0, W: 380, H: 420, ScriptID: "s1"}
		if mut != nil {
			mut(&film)
		}
		d, _ := s.GetCanvas(c.ID)
		d.Cards = []CanvasCard{scriptCard("s1", "稿"), film}
		return d
	}
	if _, e := s.SaveCanvas(base(nil)); e != nil {
		t.Fatal(e)
	}
	vol := func(n int) *int { return &n }
	bad := map[string]func(f *CanvasCard){
		"title too long":     func(f *CanvasCard) { f.Title = strings.Repeat("长", 41) },
		"title with a break": func(f *CanvasCard) { f.Title = "两\n行" },
		"transition":         func(f *CanvasCard) { f.Transition = "wipe" },
		"subtitles":          func(f *CanvasCard) { f.Subtitles = "maybe" },
		"music without name": func(f *CanvasCard) { f.MusicID = "m1" },
		"music name alone":   func(f *CanvasCard) { f.MusicName = "x.mp3" },
		"music id bad":       func(f *CanvasCard) { f.MusicID, f.MusicName = "../x", "x" },
		"volume high":        func(f *CanvasCard) { f.MusicVolume = vol(101) },
		"volume low":         func(f *CanvasCard) { f.MusicVolume = vol(-1) },
		"too many films":     func(f *CanvasCard) { f.Films = []string{"a", "b", "c", "d"} },
		"film twice":         func(f *CanvasCard) { f.Films = []string{"a", "a"} },
		"film id bad":        func(f *CanvasCard) { f.Films = []string{"../a"} },
		"chosen not held":    func(f *CanvasCard) { f.Films, f.ChosenFilm = []string{"a"}, "b" },
		"no script":          func(f *CanvasCard) { f.ScriptID = "" },
		"script is missing":  func(f *CanvasCard) { f.ScriptID = "nope" },
		"shot fields":        func(f *CanvasCard) { f.Order = 1 },
	}
	for name, mut := range bad {
		if _, e := s.SaveCanvas(base(mut)); e == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	good := base(func(f *CanvasCard) {
		f.Title, f.Transition, f.Subtitles, f.MusicID, f.MusicName, f.MusicVolume = "标题", transitionCut, subtitlesOff, "m1", "音乐.mp3", vol(0)
		f.Films, f.ChosenFilm = []string{"a", "b", "c"}, "b"
	})
	if _, e := s.SaveCanvas(good); e != nil {
		t.Fatal(e)
	}
	// Other cards may not carry film fields; a script has one film card.
	d := base(nil)
	d.Cards[0].Title = "不行"
	if _, e := s.SaveCanvas(d); e == nil {
		t.Error("a script with a title was accepted")
	}
	d = base(nil)
	d.Cards = append(d.Cards, CanvasCard{ID: "f2", Kind: "film", X: 0, Y: 500, W: 380, H: 420, ScriptID: "s1"})
	if _, e := s.SaveCanvas(d); e == nil {
		t.Error("two film cards of one script were accepted")
	}
	// Every film setting counts as a change of the canvas (and so moves it up the list).
	steppedClock(s)
	c, _ = s.GetCanvas(c.ID)
	before := c.UpdatedAt
	d = c
	d.Cards = append([]CanvasCard(nil), c.Cards...)
	for i := range d.Cards {
		if d.Cards[i].ID == "f1" {
			d.Cards[i].MusicVolume = vol(10)
		}
	}
	saved, e := s.SaveCanvas(d)
	if e != nil || saved.UpdatedAt == before {
		t.Fatal("a volume change must count as a change:", e)
	}
	again := saved
	again.Viewport = CanvasViewport{X: 5, Y: 5, K: 2}
	moved, e := s.SaveCanvas(again)
	if e != nil || moved.UpdatedAt != saved.UpdatedAt {
		t.Fatal("only looking around must not change the time:", e)
	}
}

func TestOnlyTheClipsOfTheScriptsShotsAreJoinedInOrder(t *testing.T) {
	ff := testFFmpeg(t)
	s := testService(t)
	f := filmCanvas(t, s, ff, [][2]int{{240, 426}, {240, 426}, {240, 426}}, []bool{true, true, true}, []string{"一。", "二。", "三。"}, 2)
	// The order is the shots' order, not the order of the cards; the chosen clip wins, else the newest.
	canvas := f.canvas
	canvas.Cards[1], canvas.Cards[3] = canvas.Cards[3], canvas.Cards[1]
	for i := range canvas.Cards {
		if canvas.Cards[i].ID == "h2" {
			canvas.Cards[i].Clips = []string{"clip1", "clip2"}
			canvas.Cards[i].ChosenClip = "clip1"
		}
	}
	canvas, e := s.SaveCanvas(canvas)
	if e != nil {
		t.Fatal(e)
	}
	s.mu.Lock()
	c, _ := s.loadCanvas(canvas.ID)
	card, _ := c.filmCard("f1")
	plan, shots := s.filmPlanLocked(c, card)
	s.mu.Unlock()
	if plan.WithClip != 3 || len(shots) != 3 || shots[0].ClipID != "clip1" || shots[1].ClipID != "clip1" || shots[2].ClipID != "clip3" || shots[1].Order != 2 || shots[1].Narration != "二。" {
		t.Fatal(plan, shots)
	}
	if chosenClipOf(CanvasCard{Clips: []string{"a", "b"}}) != "b" || chosenClipOf(CanvasCard{Clips: []string{"a", "b"}, ChosenClip: "a"}) != "a" || chosenClipOf(CanvasCard{}) != "" {
		t.Fatal("chosenClipOf")
	}
}

func TestBuildPinsTheHashOfTheBundledFFmpeg(t *testing.T) {
	b, e := os.ReadFile(filepath.Join("..", "..", "scripts", "build.ps1"))
	if e != nil {
		t.Skip(e)
	}
	if !bytes.HasPrefix(b, []byte{0xEF, 0xBB, 0xBF}) {
		t.Fatal("scripts/build.ps1 must keep its UTF-8 BOM for PowerShell 5.1")
	}
	script := string(b)
	exe := filepath.Join("..", "..", ".tools", "ffmpeg", "bin", "ffmpeg.exe")
	f, e := os.Open(exe)
	if e != nil {
		t.Skip("no ffmpeg in the development tools")
	}
	defer f.Close()
	h := sha256.New()
	if _, e = io.Copy(h, f); e != nil {
		t.Fatal(e)
	}
	sum := fmt.Sprintf("%x", h.Sum(nil))
	if !strings.Contains(strings.ToLower(script), sum) {
		t.Fatalf("build.ps1 does not pin the SHA-256 of ffmpeg.exe (%s)", sum)
	}
	for _, want := range []string{"ffmpeg.exe", "LICENSE.txt", "COPYING.GPLv3.txt", "THIRD-PARTY.txt", "来源说明.txt", "-ne $ffmpegExpectedSHA256"} {
		if !strings.Contains(script, want) {
			t.Errorf("build.ps1 never mentions %s", want)
		}
	}
}

func TestDeletingTheCanvasStopsItsFilms(t *testing.T) {
	ff := testFFmpeg(t)
	filmTestDelay = 30 * time.Second
	t.Cleanup(func() { filmTestDelay = 0 })
	s := testService(t)
	s.Start(nil)
	f := filmCanvas(t, s, ff, [][2]int{{240, 426}, {240, 426}}, []bool{true, true}, []string{"一。", "二。"}, 2)
	st, e := s.StartFilm(f.canvas.ID, "f1")
	if e != nil {
		t.Fatal(e)
	}
	waitFor(t, "the film to run", func() bool {
		got, _ := s.CanvasFilmStates([]string{st.ID})
		return got[0].State == "running" && got[0].Progress > 0
	})
	if e = s.DeleteCanvas(f.canvas.ID); e != nil {
		t.Fatal(e)
	}
	f.waitFilm(t, st.ID, "canceled")
	entries, _ := os.ReadDir(filepath.Join(s.Root(), filmDir))
	if len(entries) != 0 {
		t.Fatalf("files left behind: %v", entries)
	}
}

func TestMusicVolumeChangesLoudnessWithoutNarration(t *testing.T) {
	ff := testFFmpeg(t)
	s := testService(t)
	s.Start(nil)
	f := filmCanvas(t, s, ff, [][2]int{{240, 426}}, []bool{false}, []string{"一。"}, 4)
	musicPath := filepath.Join(t.TempDir(), "tone.wav")
	run := exec.Command(ff, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", musicPath)
	configureHiddenCommand(run)
	if out, e := run.CombinedOutput(); e != nil {
		t.Fatal(e, string(out))
	}
	m, e := s.ImportMusic(musicPath)
	if e != nil {
		t.Fatal(e)
	}
	makeAt := func(vol int) float64 {
		c, _ := s.GetCanvas(f.canvas.ID)
		for i := range c.Cards {
			if c.Cards[i].ID == "f1" {
				c.Cards[i].MusicID, c.Cards[i].MusicName, c.Cards[i].MusicVolume = m.ID, m.Name, &vol
			}
		}
		if _, e := s.SaveCanvas(c); e != nil {
			t.Fatal(e)
		}
		st, e := s.StartFilm(c.ID, "f1")
		if e != nil {
			t.Fatal(e)
		}
		f.waitFilm(t, st.ID, "done")
		out := filepath.Join(s.Root(), filmFile(st.ID, ".mp4"))
		res, _ := ffmpegRun{Exe: ff, Args: []string{"-hide_banner", "-nostdin", "-i", out, "-vn", "-af", "volumedetect", "-f", "null", "-"}}.run(context.Background())
		re := regexp.MustCompile(`mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB`)
		match := re.FindStringSubmatch(res.Stderr)
		if match == nil {
			t.Fatalf("no mean_volume in stderr:\n%s", res.Stderr)
		}
		var db float64
		fmt.Sscanf(match[1], "%f", &db)
		return db
	}
	low := makeAt(15)
	high := makeAt(80)
	if high-low < 6.0 {
		t.Fatalf("music volume had little effect without narration: 15%%=%.1f dB, 80%%=%.1f dB", low, high)
	}
}

func TestShortVideoLongAudioFadesOutAtEndWithTPad(t *testing.T) {
	ff := testFFmpeg(t)
	s := testService(t)
	s.Start(nil)
	c := newCanvas(t, s, "长音短画")
	script := scriptCard("s1", "一。")
	shot := shotCard("h1", "s1", 1)
	shot.Narration = "一。"
	id := "clipshortvid"
	path := filepath.Join(s.Root(), clipFile(id))
	// Video stream 1.5 s, audio stream 4.0 s: container duration is 4.0 s.
	cmd := exec.Command(ff, "-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "color=c=white:size=240x426:rate=24:duration=1.5",
		"-f", "lavfi", "-i", "sine=frequency=440:sample_rate=32000:duration=4.0",
		"-c:v", "mpeg4", "-q:v", "5", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "64k", path)
	configureHiddenCommand(cmd)
	if out, e := cmd.CombinedOutput(); e != nil {
		t.Fatal(e, string(out))
	}
	info, _ := os.Stat(path)
	s.mu.Lock()
	s.store.Put("video_task", id, VideoTask{ID: id, RequestID: id, CanvasID: c.ID, CardID: shot.ID, Status: "succeeded", File: clipFile(id), Bytes: info.Size(), Seconds: 4, CreatedAt: Now(), UpdatedAt: Now()})
	s.mu.Unlock()
	shot.Clips = []string{id}
	c.Cards = []CanvasCard{script, shot, {ID: "f1", Kind: "film", X: 0, Y: 900, W: 380, H: 420, ScriptID: "s1", Title: "한국어 제목 Tiếng Việt 日本語 中文"}}
	if _, e := s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	st, e := s.StartFilm(c.ID, "f1")
	if e != nil {
		t.Fatal(e)
	}
	setup := filmSetup{s: s, canvas: c}
	done := setup.waitFilm(t, st.ID, "done")
	if done.Seconds < 3.9 || done.Seconds > 4.1 {
		t.Fatalf("expected ~4s film, got %.2f s", done.Seconds)
	}
	out := filepath.Join(s.Root(), filmFile(st.ID, ".mp4"))
	// Check that video extended past 1.5 s stays bright at 2.0 s, and fades to black at the end.
	sampleAvg := func(seek string) float64 {
		cmd := exec.Command(ff, "-hide_banner", "-loglevel", "error", "-ss", seek, "-i", out, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-")
		configureHiddenCommand(cmd)
		raw, err := cmd.Output()
		if err != nil || len(raw) == 0 {
			t.Fatalf("sample frame %s failed: %v (len=%d)", seek, err, len(raw))
		}
		var sum int64
		for _, b := range raw {
			sum += int64(b)
		}
		return float64(sum) / float64(len(raw))
	}
	if mid := sampleAvg("2.0"); mid < 200 {
		t.Fatalf("tpad should keep white frame past 1.5s; avg luma at 2.0s = %.1f", mid)
	}
	if tail := sampleAvg("3.96"); tail > 40 {
		t.Fatalf("expected fade to black at end; avg luma at 3.96s = %.1f", tail)
	}
}

func TestFilmPruneAndTempCleanupAndHelpers(t *testing.T) {
	// Stale iw-film-* temp folders older than 1 hour are removed; fresh ones stay.
	tmp := t.TempDir()
	oldDir := filepath.Join(tmp, "iw-film-old")
	freshDir := filepath.Join(tmp, "iw-film-fresh")
	otherDir := filepath.Join(tmp, "other-folder")
	for _, d := range []string{oldDir, freshDir, otherDir} {
		if e := os.MkdirAll(d, 0o700); e != nil {
			t.Fatal(e)
		}
	}
	now := time.Now()
	oldTime := now.Add(-2 * time.Hour)
	_ = os.Chtimes(oldDir, oldTime, oldTime)
	cleanStaleFilmTemp(tmp, now, time.Hour)
	if _, e := os.Stat(oldDir); e == nil {
		t.Error("old iw-film-* folder was not cleaned")
	}
	if _, e := os.Stat(freshDir); e != nil {
		t.Error("fresh iw-film-* folder must stay")
	}
	if _, e := os.Stat(otherDir); e != nil {
		t.Error("unrelated folder must stay")
	}

	// Startup cleans .tmp-* files in music/ and unreferenced films/music older than 10 min.
	root := filepath.Join(t.TempDir(), "data")
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	closedFirst := false
	t.Cleanup(func() {
		if !closedFirst {
			s.Dispose()
		}
	})
	oldTS := now.Add(-15 * time.Minute).UTC().Format(time.RFC3339Nano)
	freshTS := now.Add(-2 * time.Minute).UTC().Format(time.RFC3339Nano)
	_ = os.MkdirAll(filepath.Join(root, filmDir), 0o700)
	_ = os.MkdirAll(filepath.Join(root, musicDir), 0o700)
	tmpMusic := filepath.Join(root, musicDir, ".tmp-abc.mp3")
	_ = os.WriteFile(tmpMusic, []byte("tmp"), 0o600)
	// Unreferenced stray file (not a record) must NEVER be deleted.
	nonRecord := filepath.Join(root, filmDir, "manual-keep.mp4")
	_ = os.WriteFile(nonRecord, []byte("keep"), 0o600)

	c := newCanvas(t, s, "清理测试")
	c.Cards = []CanvasCard{
		scriptCard("s1", "一"),
		{ID: "f1", Kind: "film", X: 0, Y: 0, W: 380, H: 420, ScriptID: "s1", Films: []string{"held1", "chosen1"}, ChosenFilm: "chosen1", MusicID: "mheld", MusicName: "h.mp3"},
	}
	if _, e := s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	s.mu.Lock()
	for _, f := range []Film{
		{ID: "held1", Status: "succeeded", FinishedAt: oldTS, CreatedAt: oldTS, UpdatedAt: oldTS},
		{ID: "chosen1", Status: "succeeded", FinishedAt: oldTS, CreatedAt: oldTS, UpdatedAt: oldTS},
		{ID: "active1", Status: "running", MusicID: "mactive", CreatedAt: oldTS, UpdatedAt: oldTS},
		{ID: "fresh1", Status: "succeeded", FinishedAt: freshTS, CreatedAt: freshTS, UpdatedAt: freshTS},
		{ID: "orphan1", Status: "succeeded", FinishedAt: oldTS, CreatedAt: oldTS, UpdatedAt: oldTS},
	} {
		_ = s.store.Put("film", f.ID, f)
		_ = os.WriteFile(filepath.Join(root, filmDir, f.ID+".mp4"), []byte(f.ID), 0o600)
		_ = os.WriteFile(filepath.Join(root, filmDir, f.ID+".srt"), []byte(f.ID), 0o600)
	}
	for _, m := range []MusicFile{
		{ID: "mheld", Name: "h.mp3", File: "music/mheld.mp3", CreatedAt: oldTS},
		{ID: "mactive", Name: "a.mp3", File: "music/mactive.mp3", CreatedAt: oldTS},
		{ID: "mfresh", Name: "f.mp3", File: "music/mfresh.mp3", CreatedAt: freshTS},
		{ID: "morphan", Name: "o.mp3", File: "music/morphan.mp3", CreatedAt: oldTS},
	} {
		_ = s.store.Put("music", m.ID, m)
		_ = os.WriteFile(filepath.Join(root, m.File), []byte(m.ID), 0o600)
	}
	s.mu.Unlock()
	closedFirst = true
	s.Dispose()

	s, e = NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Dispose()

	if _, e := os.Stat(tmpMusic); e == nil {
		t.Error(".tmp-* music file was not cleaned on startup")
	}
	if _, e := os.Stat(nonRecord); e != nil {
		t.Error("non-record file in films/ must not be deleted")
	}
	for _, keep := range []string{"held1", "chosen1", "fresh1"} {
		if _, e := os.Stat(filepath.Join(root, filmDir, keep+".mp4")); e != nil {
			t.Errorf("kept film %s missing: %v", keep, e)
		}
	}
	// active1 became failed during recoverFilms; its FinishedAt is Now() (< 10 min) so it is not pruned on this startup.
	if _, e := os.Stat(filepath.Join(root, filmDir, "orphan1.mp4")); e == nil {
		t.Error("old orphan film mp4 was not pruned")
	}
	if _, e := os.Stat(filepath.Join(root, filmDir, "orphan1.srt")); e == nil {
		t.Error("old orphan film srt was not pruned")
	}
	for _, keep := range []string{"mheld", "mactive", "mfresh"} {
		if _, e := os.Stat(filepath.Join(root, musicDir, keep+".mp3")); e != nil {
			t.Errorf("kept music %s missing: %v", keep, e)
		}
	}
	if _, e := os.Stat(filepath.Join(root, musicDir, "morphan.mp3")); e == nil {
		t.Error("old orphan music was not pruned")
	}

	// shortFFmpegError & HasFFmpeg.
	stderr := "[h264_mf @ 000001] MFT error: invalid parameter\nError submitting video frame\nConversion failed!\n"
	if got := shortFFmpegError(stderr); got != "Error submitting video frame" {
		t.Errorf("shortFFmpegError = %q", got)
	}
	origFF := os.Getenv(ffmpegEnv)
	t.Setenv(ffmpegEnv, filepath.Join(t.TempDir(), "missing.exe"))
	if s.HasFFmpeg() {
		t.Error("HasFFmpeg should be false when missing")
	}
	t.Setenv(ffmpegEnv, origFF)
	testFFmpeg(t)
	if !s.HasFFmpeg() {
		t.Error("HasFFmpeg should be true when present")
	}
}
