package admin

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"

	"imageworkbench/internal/ffmpegpack"
)

// fakeHost stands in for the creative pre-release on GitHub.
type fakeHost struct {
	pre, latest bool
	files       map[string][]byte
	uploads     []string
	// corrupt changes what is served back after an upload.
	corrupt bool
	failOn  string
	// onRelease are files the provider put on the release by hand.
	onRelease []HostAsset
}

func newFakeHost() *fakeHost { return &fakeHost{pre: true, files: map[string][]byte{}} }

func init() { publishRetry = 0 }

func (h *fakeHost) Release(context.Context) (HostRelease, error) {
	r := HostRelease{Prerelease: h.pre, Latest: h.latest, Assets: slices.Clone(h.onRelease)}
	for name, body := range h.files {
		r.Assets = append(r.Assets, HostAsset{name, int64(len(body))})
	}
	return r, nil
}

func (h *fakeHost) Upload(_ context.Context, path string) error {
	b, e := os.ReadFile(path)
	if e != nil {
		return e
	}
	name := baseName(path)
	if name == h.failOn {
		return errors.New("network down")
	}
	h.uploads = append(h.uploads, name)
	h.files[name] = b
	return nil
}

func (h *fakeHost) Fetch(_ context.Context, name string) ([]byte, error) {
	b, ok := h.files[name]
	if !ok {
		return nil, ErrNotPublished
	}
	if h.corrupt {
		return append([]byte{}, append(b, 'x')...), nil
	}
	return b, nil
}

func builtCreative(t *testing.T, a *Admin, version string) CreativeRelease {
	t.Helper()
	creativeRepo(t, a, version)
	r, e := a.BuildCreative(context.Background(), version, "说明 "+version, "Notes "+version, fakeBuilder{update: true}, func(string) {})
	if e != nil {
		t.Fatal(e)
	}
	return r
}

// A tool built to take another branch than main (the canvas line before it was
// merged) never uploads to the public update feed.
func TestUploadCreativeIsBlockedForABuildOfAnotherBranch(t *testing.T) {
	orig := CreativeBranch
	CreativeBranch = "canvas"
	t.Cleanup(func() { CreativeBranch = orig })
	a := open(t)
	builtCreative(t, a, "0.9.20")
	h := newFakeHost()
	if s := a.LineSource(CreativeLine); s.UploadBlocked == "" || s.Branch != "canvas" {
		t.Fatalf("%+v", s)
	}
	if _, e := a.CreativeUploadPlan(context.Background(), "0.9.20", h); e == nil || !strings.Contains(e.Error(), "画布线仅本机测试，未合并 main 前不可上传公开更新发布位") {
		t.Fatalf("CreativeUploadPlan should be blocked on canvas branch, got: %v", e)
	}
	if _, e := a.UploadCreative(context.Background(), "0.9.20", h, func(string) {}); e == nil || !strings.Contains(e.Error(), "画布线仅本机测试，未合并 main 前不可上传公开更新发布位") || len(h.uploads) != 0 {
		t.Fatalf("UploadCreative should be blocked on canvas branch, got: %v, uploads: %v", e, h.uploads)
	}
}

func TestUploadCreativeSendsPackageThenManifestAndChecksThePublicCopy(t *testing.T) {
	a := open(t)
	r := builtCreative(t, a, "0.8.0")
	h := newFakeHost()
	plan, e := a.CreativeUploadPlan(context.Background(), "0.8.0", h)
	if e != nil || plan.Published != "" || len(plan.Files) != 2 || plan.Files[0].Name != "ImageWorkbench-update-0.8.0.zip" || plan.Files[1].Name != "update.json" {
		t.Fatalf("plan %+v %v", plan, e)
	}
	got, e := a.UploadCreative(context.Background(), "0.8.0", h, func(string) {})
	if e != nil {
		t.Fatal(e)
	}
	if strings.Join(h.uploads, ",") != "ImageWorkbench-update-0.8.0.zip,update.json" {
		t.Fatal("order", h.uploads)
	}
	if got.UploadedAt == "" || a.State().Creative[0].UploadedAt == "" {
		t.Fatal("upload not recorded")
	}
	want, _ := os.ReadFile(r.Manifest)
	if string(h.files["update.json"]) != string(want) {
		t.Fatal("manifest differs")
	}
	// Uploading the same version again is allowed (a retry); the plan says so.
	if plan, _ = a.CreativeUploadPlan(context.Background(), "0.8.0", h); plan.Published != "0.8.0" {
		t.Fatal("published version not read back", plan)
	}
	if _, e = a.UploadCreative(context.Background(), "0.8.0", h, func(string) {}); e != nil {
		t.Fatal("re-upload refused", e)
	}
}

