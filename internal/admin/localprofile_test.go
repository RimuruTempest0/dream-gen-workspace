package admin

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"imageworkbench/internal/core"
)

// The tests of the privacy check against the provider's own connections. Every
// source folder, program folder and data folder here is a temporary one.

// dataFolder makes a data folder of a program with one connection to host.
func dataFolder(t *testing.T, dir, host string) {
	t.Helper()
	st, e := core.Open(dir)
	if e != nil {
		t.Fatal(e)
	}
	defer st.Close()
	if e = st.Put("connection", "c", core.Connection{ID: "c", Name: "Fixture " + host, BaseURL: "https://" + host + "/v1", Model: "m"}); e != nil {
		t.Fatal(e)
	}
}

func put(t *testing.T, path, body string) {
	t.Helper()
	if e := os.MkdirAll(filepath.Dir(path), 0o755); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(path, []byte(body), 0o644); e != nil {
		t.Fatal(e)
	}
}

// record writes .local\<name> of the source folder, pointing at a program folder.
func record(t *testing.T, repo, name, app string) {
	t.Helper()
	put(t, filepath.Join(repo, ".local", name), app)
}

// twoProfiles is a source folder like the provider's: the default record, whose
// data lies in the program folder, and the "canvas" record, whose data is where
// the program folder's data-location.txt says.
func twoProfiles(t *testing.T, repo string) {
	t.Helper()
	first := filepath.Join(t.TempDir(), "ImageWorkbench-0.8.3")
	dataFolder(t, filepath.Join(first, "data"), "relay.default-profile.test")
	record(t, repo, "profile-source.txt", first)
	second := filepath.Join(t.TempDir(), "ImageWorkbench-0.9.19")
	elsewhere := filepath.Join(t.TempDir(), "canvas-data")
	dataFolder(t, elsewhere, "relay.canvas-profile.test")
	put(t, filepath.Join(second, "data-location.txt"), elsewhere+"\r\n")
	record(t, repo, "profile-source-canvas.txt", second+"\n")
}

func TestPackagesAreCheckedAgainstEveryRecordedLocalProfile(t *testing.T) {
	for _, host := range []string{"relay.default-profile.test", "relay.canvas-profile.test"} {
		a := open(t)
		repo := creativeRepo(t, a, "0.9.20")
		twoProfiles(t, repo)
		_, e := a.BuildCreative(context.Background(), "0.9.20", "说明", "Notes", fakeBuilder{update: true, leak: host}, func(string) {})
		if e == nil || !strings.Contains(e.Error(), "检查未通过") {
			t.Fatalf("a public package with the address of %s was accepted: %v", host, e)
		}
		if strings.Contains(e.Error(), host) {
			t.Fatal("the finding prints the address", e)
		}
	}

	// A hosted user's package is checked against them too.
	a := open(t)
	repo := creativeRepo(t, a, "0.9.20")
	twoProfiles(t, repo)
	stock(t, a, 1, "")
	c, _ := a.CreateCustomer("客户", 0, -1)
	a.AutoAssign(c.ID)
	if _, e := a.BuildCreative(context.Background(), "0.9.20", "说明", "Notes", fakeBuilder{update: true}, func(string) {}); e != nil {
		t.Fatal(e)
	}
	put(t, filepath.Join(repo, "release", "creative", "build", "0.9.20", "使用说明.txt"), "see relay.canvas-profile.test")
	if _, e := a.BuildPackage(context.Background(), c.ID, "0.9.20", func(string) {}); e == nil || !strings.Contains(e.Error(), "检查未通过") {
		t.Fatal("a hosted package with an address of the canvas profile was accepted:", e)
	}
}

func TestBuildSaysWhichLocalProfilesWereChecked(t *testing.T) {
	build := func(prepare func(repo string)) string {
		a := open(t)
		repo := creativeRepo(t, a, "0.9.20")
		prepare(repo)
		var logs []string
		if _, e := a.BuildCreative(context.Background(), "0.9.20", "说明", "Notes", fakeBuilder{update: true}, func(s string) { logs = append(logs, s) }); e != nil {
			t.Fatal(e)
		}
		return strings.Join(logs, "\n")
	}
	// A computer that never had a local profile: the build goes on and says so.
	if log := build(func(string) {}); !strings.Contains(log, "没有记录过本机配置") || !strings.Contains(log, "没有检查本机连接") {
		t.Fatal(log)
	}
	// Other files of .local are not records.
	if log := build(func(repo string) {
		record(t, repo, "notes.txt", "x")
		record(t, repo, "profile-source.txt.bak", "x")
	}); !strings.Contains(log, "没有记录过本机配置") {
		t.Fatal(log)
	}
	if log := build(func(repo string) { twoProfiles(t, repo) }); !strings.Contains(log, "profile-source.txt") || !strings.Contains(log, "profile-source-canvas.txt") || strings.Contains(log, "没有检查本机连接") {
		t.Fatal(log)
	}
}

