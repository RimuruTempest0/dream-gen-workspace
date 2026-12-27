package core

// The film component (成片组件): downloaded from beside update.json by a
// program that has no ffmpeg. Every test uses a tiny stand-in ZIP and a local
// server; nothing real is fetched and nothing of the stand-in is ever run.

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"imageworkbench/internal/ffmpegpack"
)

const standInExe = "MZ stand-in ffmpeg, never run"

// componentZip is a stand-in component and what it must be. names, when given,
// replaces the five entry names of a real one.
func componentZip(t *testing.T, names ...string) ([]byte, ffmpegpack.Component) {
	t.Helper()
	if len(names) == 0 {
		names = ffmpegpack.Entries()
	}
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	for _, name := range names {
		f, e := w.Create(name)
		if e != nil {
			t.Fatal(e)
		}
		body := "a licence text: " + name
		if name == ffmpegpack.Dir+"/"+ffmpegpack.ExeName {
			body = standInExe
		}
		f.Write([]byte(body))
	}
	if e := w.Close(); e != nil {
		t.Fatal(e)
	}
	return b.Bytes(), componentOf(b.Bytes())
}

func componentOf(zipped []byte) ffmpegpack.Component {
	sum, exe := sha256.Sum256(zipped), sha256.Sum256([]byte(standInExe))
	return ffmpegpack.Component{Name: "stand-in-component.zip", Size: int64(len(zipped)), SHA256: hex.EncodeToString(sum[:]), ExeSHA256: hex.EncodeToString(exe[:])}
}

type componentRig struct {
	s       *Service
	program string
	server  *httptest.Server
	mu      sync.Mutex
	paths   []string
	ranges  []string
	// serve answers a request for the component; the default sends the ZIP.
	serve http.HandlerFunc
}

func (r *componentRig) requests() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.paths)
}

func (r *componentRig) handle(h http.HandlerFunc) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.serve = h
}

func sendBytes(b []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { w.Write(b) }
}

// newComponentRig is a program with no ffmpeg, an update address on a local
// server and a stand-in component served beside it.
func newComponentRig(t *testing.T, zipped []byte, pack ffmpegpack.Component) *componentRig {
	t.Helper()
	t.Setenv(ffmpegEnv, "")
	r := &componentRig{program: t.TempDir(), serve: sendBytes(zipped)}
	r.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		r.mu.Lock()
		r.paths, r.ranges = append(r.paths, q.URL.RequestURI()), append(r.ranges, q.Header.Get("Range"))
		serve := r.serve
		r.mu.Unlock()
		serve(w, q)
	}))
	t.Cleanup(r.server.Close)
	old := updateManifestURL
	updateManifestURL = r.server.URL + "/releases/download/creative/update.json?x=1"
	t.Cleanup(func() { updateManifestURL = old })
	r.s = testService(t)
	r.s.programDir = r.program
	r.s.comp.standIn = &componentStandIn{pack: pack}
	return r
}

