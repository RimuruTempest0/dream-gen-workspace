package packcheck

import (
	"archive/zip"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"imageworkbench/internal/core"
	"imageworkbench/internal/update"
)

const testKey = "sk-packcheck-fixture-0123456789"

func testData(t *testing.T) string {
	root := filepath.Join(t.TempDir(), "data")
	st, e := core.Open(root)
	if e != nil {
		t.Fatal(e)
	}
	defer st.Close()
	sealed, e := core.Protect([]byte(testKey))
	if e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(filepath.Join(root, "secrets", "fixture.bin"), sealed, 0600); e != nil {
		t.Fatal(e)
	}
	conns := []core.Connection{
		{ID: "llm", Kind: "llm", Name: "Fixture LLM supplier", BaseURL: "https://llm.fixture-supplier.test/v1", Model: "m", Credential: "fixture"},
		{ID: "image", Name: "Fixture image relay", BaseURL: "https://relay.fixture-images.test/v1/", Model: "m"},
	}
	for _, c := range conns {
		if e = st.Put("connection", c.ID, c); e != nil {
			t.Fatal(e)
		}
	}
	return root
}

func testZip(t *testing.T, files map[string][]byte) string {
	path := filepath.Join(t.TempDir(), "shipping.zip")
	f, e := os.Create(path)
	if e != nil {
		t.Fatal(e)
	}
	w := zip.NewWriter(f)
	for name, body := range files {
		entry, e := w.Create(name)
		if e != nil {
			t.Fatal(e)
		}
		entry.Write(body)
	}
	if e = w.Close(); e != nil {
		t.Fatal(e)
	}
	f.Close()
	return path
}

func clean() map[string][]byte {
	// Vendor files may mention a common word that is also a connection name.
	return map[string][]byte{"ImageWorkbench.exe": []byte("app"), "runtime/msedge.dll": []byte("rt Fixture LLM supplier"), "agent/claude-code/claude.exe": []byte("agent Fixture image relay"), "使用说明.txt": []byte("help")}
}

func TestCleanPackagePasses(t *testing.T) {
	findings, e := Check(testZip(t, clean()), Options{DataDirs: []Data{{Dir: testData(t)}}})
	if e != nil || len(findings) != 0 {
		t.Fatal(e, findings)
	}
}

func TestManualsInEveryLanguageShipButAreSearched(t *testing.T) {
	root := testData(t)
	files := clean()
	for _, m := range update.Manuals {
		files[m] = []byte("Image Workbench")
	}
	if findings, e := Check(testZip(t, files), Options{DataDirs: []Data{{Dir: root}}}); e != nil || len(findings) != 0 {
		t.Fatal(e, findings)
	}
	files["사용 설명서.txt"] = []byte("relay.fixture-images.test/v1")
	files["Guide.txt"] = []byte("help")
	findings, e := Check(testZip(t, files), Options{DataDirs: []Data{{Dir: root}}})
	joined := strings.Join(findings, "\n")
	if e != nil || !strings.Contains(joined, "found in 사용 설명서.txt") || !strings.Contains(joined, "unexpected file in shipping ZIP: Guide.txt") {
		t.Fatal(e, findings)
	}
}

func TestConnectionDetailsAndProfileFilesFail(t *testing.T) {
	root := testData(t)
	sealed, _ := os.ReadFile(filepath.Join(root, "secrets", "fixture.bin"))
	cases := map[string]map[string][]byte{
		"LLM connection API key":            {"ImageWorkbench.exe": []byte("x" + testKey + "x")},
		"LLM connection encrypted key":      {"agent/claude-code/claude.exe": sealed},
		"image relay connection address":    {"使用说明.txt": []byte("see relay.fixture-images.test/v1 for help")},
		"image relay connection host":       {"runtime/a.json": utf16le("relay.fixture-images.test")},
		"LLM connection name":               {"version.json": []byte(`{"n":"Fixture LLM supplier"}`)},
		"unexpected file":                   {"data/app.db": []byte("db")},
		"unexpected file in shipping ZIP: ": {"data-location.txt": []byte("D:/x")},
	}
	for want, extra := range cases {
		files := clean()
		for k, v := range extra {
			files[k] = v
		}
		findings, e := Check(testZip(t, files), Options{DataDirs: []Data{{Dir: root}}})
		if e != nil {
			t.Fatal(e)
		}
		joined := strings.Join(findings, "\n")
		if !strings.Contains(joined, want) {
			t.Errorf("%s not reported: %q", want, findings)
		}
		if strings.Contains(joined, testKey) || strings.Contains(joined, "fixture-images") {
			t.Errorf("finding printed a secret value: %q", findings)
		}
	}
}