func TestUploadCreativeRefusesWhatWouldHurtCustomers(t *testing.T) {
	a := open(t)
	builtCreative(t, a, "0.7.39")
	builtCreative(t, a, "0.8.0")
	up := func(h *fakeHost, v string) error {
		_, e := a.UploadCreative(context.Background(), v, h, func(string) {})
		return e
	}
	// The release must stay a pre-release and must never be Latest.
	h := newFakeHost()
	h.pre = false
	if e := up(h, "0.8.0"); e == nil || !strings.Contains(e.Error(), "Pre-release") || len(h.uploads) != 0 {
		t.Fatal("uploaded to a release that is not a pre-release", e)
	}
	h = newFakeHost()
	h.latest = true
	if e := up(h, "0.8.0"); e == nil || !strings.Contains(e.Error(), "Latest") || len(h.uploads) != 0 {
		t.Fatal("uploaded to the Latest release", e)
	}
	// Never go back to an older version.
	h = newFakeHost()
	if e := up(h, "0.8.0"); e != nil {
		t.Fatal(e)
	}
	h.uploads = nil
	if e := up(h, "0.7.39"); e == nil || !strings.Contains(e.Error(), "0.8.0") || len(h.uploads) != 0 {
		t.Fatal("older version replaced a newer one", e)
	}
	// A version that was never built here.
	if e := up(newFakeHost(), "0.9.9"); e == nil {
		t.Fatal("uploaded a version that was not built")
	}
}

func TestUploadCreativeRefusesChangedFilesAndReportsABadPublicCopy(t *testing.T) {
	a := open(t)
	r := builtCreative(t, a, "0.8.0")
	// The package changed after signing: it would fail on every computer.
	orig, _ := os.ReadFile(r.UpdateZip)
	os.WriteFile(r.UpdateZip, append(orig, 'x'), 0o644)
	h := newFakeHost()
	if _, e := a.UploadCreative(context.Background(), "0.8.0", h, func(string) {}); e == nil || len(h.uploads) != 0 {
		t.Fatal("package that does not match update.json uploaded", e)
	}
	os.WriteFile(r.UpdateZip, orig, 0o644)
	// If the package upload fails, update.json is not replaced.
	h = newFakeHost()
	h.failOn = "ImageWorkbench-update-0.8.0.zip"
	if _, e := a.UploadCreative(context.Background(), "0.8.0", h, func(string) {}); e == nil || h.files["update.json"] != nil {
		t.Fatal("manifest replaced although its package did not arrive", e)
	}
	// What GitHub serves back differs: reported, not recorded as uploaded.
	h = newFakeHost()
	h.corrupt = true
	if _, e := a.UploadCreative(context.Background(), "0.8.0", h, func(string) {}); e == nil || !strings.Contains(e.Error(), "不一致") {
		t.Fatal("bad public copy not reported", e)
	}
	if a.State().Creative[0].UploadedAt != "" {
		t.Fatal("recorded as uploaded")
	}
}

func TestParseReleaseReadsNamesAndSizes(t *testing.T) {
	r, e := parseRelease(`{"assets":[{"apiUrl":"x","name":"update.json","size":512,"state":"uploaded"},{"name":"ImageWorkbench-ffmpeg-n8.1.3-41-r1.zip","size":55758092}],"isDraft":false,"isPrerelease":true}`)
	want := []HostAsset{{"update.json", 512}, {"ImageWorkbench-ffmpeg-n8.1.3-41-r1.zip", 55758092}}
	if e != nil || !r.Prerelease || !slices.Equal(r.Assets, want) {
		t.Fatalf("%+v %v", r, e)
	}
	if _, e = parseRelease(`{"isDraft":true,"assets":[]}`); e == nil {
		t.Fatal("a draft release was accepted")
	}
}

// filmFiles are what the release must hold before a program that downloads the
// film component is announced: the component, then the two source archives.
func filmFiles() []HostAsset {
	out := []HostAsset{{ffmpegpack.Name, ffmpegpack.Size}}
	for _, archive := range ffmpegpack.SourceArchives() {
		out = append(out, HostAsset{archive.Name, archive.Size})
	}
	return out
}