// done waits for the download to end and says how things stand.
func (r *componentRig) done(t *testing.T) ComponentStatus {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for {
		st := r.s.ComponentStatus()
		if st.Stage == "" {
			r.s.waitComponent()
			return r.s.ComponentStatus()
		}
		if time.Now().After(deadline) {
			t.Fatalf("still %+v", st)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (r *componentRig) download(t *testing.T) ComponentStatus {
	t.Helper()
	if _, e := r.s.DownloadComponent(); e != nil {
		t.Fatal(e)
	}
	return r.done(t)
}

// leftovers are the files of the program folder, as slash paths.
func (r *componentRig) leftovers(t *testing.T) []string {
	t.Helper()
	out := []string{}
	filepath.WalkDir(r.program, func(p string, d os.DirEntry, e error) error {
		if e == nil && !d.IsDir() {
			rel, _ := filepath.Rel(r.program, p)
			out = append(out, filepath.ToSlash(rel))
		}
		return nil
	})
	return out
}

// noAddressIn fails when a text a person reads names a server or an address.
func noAddressIn(t *testing.T, r *componentRig, text string) {
	t.Helper()
	u, _ := url.Parse(r.server.URL)
	for _, s := range []string{u.Host, u.Hostname(), "http", "stand-in-component"} {
		if strings.Contains(text, s) {
			t.Errorf("%q names %q", text, s)
		}
	}
}

func TestComponentIsDownloadedFromBesideTheUpdateAddress(t *testing.T) {
	zipped, pack := componentZip(t)
	r := newComponentRig(t, zipped, pack)
	before := r.s.ComponentStatus()
	if before.Present || !before.Offer || before.Size != pack.Size || before.From != "" || before.Stage != "" || before.Error != "" {
		t.Fatalf("before: %+v", before)
	}
	if r.s.HasFFmpeg() {
		t.Fatal("there is no ffmpeg yet")
	}
	after := r.download(t)
	if !after.Present || after.Error != "" {
		t.Fatalf("after: %+v", after)
	}
	// Found at once, without a restart.
	if !r.s.HasFFmpeg() {
		t.Error("HasFFmpeg is still false")
	}
	if got := r.requests(); !slices.Equal(got, []string{"/releases/download/creative/stand-in-component.zip"}) {
		t.Errorf("asked %q", got)
	}
	want, got := ffmpegpack.Entries(), r.leftovers(t)
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("program folder holds %q, want %q", got, want)
	}
}

func TestComponentThatIsNotTheExpectedOneIsNotInstalled(t *testing.T) {
	good, pack := componentZip(t)
	changed := bytes.Clone(good)
	changed[len(changed)/2] ^= 1
	extra, extraPack := componentZip(t, append(ffmpegpack.Entries(), "ffmpeg/more.dll")...)
	names := ffmpegpack.Entries()
	names[2] = "ffmpeg/../../escape.txt"
	escape, escapePack := componentZip(t, names...)
	cases := map[string]struct {
		body []byte
		pack ffmpegpack.Component
		// undeclared sends the body without saying its length first.
		undeclared bool
	}{
		"wrong hash":                  {body: changed, pack: pack},
		"longer than expected":        {body: append(bytes.Clone(good), 'x'), pack: pack},
		"longer, length not declared": {body: append(bytes.Clone(good), 'x'), pack: pack, undeclared: true},
		"shorter than expected":       {body: good[:len(good)-1], pack: pack},
		"an extra entry":              {body: extra, pack: extraPack},
		"a name with a path in it":    {body: escape, pack: escapePack},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			r := newComponentRig(t, c.body, c.pack)
			if c.undeclared {
				r.handle(func(w http.ResponseWriter, _ *http.Request) {
					w.Write(c.body[:1])
					w.(http.Flusher).Flush()
					w.Write(c.body[1:])
				})
			}
			st := r.download(t)
			if st.Present || st.Error == "" || !st.Offer {
				t.Fatalf("%+v", st)
			}
			noAddressIn(t, r, st.Error)
			if got := r.leftovers(t); len(got) > 0 {
				t.Errorf("left %q", got)
			}
			if _, e := os.Stat(filepath.Join(r.program, "ffmpeg")); !os.IsNotExist(e) {
				t.Error("an ffmpeg folder was made")
			}
			if _, e := os.Stat(filepath.Join(filepath.Dir(r.program), "escape.txt")); !os.IsNotExist(e) {
				t.Error("a file left the program folder")
			}
		})
	}
}

func TestComponentDownloadStartsCleanlyAfterACutConnection(t *testing.T) {
	zipped, pack := componentZip(t)
	r := newComponentRig(t, zipped, pack)
	// The declared length is the expected one, and the line breaks half way.
	r.handle(func(w http.ResponseWriter, _ *http.Request) {
		c, buf, e := w.(http.Hijacker).Hijack()
		if e != nil {
			return
		}
		defer c.Close()
		buf.WriteString("HTTP/1.1 200 OK\r\nContent-Length: " + strconv.Itoa(len(zipped)) + "\r\n\r\n")
		buf.Write(zipped[:len(zipped)/2])
		buf.Flush()
	})
	st := r.download(t)
	if st.Present || st.Error != r.s.msg("component.err.interrupted") {
		t.Fatalf("%+v", st)
	}
	noAddressIn(t, r, st.Error)
	if got := r.leftovers(t); len(got) > 0 {
		t.Errorf("left %q", got)
	}
	r.handle(sendBytes(zipped))
	if st = r.download(t); !st.Present || st.Error != "" {
		t.Fatalf("again: %+v", st)
	}
	if !slices.Equal(r.ranges, []string{"", ""}) {
		t.Errorf("the second download asked for a range: %q", r.ranges)
	}
}

// stall sends half of the ZIP and then nothing until the request is given up.
func stall(zipped []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, q *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(zipped)))
		w.Write(zipped[:len(zipped)/2])
		w.(http.Flusher).Flush()
		<-q.Context().Done()
	}
}

