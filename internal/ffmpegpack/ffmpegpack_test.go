package ffmpegpack

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"imageworkbench/internal/i18n"
)

var standInEntries = []string{"ffmpeg/ffmpeg.exe", "ffmpeg/LICENSE.txt", "ffmpeg/COPYING.GPLv3.txt", "ffmpeg/THIRD-PARTY.txt", "ffmpeg/来源说明.txt"}

type entry struct{ name, body string }

// standIn is a tiny component: the five entries, with the name in each body.
func standIn() []entry {
	var out []entry
	for _, name := range standInEntries {
		out = append(out, entry{name, "body of " + name})
	}
	return out
}

func sum(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }

// pack writes a ZIP of the entries and describes it as the component expected:
// its own size and hash, and the hash of the stand-in's ffmpeg.exe.
func pack(t *testing.T, entries []entry) (string, Component) {
	t.Helper()
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	for _, en := range entries {
		f, e := w.Create(en.name)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = f.Write([]byte(en.body)); e != nil {
			t.Fatal(e)
		}
	}
	if e := w.Close(); e != nil {
		t.Fatal(e)
	}
	path := filepath.Join(t.TempDir(), "component.zip")
	if e := os.WriteFile(path, b.Bytes(), 0o600); e != nil {
		t.Fatal(e)
	}
	return path, Component{Name: "component.zip", Size: int64(b.Len()), SHA256: sum(b.Bytes()), ExeSHA256: sum([]byte("body of ffmpeg/ffmpeg.exe"))}
}

// listing is every file and folder below dir, with forward slashes.
func listing(t *testing.T, dir string) []string {
	t.Helper()
	out := []string{}
	e := filepath.WalkDir(dir, func(path string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if path != dir {
			rel, _ := filepath.Rel(dir, path)
			out = append(out, filepath.ToSlash(rel))
		}
		return nil
	})
	if e != nil {
		t.Fatal(e)
	}
	slices.Sort(out)
	return out
}

func installed() []string {
	out := append([]string{"ffmpeg"}, standInEntries...)
	slices.Sort(out)
	return out
}