// A record whose program or data is gone stops the build before it starts, with
// the record's file name: skipping it would ship without the check.
func TestABrokenLocalProfileRecordStopsTheBuild(t *testing.T) {
	cases := map[string]func(t *testing.T) string{
		"the program folder is gone": func(t *testing.T) string {
			return filepath.Join(t.TempDir(), "removed")
		},
		"data-location.txt points at a folder that is gone": func(t *testing.T) string {
			app := t.TempDir()
			dataFolder(t, filepath.Join(app, "data"), "relay.stale.test")
			put(t, filepath.Join(app, "data-location.txt"), filepath.Join(app, "moved-away"))
			return app
		},
		"no database": func(t *testing.T) string {
			app := t.TempDir()
			os.MkdirAll(filepath.Join(app, "data", "secrets"), 0o755)
			return app
		},
		"no secrets folder": func(t *testing.T) string {
			app := t.TempDir()
			put(t, filepath.Join(app, "data", "app.db"), "")
			return app
		},
		"an empty database": func(t *testing.T) string {
			app := t.TempDir()
			os.MkdirAll(filepath.Join(app, "data", "secrets"), 0o755)
			put(t, filepath.Join(app, "data", "app.db"), "")
			return app
		},
		"a database that cannot be read": func(t *testing.T) string {
			app := t.TempDir()
			os.MkdirAll(filepath.Join(app, "data", "secrets"), 0o755)
			put(t, filepath.Join(app, "data", "app.db"), strings.Repeat("not a database ", 200))
			return app
		},
		"an empty record":      func(*testing.T) string { return "\r\n" },
		"not an absolute path": func(*testing.T) string { return `release\ImageWorkbench-0.9.19` },
	}
	for name, app := range cases {
		t.Run(name, func(t *testing.T) {
			a := open(t)
			repo := creativeRepo(t, a, "0.9.20")
			stock(t, a, 1, "")
			c, _ := a.CreateCustomer("客户", 0, -1)
			a.AutoAssign(c.ID)
			if _, e := a.BuildCreative(context.Background(), "0.9.20", "说明", "Notes", fakeBuilder{update: true}, func(string) {}); e != nil {
				t.Fatal(e)
			}
			// The default record is good: the broken one is not skipped because of it.
			twoProfiles(t, repo)
			record(t, repo, "profile-source-old.txt", app(t))
			built := false
			_, e := a.BuildCreative(context.Background(), "0.9.20", "说明", "Notes", builderFunc(func() { built = true }), func(string) {})
			if e == nil || !strings.Contains(e.Error(), "profile-source-old.txt") || built {
				t.Fatal("public build:", e, built)
			}
			if _, e = a.BuildPackage(context.Background(), c.ID, "0.9.20", func(string) {}); e == nil || !strings.Contains(e.Error(), "profile-source-old.txt") {
				t.Fatal("hosted package:", e)
			}
			if len(a.State().Customers[0].Deliveries) != 0 {
				t.Fatal("a delivery was recorded")
			}
		})
	}
}

// The refusal gives the whole command that writes the record again, for the
// record it is about: without -ProfileName the script would overwrite the
// default record and leave the named one broken.
func TestABrokenRecordIsRefusedWithTheCommandThatWritesIt(t *testing.T) {
	const script = `powershell -ExecutionPolicy Bypass -File scripts\remember-profile.ps1`
	const directory = `-ApplicationDirectory '<已配置的程序目录>'`
	for name, command := range map[string]string{
		"profile-source.txt":        script + " " + directory,
		"profile-source-canvas.txt": script + " -ProfileName canvas " + directory,
		"profile-source-Old2.txt":   script + " -ProfileName Old2 " + directory,
		// Not a name the script can write: only deleting it is left.
		"profile-source-canvas - 副本.txt": "",
	} {
		a := open(t)
		repo := creativeRepo(t, a, "0.9.20")
		record(t, repo, name, filepath.Join(t.TempDir(), "removed"))
		_, e := a.BuildCreative(context.Background(), "0.9.20", "说明", "Notes", fakeBuilder{update: true}, func(string) {})
		if e == nil || !strings.Contains(e.Error(), name) {
			t.Fatal(name, e)
		}
		if command != "" && !strings.Contains(e.Error(), command) {
			t.Errorf("%s: %q lacks %q", name, e, command)
		}
		if command == "" && (strings.Contains(e.Error(), "remember-profile") || !strings.Contains(e.Error(), "删掉")) {
			t.Errorf("%s: %q", name, e)
		}
	}
}

// A finding says which record's connection it is and what kind of connection:
// the values themselves are never printed.
func TestAFindingNamesItsRecordAndTheKindOfConnection(t *testing.T) {
	a := open(t)
	repo := creativeRepo(t, a, "0.9.20")
	twoProfiles(t, repo)
	app := t.TempDir()
	st, e := core.Open(filepath.Join(app, "data"))
	if e != nil {
		t.Fatal(e)
	}
	for id, c := range map[string]core.Connection{
		"v": {ID: "v", Kind: "video", Name: "Fixture video line", BaseURL: "https://video.fixture-line.test/v1", Model: "m"},
		"l": {ID: "l", Kind: "llm", Name: "Fixture language line", BaseURL: "https://llm.fixture-line.test/v1", Model: "m"},
	} {
		if e = st.Put("connection", id, c); e != nil {
			t.Fatal(e)
		}
	}
	st.Close()
	record(t, repo, "profile-source-third.txt", app)
	leak := "video.fixture-line.test llm.fixture-line.test relay.canvas-profile.test"
	_, e = a.BuildCreative(context.Background(), "0.9.20", "说明", "Notes", fakeBuilder{update: true, leak: leak}, func(string) {})
	if e == nil {
		t.Fatal("accepted")
	}
	for _, want := range []string{
		"video connection host found in ImageWorkbench.exe (from profile-source-third.txt)",
		"LLM connection host found in ImageWorkbench.exe (from profile-source-third.txt)",
		"image relay connection host found in ImageWorkbench.exe (from profile-source-canvas.txt)",
	} {
		if !strings.Contains(e.Error(), want) {
			t.Errorf("%q lacks %q", e, want)
		}
	}
	if strings.Contains(e.Error(), "fixture-line") || strings.Contains(e.Error(), "profile-source.txt") {
		t.Error("a value or a record with no finding is in the message:", e)
	}
}