// halfway waits for the download to show that half of the ZIP arrived.
func (r *componentRig) halfway(t *testing.T, half int64) ComponentStatus {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		if st := r.s.ComponentStatus(); st.Downloaded >= half {
			return st
		}
		if time.Now().After(deadline) {
			t.Fatal("no progress")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestComponentDownloadShowsProgressAndCanBeCancelled(t *testing.T) {
	zipped, pack := componentZip(t)
	r := newComponentRig(t, zipped, pack)
	r.handle(stall(zipped))
	st, e := r.s.DownloadComponent()
	if e != nil || st.Stage != "downloading" {
		t.Fatalf("%+v %v", st, e)
	}
	if st = r.halfway(t, int64(len(zipped)/2)); st.Stage != "downloading" || st.Downloaded != int64(len(zipped)/2) || st.Size != pack.Size {
		t.Fatalf("progress: %+v", st)
	}
	if st = r.s.CancelComponentDownload(); st.Stage != "" || st.Error != "" || st.Present || st.Downloaded != 0 {
		t.Fatalf("cancelled: %+v", st)
	}
	// A new one can be started at once, without waiting for the old one to end.
	r.handle(sendBytes(zipped))
	if st = r.download(t); !st.Present || st.Error != "" {
		t.Fatalf("again: %+v", st)
	}
	if got := r.leftovers(t); len(got) != len(ffmpegpack.Entries()) {
		t.Errorf("program folder holds %q", got)
	}
}

func TestComponentDownloadEndsWhenTheProgramCloses(t *testing.T) {
	zipped, pack := componentZip(t)
	r := newComponentRig(t, zipped, pack)
	r.handle(stall(zipped))
	if _, e := r.s.DownloadComponent(); e != nil {
		t.Fatal(e)
	}
	r.halfway(t, int64(len(zipped)/2))
	closed := make(chan struct{})
	go func() { r.s.cancel(); r.s.waitComponent(); close(closed) }()
	select {
	case <-closed:
	case <-time.After(10 * time.Second):
		t.Fatal("the download did not end")
	}
	if got := r.leftovers(t); len(got) > 0 {
		t.Errorf("left %q", got)
	}
}

func TestComponentIsDownloadedOneAtATime(t *testing.T) {
	zipped, pack := componentZip(t)
	r := newComponentRig(t, zipped, pack)
	release := make(chan struct{})
	r.handle(func(w http.ResponseWriter, _ *http.Request) {
		<-release
		w.Write(zipped)
	})
	var wg sync.WaitGroup
	var failed atomic.Int32
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if st, e := r.s.DownloadComponent(); e != nil || st.Stage != "downloading" {
				failed.Add(1)
			}
		}()
	}
	wg.Wait()
	close(release)
	if st := r.done(t); !st.Present || failed.Load() > 0 {
		t.Fatalf("%+v, %d calls failed", st, failed.Load())
	}
	if n := len(r.requests()); n != 1 {
		t.Errorf("%d requests", n)
	}
}

func TestComponentThatIsThereIsNotDownloaded(t *testing.T) {
	zipped, pack := componentZip(t)
	for name, put := range map[string]func(t *testing.T, r *componentRig){
		"in the program folder": func(t *testing.T, r *componentRig) {
			os.MkdirAll(filepath.Join(r.program, "ffmpeg"), 0o700)
			os.WriteFile(filepath.Join(r.program, "ffmpeg", "ffmpeg.exe"), []byte("there"), 0o600)
		},
		"named by IW_FFMPEG": func(t *testing.T, r *componentRig) {
			p := filepath.Join(t.TempDir(), "ffmpeg.exe")
			os.WriteFile(p, []byte("there"), 0o600)
			t.Setenv(ffmpegEnv, p)
		},
	} {
		t.Run(name, func(t *testing.T) {
			r := newComponentRig(t, zipped, pack)
			put(t, r)
			st, e := r.s.DownloadComponent()
			if e != nil || !st.Present || st.Stage != "" {
				t.Fatalf("%+v %v", st, e)
			}
			if n := len(r.requests()); n != 0 {
				t.Errorf("%d requests", n)
			}
		})
	}
}