func write(t *testing.T, path, body string) {
	t.Helper()
	if e := os.MkdirAll(filepath.Dir(path), 0o700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(path, []byte(body), 0o600); e != nil {
		t.Fatal(e)
	}
}

func TestEntriesAreTheFiveFilesOfTheADR(t *testing.T) {
	if got := Entries(); !slices.Equal(got, standInEntries) {
		t.Fatal(got)
	}
	Entries()[0] = "changed"
	if Entries()[0] != "ffmpeg/ffmpeg.exe" {
		t.Fatal("a caller can change the list")
	}
}

func TestPinnedIsTheConstants(t *testing.T) {
	want := Component{Name: Name, Size: Size, SHA256: SHA256, ExeSHA256: ExeSHA256}
	if Pinned() != want {
		t.Fatal(Pinned())
	}
	hex := regexp.MustCompile(`^[0-9a-f]{64}$`)
	if Size < 1<<20 || !hex.MatchString(SHA256) || !hex.MatchString(ExeSHA256) || strings.Trim(SHA256, "0") == "" {
		t.Fatal("the numbers of the component are not filled in", Size, SHA256, ExeSHA256)
	}
	// A release asset name that GitHub keeps as it is.
	if !regexp.MustCompile(`^[A-Za-z0-9._-]+\.zip$`).MatchString(Name) {
		t.Fatal(Name)
	}
}

func TestCheckAndUnpackAGoodComponent(t *testing.T) {
	path, c := pack(t, standIn())
	if e := c.Check(path); e != nil {
		t.Fatal(e)
	}
	program := t.TempDir()
	if e := c.Unpack(context.Background(), path, program); e != nil {
		t.Fatal(e)
	}
	if got := listing(t, program); !slices.Equal(got, installed()) {
		t.Fatal(got)
	}
	for _, name := range standInEntries {
		b, e := os.ReadFile(filepath.Join(program, filepath.FromSlash(name)))
		if e != nil || string(b) != "body of "+name {
			t.Fatal(name, string(b), e)
		}
	}
	// A second time changes nothing and leaves nothing behind.
	if e := c.Unpack(context.Background(), path, program); e != nil {
		t.Fatal(e)
	}
	if got := listing(t, program); !slices.Equal(got, installed()) {
		t.Fatal(got)
	}
}

// bad are components that are refused: nothing of them reaches the program folder.
func refused(t *testing.T, path string, c Component) {
	t.Helper()
	if e := c.Check(path); !errors.Is(e, ErrMismatch) || ErrMismatch == nil {
		t.Fatal("Check:", e)
	}
	program := t.TempDir()
	if e := c.Unpack(context.Background(), path, program); !errors.Is(e, ErrMismatch) {
		t.Fatal("Unpack:", e)
	}
	if got := listing(t, program); len(got) != 0 {
		t.Fatal("left behind:", got)
	}
}

func TestRefusedEntries(t *testing.T) {
	with := func(extra ...entry) []entry { return append(standIn(), extra...) }
	renamed := func(at int, name string) []entry {
		out := standIn()
		out[at].name = name
		return out
	}
	sized := func(at, size int) []entry {
		out := standIn()
		out[at].body = strings.Repeat("x", size)
		return out
	}
	cases := map[string][]entry{
		"an extra file":          with(entry{"ffmpeg/ffprobe.exe", "x"}),
		"an extra file outside":  with(entry{"ImageWorkbench.exe", "x"}),
		"an extra folder":        with(entry{"ffmpeg/", ""}),
		"a file missing":         standIn()[:4],
		"a file twice":           with(standIn()[1]),
		"a path that climbs out": renamed(1, "ffmpeg/../LICENSE.txt"),
		"an absolute path":       renamed(1, "/ffmpeg/LICENSE.txt"),
		"a backslash":            renamed(1, `ffmpeg\LICENSE.txt`),
		"no folder":              renamed(1, "LICENSE.txt"),
		"another case":           renamed(0, "ffmpeg/FFmpeg.exe"),
		"an empty text file":     sized(2, 0),
		"a text file too large":  sized(2, 1<<20+1),
	}
	for name, entries := range cases {
		t.Run(name, func(t *testing.T) {
			path, c := pack(t, entries)
			refused(t, path, c)
		})
	}
}

func TestRefusedNumbers(t *testing.T) {
	cases := map[string]func(*Component){
		"another size":       func(c *Component) { c.Size++ },
		"another hash":       func(c *Component) { c.SHA256 = sum([]byte("other")) },
		"another ffmpeg.exe": func(c *Component) { c.ExeSHA256 = sum([]byte("other")) },
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			path, c := pack(t, standIn())
			change(&c)
			refused(t, path, c)
		})
	}
	t.Run("not a ZIP", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "component.zip")
		body := []byte("<html>sign in to the network</html>")
		write(t, path, string(body))
		refused(t, path, Component{Size: int64(len(body)), SHA256: sum(body)})
	})
	t.Run("cut short", func(t *testing.T) {
		path, c := pack(t, standIn())
		b, _ := os.ReadFile(path)
		write(t, path, string(b[:len(b)/2]))
		refused(t, path, c)
	})
}

func TestUnpackReplacesAFolderThatLacksFFmpeg(t *testing.T) {
	path, c := pack(t, standIn())
	program := t.TempDir()
	write(t, filepath.Join(program, "ffmpeg", "LICENSE.txt"), "old")
	if e := c.Unpack(context.Background(), path, program); e != nil {
		t.Fatal(e)
	}
	if got := listing(t, program); !slices.Equal(got, installed()) {
		t.Fatal(got)
	}
}