func TestCustomerPackageAllowsCustomerFileAndRejectsPlainKeys(t *testing.T) {
	files := clean()
	files["customer.dat"] = []byte(`{"format":1,"payload":"sealed"}`)
	if findings, e := Check(testZip(t, files), Options{}); e != nil || len(findings) != 1 || !strings.Contains(findings[0], "customer.dat") {
		t.Fatal("customer.dat must be rejected outside customer mode", findings, e)
	}
	secrets := []Secret{{Kind: "customer image key", Value: "sk-customer-formal-1234"}}
	if findings, e := Check(testZip(t, files), Options{CustomerFile: true, Secrets: secrets}); e != nil || len(findings) != 0 {
		t.Fatal(findings, e)
	}
	files["customer.dat"] = []byte(`{"key":"sk-customer-formal-1234"}`)
	findings, e := Check(testZip(t, files), Options{CustomerFile: true, Secrets: secrets})
	if e != nil || len(findings) != 1 || !strings.Contains(findings[0], "customer image key found in customer.dat") || strings.Contains(findings[0], "sk-") {
		t.Fatal(findings, e)
	}
}

// The bundled ffmpeg (0.9.3) ships as five files in ffmpeg/; ffmpeg.exe is a
// vendor file (searched for addresses and keys only), and nothing else of the
// download (ffprobe.exe, ffplay.exe, doc/) is allowed.
func TestBundledFFmpegShipsAsFiveFilesAndNothingElse(t *testing.T) {
	root := testData(t)
	files := clean()
	files["ffmpeg/ffmpeg.exe"] = []byte("encoder Fixture LLM supplier")
	files["ffmpeg/LICENSE.txt"] = []byte("LGPL")
	files["ffmpeg/COPYING.GPLv3.txt"] = []byte("GPLv3")
	files["ffmpeg/THIRD-PARTY.txt"] = []byte("libass: ISC")
	files["ffmpeg/来源说明.txt"] = []byte("from https://github.com/BtbN/FFmpeg-Builds")
	if findings, e := Check(testZip(t, files), Options{DataDirs: []Data{{Dir: root}}}); e != nil || len(findings) != 0 {
		t.Fatal(e, findings)
	}
	for _, extra := range []string{"ffmpeg/ffprobe.exe", "ffmpeg/ffplay.exe", "ffmpeg/doc/readme.txt", "ffmpeg.exe"} {
		bad := clean()
		bad["ffmpeg/ffmpeg.exe"] = []byte("x")
		bad[extra] = []byte("x")
		findings, e := Check(testZip(t, bad), Options{DataDirs: []Data{{Dir: root}}})
		if e != nil || !strings.Contains(strings.Join(findings, "\n"), "unexpected file in shipping ZIP: "+extra) {
			t.Errorf("%s was not reported: %v %v", extra, e, findings)
		}
	}
	// A relay address in any notice or license file is found, and in ffmpeg.exe too.
	for _, name := range []string{"ffmpeg/来源说明.txt", "ffmpeg/THIRD-PARTY.txt", "ffmpeg/COPYING.GPLv3.txt", "ffmpeg/ffmpeg.exe"} {
		bad := clean()
		bad["ffmpeg/ffmpeg.exe"] = []byte("x")
		bad["ffmpeg/LICENSE.txt"] = []byte("x")
		bad["ffmpeg/COPYING.GPLv3.txt"] = []byte("x")
		bad["ffmpeg/THIRD-PARTY.txt"] = []byte("x")
		bad["ffmpeg/来源说明.txt"] = []byte("x")
		bad[name] = []byte("see relay.fixture-images.test/v1")
		findings, e := Check(testZip(t, bad), Options{DataDirs: []Data{{Dir: root}}})
		if e != nil || !strings.Contains(strings.Join(findings, "\n"), "found in "+name) {
			t.Errorf("%s: %v %v", name, e, findings)
		}
	}
}

func TestBundledFFmpegAllowlistMatchesBuildScript(t *testing.T) {
	b, e := os.ReadFile(filepath.Join("..", "..", "scripts", "build.ps1"))
	if e != nil {
		t.Skip(e)
	}
	script := string(b)
	count := 0
	for _, entry := range shipping {
		if !strings.HasPrefix(entry, "ffmpeg/") {
			continue
		}
		count++
		file := strings.TrimPrefix(entry, "ffmpeg/")
		if !strings.Contains(script, file) {
			t.Errorf("packcheck allowlist entry %q is not referenced in scripts/build.ps1", entry)
		}
	}
	if count == 0 {
		t.Fatal("no ffmpeg/ entries found in shipping allowlist")
	}
}