func TestComponentIntoAProgramFolderThatCannotBeWritten(t *testing.T) {
	zipped, pack := componentZip(t)
	// Where the program keeps its downloads, and where the component goes, is a
	// file: Windows has no read-only folders.
	for _, blocked := range []string{updateDir, ffmpegpack.Dir} {
		t.Run(blocked, func(t *testing.T) {
			r := newComponentRig(t, zipped, pack)
			if e := os.WriteFile(filepath.Join(r.program, blocked), []byte("in the way"), 0o600); e != nil {
				t.Fatal(e)
			}
			st := r.download(t)
			want := strings.Split(r.s.msg("component.err.write", "error", "|"), "|")[0]
			if st.Present || !strings.HasPrefix(st.Error, want) {
				t.Fatalf("%+v", st)
			}
			if blocked == updateDir && len(r.requests()) != 0 {
				t.Error("downloaded with nowhere to put it")
			}
			if got := r.leftovers(t); !slices.Equal(got, []string{blocked}) {
				t.Errorf("left %q", got)
			}
		})
	}
}

func TestComponentDownloadSaysWhatTheServerAnswered(t *testing.T) {
	zipped, pack := componentZip(t)
	r := newComponentRig(t, zipped, pack)
	r.handle(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(404) })
	if st := r.download(t); st.Error != r.s.msg("component.err.status", "status", 404) {
		t.Fatalf("%+v", st)
	}
	r.server.Close()
	st := r.download(t)
	if st.Error != r.s.msg("component.err.unreachable") {
		t.Fatalf("%+v", st)
	}
	noAddressIn(t, r, st.Error)
	// The log, which a person reads too, names no server either.
	logs, e := r.s.ListLogs("", "", "", 0, 100)
	if e != nil {
		t.Fatal(e)
	}
	for _, l := range logs.Items {
		noAddressIn(t, r, l.Message)
	}
}

func TestComponentIsFetchedOverHTTPSOnly(t *testing.T) {
	zipped, pack := componentZip(t)
	r := newComponentRig(t, zipped, pack)
	// Followed to the host that serves the files, as GitHub does.
	r.handle(func(w http.ResponseWriter, q *http.Request) {
		if q.URL.Path == "/elsewhere" {
			w.Write(zipped)
			return
		}
		http.Redirect(w, q, "/elsewhere", http.StatusFound)
	})
	if st := r.download(t); !st.Present {
		t.Fatalf("redirect: %+v", st)
	}
	// Plain http is for this computer only, at the start and after a redirect.
	for name, c := range map[string]func(r *componentRig){
		"address": func(*componentRig) { updateManifestURL = "http://updates.example.com/update.json" },
		"redirect": func(r *componentRig) {
			r.handle(func(w http.ResponseWriter, q *http.Request) {
				http.Redirect(w, q, "http://updates.example.com/x.zip", http.StatusFound)
			})
		},
	} {
		t.Run(name, func(t *testing.T) {
			r := newComponentRig(t, zipped, pack)
			c(r)
			if st := r.download(t); st.Present || st.Error != r.s.msg("component.err.address") {
				t.Fatalf("%+v", st)
			}
		})
	}
}

func TestWhyThereIsNoFilmWithoutFFmpeg(t *testing.T) {
	zipped, pack := componentZip(t)
	oldLine := productLine
	t.Cleanup(func() { productLine = oldLine })
	cases := []struct {
		name, line, mode string
		address          bool
		from, refusal    string
	}{
		{name: "own computer, no address", from: "package", refusal: "film.err.noFFmpeg"},
		{name: "open edition, no address", line: "creative", from: "folder", refusal: "component.err.folder"},
		{name: "hosted, no address", line: "creative", mode: "trial", from: "provider", refusal: "component.err.provider"},
		{name: "open edition", line: "creative", address: true, refusal: "component.err.needed"},
		{name: "hosted", line: "creative", mode: "expired", address: true, refusal: "component.err.needed"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := newComponentRig(t, zipped, pack)
			productLine = c.line
			r.s.lic.mode = c.mode
			if !c.address {
				updateManifestURL = ""
			}
			st := r.s.ComponentStatus()
			if st.Present || st.Offer != c.address || st.From != c.from {
				t.Fatalf("%+v", st)
			}
			canvas := newCanvas(t, r.s, "成片")
			canvas.Cards = []CanvasCard{scriptCard("s1", "海边。"), {ID: "f1", Kind: "film", W: 380, H: 420, ScriptID: "s1"}}
			if _, e := r.s.SaveCanvas(canvas); e != nil {
				t.Fatal(e)
			}
			_, e := r.s.StartFilm(canvas.ID, "f1")
			if e == nil || e.Error() != r.s.msg(c.refusal) {
				t.Errorf("StartFilm: %v", e)
			}
			if c.from == "folder" || c.from == "provider" {
				if e != nil && strings.Contains(e.Error(), "完整包") {
					t.Errorf("tells a reader who cannot get it to get the full package: %v", e)
				}
			}
			if !c.address {
				if _, e := r.s.DownloadComponent(); e == nil || e.Error() != r.s.msg(c.refusal) {
					t.Errorf("DownloadComponent: %v", e)
				}
				r.s.waitComponent()
				if n := len(r.requests()); n != 0 {
					t.Errorf("%d requests", n)
				}
			}
		})
	}
}