// What the program did not put there is never deleted.
func TestUnpackKeepsFilesItDoesNotKnow(t *testing.T) {
	path, c := pack(t, standIn())
	program := t.TempDir()
	write(t, filepath.Join(program, "ffmpeg", "mine.txt"), "mine")
	write(t, filepath.Join(program, "ffmpeg", "LICENSE.txt"), "old")
	if e := c.Unpack(context.Background(), path, program); e != nil {
		t.Fatal(e)
	}
	got := listing(t, program)
	var kept []string
	for _, name := range got {
		if strings.HasPrefix(name, "ffmpeg.replaced-") {
			kept = append(kept, name[strings.IndexByte(name+"/", '/'):])
		}
	}
	if !slices.Equal(kept, []string{"", "/mine.txt"}) || len(got) != len(installed())+2 {
		t.Fatal(got)
	}
}

func TestUnpackRefusesAFileNamedFFmpeg(t *testing.T) {
	path, c := pack(t, standIn())
	program := t.TempDir()
	write(t, filepath.Join(program, "ffmpeg"), "a file")
	e := c.Unpack(context.Background(), path, program)
	if e == nil || errors.Is(e, ErrMismatch) {
		t.Fatal(e)
	}
	if got := listing(t, program); !slices.Equal(got, []string{"ffmpeg"}) {
		t.Fatal(got)
	}
}

func TestUnpackSaysTheProgramFolderCannotBeWritten(t *testing.T) {
	path, c := pack(t, standIn())
	// A folder that does not exist stands for one that refuses to be written.
	e := c.Unpack(context.Background(), path, filepath.Join(t.TempDir(), "gone"))
	var shown *i18n.Error
	if !errors.As(e, &shown) || shown.Key != "component.err.write" || !errors.Is(e, fs.ErrNotExist) {
		t.Fatal(e)
	}
	for _, lang := range i18n.Languages {
		for _, text := range []string{i18n.Text(e, lang), i18n.Text(ErrMismatch, lang)} {
			if text == "" || strings.HasPrefix(text, "component.") || strings.Contains(text, "{error}") {
				t.Fatal(lang, text)
			}
		}
	}
}

// An antivirus program often holds a file that was just written, and Windows
// then refuses to rename its folder for a moment.
func TestUnpackRetriesTheRename(t *testing.T) {
	path, c := pack(t, standIn())
	defer func(r func(string, string) error, w time.Duration) { renameDir, renameWait = r, w }(renameDir, renameWait)
	calls := 0
	renameDir = func(from, to string) error {
		if calls++; calls < 3 {
			return fs.ErrPermission
		}
		return os.Rename(from, to)
	}
	renameWait = time.Minute
	program := t.TempDir()
	if e := c.Unpack(context.Background(), path, program); e != nil || calls != 3 {
		t.Fatal(calls, e)
	}
}

func TestUnpackThatCannotRenameLeavesTheFolderAsItWas(t *testing.T) {
	path, c := pack(t, standIn())
	defer func(r func(string, string) error, w time.Duration) { renameDir, renameWait = r, w }(renameDir, renameWait)
	renameWait = 0
	program := t.TempDir()
	write(t, filepath.Join(program, "ffmpeg", "LICENSE.txt"), "old")
	// The old folder can be moved aside; the new one cannot take its place.
	renameDir = func(from, to string) error {
		if strings.Contains(filepath.Base(from), ".unpack-") {
			return fs.ErrPermission
		}
		return os.Rename(from, to)
	}
	e := c.Unpack(context.Background(), path, program)
	if !errors.Is(e, fs.ErrPermission) {
		t.Fatal(e)
	}
	if got := listing(t, program); !slices.Equal(got, []string{"ffmpeg", "ffmpeg/LICENSE.txt"}) {
		t.Fatal(got)
	}
}

func TestUnpackCanceled(t *testing.T) {
	path, c := pack(t, standIn())
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	program := t.TempDir()
	if e := c.Unpack(ctx, path, program); !errors.Is(e, context.Canceled) {
		t.Fatal(e)
	}
	if got := listing(t, program); len(got) != 0 {
		t.Fatal(got)
	}
}