// filmFilesBut is the list with the file at i given another size.
func filmFilesBut(i int, size int64) []HostAsset {
	out := filmFiles()
	out[i].Size = size
	return out
}

func TestUploadRefusesAProgramThatDownloadsTheFilmComponentWhileItIsNotThere(t *testing.T) {
	a := open(t)
	builtCreative(t, a, "0.9.20")
	all := filmFiles()
	component, ffmpeg, scripts := all[0].Name, all[1].Name, all[2].Name
	// The sizes of the files the provider keeps (16,924,184 and 119,514 bytes).
	cases := []struct {
		name      string
		onRelease []HostAsset
		named     []string
		unnamed   []string
	}{
		{"nothing", nil, []string{component, ffmpeg, scripts}, nil},
		{"no component", all[1:], []string{component}, []string{ffmpeg, scripts}},
		{"component of another size", filmFilesBut(0, ffmpegpack.Size-1), []string{component, "55758091", "55758092"}, []string{ffmpeg, scripts}},
		{"no FFmpeg source", []HostAsset{all[0], all[2]}, []string{ffmpeg}, []string{component, scripts}},
		{"no build scripts", []HostAsset{all[0], all[1]}, []string{scripts}, []string{component, ffmpeg}},
		{"an empty FFmpeg source", filmFilesBut(1, 0), []string{ffmpeg, "现在是 0 字节", "应为 16924184 字节"}, []string{component, scripts}},
		{"cut build scripts", filmFilesBut(2, 65536), []string{scripts, "现在是 65536 字节", "应为 119514 字节"}, []string{component, ffmpeg}},
	}
	for _, c := range cases {
		h := newFakeHost()
		h.onRelease = c.onRelease
		_, planned := a.CreativeUploadPlan(context.Background(), "0.9.20", h)
		_, uploaded := a.UploadCreative(context.Background(), "0.9.20", h, func(string) {})
		for _, e := range []error{planned, uploaded} {
			if e == nil {
				t.Fatalf("%s: announced without the files", c.name)
			}
			for _, want := range append([]string{"docs/release-github.md"}, c.named...) {
				if !strings.Contains(e.Error(), want) {
					t.Errorf("%s: %q does not name %s", c.name, e, want)
				}
			}
			for _, not := range c.unnamed {
				if strings.Contains(e.Error(), not) {
					t.Errorf("%s: %q names %s, which is there", c.name, e, not)
				}
			}
		}
		if len(h.uploads) != 0 {
			t.Fatalf("%s: uploaded %v", c.name, h.uploads)
		}
	}
	h := newFakeHost()
	h.onRelease = all
	if _, e := a.CreativeUploadPlan(context.Background(), "0.9.20", h); e != nil {
		t.Fatal(e)
	}
	if _, e := a.UploadCreative(context.Background(), "0.9.20", h, func(string) {}); e != nil || len(h.uploads) != 2 {
		t.Fatal(e, h.uploads)
	}
}

// The check of the component starts with 0.9.20, the first program that
// downloads it, and holds for every version after it.
func TestFilmComponentIsAskedForFrom0920On(t *testing.T) {
	a := open(t)
	for version, refused := range map[string]bool{"0.8.3": false, "0.9.20": true, "0.9.100": true, "0.10.0": true, "1.0.0": true} {
		builtCreative(t, a, version)
		h := newFakeHost()
		_, e := a.UploadCreative(context.Background(), version, h, func(string) {})
		if refused != (e != nil && strings.Contains(e.Error(), ffmpegpack.Name)) || refused == (len(h.uploads) == 2) {
			t.Errorf("%s: refused=%v want %v (%v, %v)", version, e != nil, refused, e, h.uploads)
		}
	}
}

// builtByAnOlderTool puts a build of version into the ledger the way a tool
// without the refusal did.
func builtByAnOlderTool(t *testing.T, a *Admin, version string) {
	t.Helper()
	since := canvasTestSince
	canvasTestSince = FilmComponentSince
	defer func() { canvasTestSince = since }()
	builtCreative(t, a, version)
}