func TestComponentIsThePinnedOne(t *testing.T) {
	s := testService(t)
	s.programDir = t.TempDir()
	old := updateManifestURL
	updateManifestURL = "https://updates.example.com/a/update.json"
	t.Cleanup(func() { updateManifestURL = old })
	address, pack, dir := s.componentSourceLocked()
	if address != "https://updates.example.com/a/"+ffmpegpack.Name || pack != ffmpegpack.Pinned() || dir != s.programDir {
		t.Errorf("%q %+v %q", address, pack, dir)
	}
}

// shortStall makes a download give up after d without a byte. Called before the
// rig, so that the real limit is back only when the download has ended.
func shortStall(t *testing.T, d time.Duration) {
	old := componentStall
	componentStall = d
	t.Cleanup(func() { componentStall = old })
}

func TestComponentDownloadThatStopsAnsweringIsGivenUp(t *testing.T) {
	zipped, pack := componentZip(t)
	for name, serve := range map[string]http.HandlerFunc{
		"half way":          stall(zipped),
		"before the answer": func(_ http.ResponseWriter, q *http.Request) { <-q.Context().Done() },
	} {
		t.Run(name, func(t *testing.T) {
			shortStall(t, 500*time.Millisecond)
			r := newComponentRig(t, zipped, pack)
			r.handle(serve)
			st := r.download(t)
			if st.Present || st.Error != r.s.msg("component.err.stalled", "seconds", int(componentStall.Seconds())) {
				t.Fatalf("%+v", st)
			}
			noAddressIn(t, r, st.Error)
			if got := r.leftovers(t); len(got) > 0 {
				t.Errorf("left %q", got)
			}
			r.handle(sendBytes(zipped))
			if st = r.download(t); !st.Present || st.Error != "" {
				t.Fatalf("again: %+v", st)
			}
		})
	}
}

// Longer in all than the limit, but never silent for that long: not cut.
func TestComponentDownloadThatIsSlowButMovesIsNotCut(t *testing.T) {
	zipped, pack := componentZip(t)
	shortStall(t, time.Second)
	r := newComponentRig(t, zipped, pack)
	r.handle(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(zipped)))
		const pieces = 12
		for i := range pieces {
			w.Write(zipped[len(zipped)*i/pieces : len(zipped)*(i+1)/pieces])
			w.(http.Flusher).Flush()
			time.Sleep(200 * time.Millisecond)
		}
	})
	began := time.Now()
	if st := r.download(t); !st.Present || st.Error != "" {
		t.Fatalf("%+v", st)
	}
	if taken := time.Since(began); taken < 2*componentStall {
		t.Fatalf("over in %s: the download was not slower than the limit", taken)
	}
}

// An antivirus program may remove ffmpeg.exe the moment it has its name: the
// download must not call that installed, or it would be offered again and again
// with no reason.
func TestComponentThatIsTakenAwayRightAfterTheInstallationSaysSo(t *testing.T) {
	zipped, pack := componentZip(t)
	r := newComponentRig(t, zipped, pack)
	exe := filepath.Join(r.program, ffmpegpack.Dir, ffmpegpack.ExeName)
	r.s.comp.standIn.installed = func() {
		if e := os.Remove(exe); e != nil {
			t.Error(e)
		}
	}
	st := r.download(t)
	if st.Present || !st.Offer || st.Error != r.s.msg("component.err.removed") {
		t.Fatalf("%+v", st)
	}
	noAddressIn(t, r, st.Error)
	logs, e := r.s.ListLogs("", "", "", 0, 100)
	if e != nil {
		t.Fatal(e)
	}
	installed, failed := 0, 0
	for _, l := range logs.Items {
		switch {
		case l.Message == r.s.msg("component.log.installed"):
			installed++
		case l.Message == r.s.msg("component.log.failed", "error", st.Error):
			failed++
		}
	}
	if installed != 0 || failed != 1 {
		t.Errorf("logged installed %d times and the failure %d times", installed, failed)
	}
}