// A program that was closed while unpacking leaves a temporary folder; the next
// time removes it, but not one that is young enough to be in use.
func TestUnpackRemovesWhatAnEarlierOneLeft(t *testing.T) {
	path, c := pack(t, standIn())
	program := t.TempDir()
	old, young := filepath.Join(program, "ffmpeg.unpack-1"), filepath.Join(program, "ffmpeg.unpack-2")
	write(t, filepath.Join(old, "ffmpeg.exe"), "half")
	write(t, filepath.Join(young, "ffmpeg.exe"), "half")
	past := time.Now().Add(-2 * time.Hour)
	if e := os.Chtimes(old, past, past); e != nil {
		t.Fatal(e)
	}
	if e := c.Unpack(context.Background(), path, program); e != nil {
		t.Fatal(e)
	}
	if _, e := os.Stat(old); !errors.Is(e, fs.ErrNotExist) {
		t.Fatal("old leftover kept", e)
	}
	if _, e := os.Stat(young); e != nil {
		t.Fatal(e)
	}
}

func repoFile(t *testing.T, name ...string) []byte {
	t.Helper()
	b, e := os.ReadFile(filepath.Join(append([]string{"..", ".."}, name...)...))
	if e != nil {
		t.Fatal(e)
	}
	return b
}

func TestExeHashIsTheOneBuildPins(t *testing.T) {
	m := regexp.MustCompile(`\$ffmpegExpectedSHA256\s*=\s*'([0-9A-Fa-f]{64})'`).FindSubmatch(repoFile(t, "scripts", "build.ps1"))
	if m == nil {
		t.Fatal("scripts/build.ps1 no longer pins $ffmpegExpectedSHA256")
	}
	if !strings.EqualFold(string(m[1]), ExeSHA256) {
		t.Fatalf("build.ps1 pins %s, the component %s", m[1], ExeSHA256)
	}
}

func TestScriptNamesTheSameComponent(t *testing.T) {
	script := repoFile(t, "scripts", "make-ffmpeg-component.ps1")
	if !bytes.HasPrefix(script, []byte{0xEF, 0xBB, 0xBF}) {
		t.Fatal("scripts/make-ffmpeg-component.ps1 must keep its UTF-8 BOM for PowerShell 5.1")
	}
	for _, want := range []string{"$componentName = '" + Name + "'", "'ffmpeg.exe'", "'LICENSE.txt'", "'COPYING.GPLv3.txt'", "'THIRD-PARTY.txt'", "'来源说明.txt'"} {
		if !bytes.Contains(script, []byte(want)) {
			t.Errorf("the script lacks %s", want)
		}
	}
}

// The script, run with the development ffmpeg, writes exactly the pinned file,
// and the package takes it. A change to one of the text files fails here: the
// component then needs a new name and new numbers.
func TestScriptMakesThePinnedComponent(t *testing.T) {
	if testing.Short() {
		t.Skip("compresses the real ffmpeg.exe")
	}
	if _, e := os.Stat(filepath.Join("..", "..", ".tools", "ffmpeg", "bin", "ffmpeg.exe")); e != nil {
		t.Skip("no ffmpeg in the development tools")
	}
	out := t.TempDir()
	cmd := exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", filepath.Join("..", "..", "scripts", "make-ffmpeg-component.ps1"), "-OutputDirectory", out)
	// Windows PowerShell started from PowerShell 7 must not inherit its module path.
	cmd.Env = slices.DeleteFunc(os.Environ(), func(v string) bool { return strings.HasPrefix(strings.ToUpper(v), "PSMODULEPATH=") })
	printed, e := cmd.CombinedOutput()
	if e != nil {
		t.Fatalf("%v\n%s", e, printed)
	}
	path := filepath.Join(out, Name)
	f, e := os.Open(path)
	if e != nil {
		t.Fatalf("%v\n%s", e, printed)
	}
	h := sha256.New()
	n, e := io.Copy(h, f)
	f.Close()
	if e != nil {
		t.Fatal(e)
	}
	if got := fmt.Sprintf("%x", h.Sum(nil)); n != Size || got != SHA256 {
		t.Fatalf("the script made %d bytes, %s\n%s", n, got, printed)
	}
	program := t.TempDir()
	if e := Pinned().Unpack(context.Background(), path, program); e != nil {
		t.Fatal(e)
	}
	if got := listing(t, program); !slices.Equal(got, installed()) {
		t.Fatal(got)
	}
}