// 0.9.0 to 0.9.19 were the canvas line's local test versions: never uploaded,
// whatever the release holds.
func TestLocalTestVersionsOfTheCanvasLineAreNeverUploaded(t *testing.T) {
	a := open(t)
	for version, refused := range map[string]bool{"0.8.3": false, "0.8.100": false, "0.9.0": true, "0.9.4": true, "0.9.19": true, "0.9.20": false, "0.10.0": false} {
		builtByAnOlderTool(t, a, version)
		h := newFakeHost()
		h.onRelease = filmFiles()
		_, planned := a.CreativeUploadPlan(context.Background(), version, h)
		_, uploaded := a.UploadCreative(context.Background(), version, h, func(string) {})
		for _, e := range []error{planned, uploaded} {
			if !refused {
				if e != nil {
					t.Errorf("%s: %v", version, e)
				}
				continue
			}
			if e == nil || !strings.Contains(e.Error(), "本机测试版本") || !strings.Contains(e.Error(), "0.9.20") {
				t.Errorf("%s was not refused: %v", version, e)
			}
		}
		if refused && len(h.uploads) != 0 {
			t.Errorf("%s: uploaded %v", version, h.uploads)
		}
		// The page shows the same reason on the version's row.
		row := ""
		for _, r := range a.State().Creative {
			if r.Version == version {
				row = r.UploadRefused
			}
		}
		if refused && (planned == nil || row != planned.Error()) || !refused && row != "" {
			t.Errorf("%s: row %q", version, row)
		}
	}
}

// Such a version is not built either, so none enters the ledger through this
// tool: refused before anything is checked out, said before the button is there.
func TestLocalTestVersionsOfTheCanvasLineAreNotBuilt(t *testing.T) {
	for version, refused := range map[string]bool{"0.8.3": false, "0.9.0": true, "0.9.4": true, "0.9.19": true, "0.9.20": false, "0.10.0": false} {
		a := open(t)
		creativeRepo(t, a, version)
		checkedOut, built := false, false
		a.prepare = func(repo, line, commit string) (string, error) {
			checkedOut = true
			return repo, nil
		}
		before := a.LineSource(CreativeLine)
		if !refused {
			if before.LocalTest || before.Blocked != "" {
				t.Errorf("%s: %+v", version, before)
			}
			if _, e := a.BuildCreative(context.Background(), version, "说明", "Notes", fakeBuilder{update: true}, func(string) {}); e != nil {
				t.Errorf("%s: %v", version, e)
			}
			continue
		}
		_, e := a.BuildCreative(context.Background(), version, "说明", "Notes", builderFunc(func() { built = true }), func(string) {})
		if e == nil || !strings.Contains(e.Error(), version+" 不能构建") || !strings.Contains(e.Error(), "本机测试版本") || !strings.Contains(e.Error(), "0.9.20") {
			t.Errorf("%s: %v", version, e)
			continue
		}
		if checkedOut || built || len(a.State().Creative) != 0 {
			t.Errorf("%s: checked out %v, built %v, ledger %v", version, checkedOut, built, a.State().Creative)
		}
		if !before.LocalTest || before.Blocked != e.Error() {
			t.Errorf("%s: the page is told %+v", version, before)
		}
	}
}

// A ledger written by an older tool can hold such a build: no hosted package is
// put together from it.
func TestNoHostedPackageFromALocalTestVersion(t *testing.T) {
	for version, refused := range map[string]bool{"0.8.3": false, "0.9.0": true, "0.9.19": true, "0.9.20": false} {
		a := open(t)
		stock(t, a, 1, "")
		c, _ := a.CreateCustomer("客户", 0, -1)
		a.AutoAssign(c.ID)
		builtByAnOlderTool(t, a, version)
		source := a.HostedSource()
		d, e := a.BuildPackage(context.Background(), c.ID, version, func(string) {})
		if !refused {
			if e != nil || source.LocalTest || source.Blocked != "" {
				t.Errorf("%s: %v %+v", version, e, source)
			}
			continue
		}
		if e == nil || !strings.Contains(e.Error(), version) || !strings.Contains(e.Error(), "本机测试版本") || !strings.Contains(e.Error(), "0.9.20") {
			t.Errorf("%s: a package was made: %v %v", version, d.Zip, e)
			continue
		}
		if len(a.State().Customers[0].Deliveries) != 0 {
			t.Errorf("%s: a delivery was recorded", version)
		}
		if !source.LocalTest || source.Blocked != e.Error() {
			t.Errorf("%s: the page is told %+v", version, source)
		}
		// Building 0.9.20 is the way out.
		builtCreative(t, a, "0.9.20")
		if _, e = a.BuildPackage(context.Background(), c.ID, "0.9.20", func(string) {}); e != nil {
			t.Errorf("%s: %v", version, e)
		}
	}
}