// The notice inside the component tells its reader where the source is: the two
// archives beside the component, and the two commits. A name that changes here
// and not there would send the reader to a file that is not on the release page.
func TestNoticeNamesTheSourceArchives(t *testing.T) {
	notice := repoFile(t, "scripts", "ffmpeg-notice.txt")
	if !bytes.HasPrefix(notice, []byte{0xEF, 0xBB, 0xBF}) {
		t.Fatal("scripts/ffmpeg-notice.txt must keep its UTF-8 BOM: Notepad reads it as the system code page otherwise")
	}
	if len(SourceArchives()) != 2 {
		t.Fatalf("SourceArchives() = %v, want the FFmpeg source and the build scripts", SourceArchives())
	}
	for _, archive := range SourceArchives() {
		if got := bytes.Count(notice, []byte(archive.Name)); got != 2 {
			t.Errorf("the notice names %s %d time(s), want once in Chinese and once in English", archive.Name, got)
		}
	}
	for _, commit := range []string{"a8029b6528fecbcb5d99b331cfc76e6467b9bc77", "b9ebe81995b58cd4e3177a6c0ad5dc2392f7f7fd"} {
		if !bytes.Contains(notice, []byte("/tree/"+commit)) {
			t.Errorf("the notice lacks the address of commit %s", commit)
		}
	}
	// The daily build's own download address is gone upstream: it must not come back.
	if bytes.Contains(notice, []byte("/releases/download/autobuild-")) {
		t.Error("the notice points at a BtbN daily build's download, which BtbN removes after a while")
	}
}

// The sizes the admin tool asks of the release are those of the two files the
// provider keeps (.tools, ignored by Git: skipped where it is not there).
func TestPinnedArchiveSizesAreThoseOfTheKeptFiles(t *testing.T) {
	for _, archive := range SourceArchives() {
		info, e := os.Stat(filepath.Join("..", "..", ".tools", "ffmpeg-dl", "source", archive.Name))
		if e != nil {
			t.Skip("the source archives are not on this computer: " + e.Error())
		}
		if info.Size() != archive.Size {
			t.Errorf("%s is %d bytes, pinned %d", archive.Name, info.Size(), archive.Size)
		}
	}
}

// "Present" is only that ffmpeg.exe is there, so its contents must be on the
// disk before the folder gets its name: after a power loss a name may survive
// what was written behind it.
func TestUnpackFlushesEveryFileBeforeTheFolderCounts(t *testing.T) {
	path, c := pack(t, standIn())
	program := t.TempDir()
	flushed := map[string]int64{}
	old := syncFile
	defer func() { syncFile = old }()
	syncFile = func(f *os.File) error {
		if _, e := os.Stat(filepath.Join(program, Dir)); !errors.Is(e, fs.ErrNotExist) {
			t.Errorf("%s was flushed after the folder had its name", f.Name())
		}
		info, e := f.Stat()
		if e != nil {
			t.Fatal(e)
		}
		flushed[Dir+"/"+filepath.Base(f.Name())] = info.Size()
		return old(f)
	}
	if e := c.Unpack(context.Background(), path, program); e != nil {
		t.Fatal(e)
	}
	for _, en := range standIn() {
		if flushed[en.name] != int64(len(en.body)) {
			t.Errorf("%s: flushed %d bytes of %d", en.name, flushed[en.name], len(en.body))
		}
	}
}

func TestUnpackThatCannotFlushInstallsNothing(t *testing.T) {
	path, c := pack(t, standIn())
	program := t.TempDir()
	old := syncFile
	defer func() { syncFile = old }()
	full := errors.New("the disk is full")
	syncFile = func(*os.File) error { return full }
	e := c.Unpack(context.Background(), path, program)
	var told *i18n.Error
	if !errors.As(e, &told) || told.Key != "component.err.write" || !errors.Is(e, full) {
		t.Fatalf("%v", e)
	}
	if got := listing(t, program); len(got) != 0 {
		t.Errorf("left %q", got)
	}
}
