package core

import (
	"database/sql"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// oldDataFolder is a data folder as an older program leaves it: a saved
// connection with its key, a project, and no note of the program version.
func oldDataFolder(t *testing.T) (root string, conn Connection) {
	t.Helper()
	root = filepath.Join(t.TempDir(), "中文 数据")
	return root, oldDataFolderAt(t, root)
}

func oldDataFolderAt(t *testing.T, root string) (conn Connection) {
	t.Helper()
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	saved, e := s.SaveConnection(ConnectionInput{Kind: "image", Name: "老线路", BaseURL: "https://relay.example.com/v1", Model: "m", Key: "sk-old-secret-1234"})
	if e != nil {
		t.Fatal(e)
	}
	if e = s.store.Get("connection", saved.ID, &conn); e != nil || conn.Credential == "" {
		t.Fatal(conn, e)
	}
	if e = s.store.Delete("preferences", programVersionPrefKey); e != nil {
		t.Fatal(e)
	}
	s.Dispose()
	return conn
}

// noteCount is how many version notes the database holds.
func noteCount(t *testing.T, root string) int {
	t.Helper()
	return queryOne[int](t, filepath.Join(root, "app.db"), markerQuery)
}

// blockMusic puts a file where Open makes a folder, so the start fails; the
// returned func takes it away again.
func blockMusic(t *testing.T, root string) func() {
	t.Helper()
	path := filepath.Join(root, musicDir)
	if e := os.RemoveAll(path); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(path, []byte("x"), 0o600); e != nil {
		t.Fatal(e)
	}
	return func() {
		if e := os.Remove(path); e != nil {
			t.Fatal(e)
		}
	}
}

// A copy that failed on a start that did not come up is tried again: nothing
// was said, so nothing may be forgotten. Whether the start fails while the data
// folder is opened or after it.
func TestAFailedCopyIsNotForgottenByAStartThatDoesNotOpen(t *testing.T) {
	for name, breakStart := range map[string]func(t *testing.T, root string) func(){
		"while opening": blockMusic,
		"after opening": func(t *testing.T, root string) func() {
			// A task record this program cannot read: valid JSON of the wrong shape.
			execOn(t, root, `INSERT INTO objects(kind,id,body,created) VALUES('task','bad','{"status":5}','x')`)
			return func() { execOn(t, root, `DELETE FROM objects WHERE id='bad'`) }
		},
	} {
		t.Run(name, func(t *testing.T) {
			root, _ := oldDataFolder(t)
			// A file where the folder of the copies goes: the copy fails.
			copies := filepath.Join(root, "backups")
			if e := os.WriteFile(copies, []byte("x"), 0o600); e != nil {
				t.Fatal(e)
			}
			mend := breakStart(t, root)
			if s, e := NewService(root); e == nil {
				s.Dispose()
				t.Fatal("the start was meant to fail")
			}
			if n := noteCount(t, root); n != 0 {
				t.Fatal("the version was noted by a start that did not open and had no copy")
			}
			mend()
			if e := os.Remove(copies); e != nil {
				t.Fatal(e)
			}
			if notice := startAndStop(t, root); notice != "" {
				t.Fatal("notice after a good copy:", notice)
			}
			if names := upgradeCopies(t, root); len(names) != 1 {
				t.Fatal("no copy on the start that opened:", names)
			}
			if v := markerOf(t, root); v != `"`+AppVersion+`"` {
				t.Fatal("recorded version:", v)
			}
		})
	}
}

// A good copy is noted at once: a start that keeps failing does not copy again
// and push it out.
func TestAGoodCopyIsNotTakenAgainAfterAStartThatDoesNotOpen(t *testing.T) {
	root, _ := oldDataFolder(t)
	mend := blockMusic(t, root)
	for range 2 {
		if s, e := NewService(root); e == nil {
			s.Dispose()
			t.Fatal("the start was meant to fail")
		}
	}
	mend()
	startAndStop(t, root)
	if names := upgradeCopies(t, root); len(names) != 1 {
		t.Fatal("copies:", names)
	}
}

// The copy comes before the program's own first writes: it is not made where it
// would fill the disk.
func TestNoUpgradeCopyOnANearlyFullDisk(t *testing.T) {
	size := func(t *testing.T, path string) uint64 {
		t.Helper()
		info, e := os.Stat(path)
		if e != nil {
			t.Fatal(e)
		}
		return uint64(info.Size())
	}
	withFree := func(t *testing.T, free uint64, ok bool) {
		t.Helper()
		old := diskFreeSpace
		diskFreeSpace = func(string) (uint64, bool) { return free, ok }
		t.Cleanup(func() { diskFreeSpace = old })
	}
	for _, tc := range []struct {
		name   string
		short  uint64 // how much less than the database and the margin is free
		copies int
	}{{"one byte short", 1, 0}, {"just enough", 0, 1}} {
		t.Run(tc.name, func(t *testing.T) {
			root, _ := oldDataFolder(t)
			withFree(t, size(t, filepath.Join(root, "app.db"))+(200<<20)-tc.short, true)
			s, e := NewService(root)
			if e != nil {
				t.Fatal("the start was stopped:", e)
			}
			notice := s.TakeStartupNotice()
			s.Dispose()
			if names := upgradeCopies(t, root); len(names) != tc.copies {
				t.Fatal("copies:", names)
			}
			if tc.copies == 0 && (!strings.Contains(notice, "快满") || !strings.Contains(notice, "200 MB")) {
				t.Fatal("notice:", notice)
			}
			if tc.copies == 1 && notice != "" {
				t.Fatal("notice:", notice)
			}
		})
	}
	// What is still in the write-ahead log is part of what the copy needs.
	t.Run("the write-ahead log counts", func(t *testing.T) {
		source := filepath.Join(t.TempDir(), "source")
		st, e := Open(source)
		if e != nil {
			t.Fatal(e)
		}
		defer st.Close()
		if _, e = st.db.Exec(`PRAGMA wal_autocheckpoint=0`); e != nil {
			t.Fatal(e)
		}
		if e = st.Put("project", "p1", Project{ID: "p1", Name: "x"}); e != nil {
			t.Fatal(e)
		}
		root := t.TempDir()
		for _, name := range []string{"app.db", "app.db-wal"} {
			if e = copyExclusive(filepath.Join(source, name), filepath.Join(root, name)); e != nil {
				t.Fatal(e)
			}
		}
		withFree(t, size(t, filepath.Join(root, "app.db"))+(200<<20), true)
		startAndStop(t, root)
		if names := upgradeCopies(t, root); len(names) != 0 {
			t.Fatal("copies:", names)
		}
	})
	// A volume that cannot say how much is free is copied to all the same.
	t.Run("unknown", func(t *testing.T) {
		root, _ := oldDataFolder(t)
		withFree(t, 0, false)
		startAndStop(t, root)
		if names := upgradeCopies(t, root); len(names) != 1 {
			t.Fatal("copies:", names)
		}
	})
}

// The real volume answers, so the check is not silently off.
func TestTheDataFoldersVolumeSaysWhatIsFree(t *testing.T) {
	free, ok := diskFreeSpace(t.TempDir())
	if !ok || free == 0 {
		t.Fatal(free, ok)
	}
}

// A data folder whose path holds [ ] is cleaned of a cut-off copy like any other.
func TestACutOffCopyIsRemovedWhateverThePathHolds(t *testing.T) {
	root := filepath.Join(t.TempDir(), "数据 [1]")
	oldDataFolderAt(t, root)
	cut := filepath.Join(root, "backups", ".partial-123")
	if e := os.MkdirAll(cut, 0o700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(filepath.Join(cut, "app.db"), []byte("half"), 0o600); e != nil {
		t.Fatal(e)
	}
	startAndStop(t, root)
	names := upgradeCopies(t, root)
	if len(names) != 1 || !strings.HasPrefix(names[0], "before-") {
		t.Fatal("left in backups:", names)
	}
}

func upgradeCopies(t *testing.T, root string) []string {
	t.Helper()
	entries, e := os.ReadDir(filepath.Join(root, "backups"))
	if os.IsNotExist(e) {
		return nil
	}
	if e != nil {
		t.Fatal(e)
	}
	names := []string{}
	for _, v := range entries {
		names = append(names, v.Name())
	}
	return names
}

func startAndStop(t *testing.T, root string) (notice string) {
	t.Helper()
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	notice = s.TakeStartupNotice()
	s.Dispose()
	return notice
}

func queryOne[T any](t *testing.T, path, query string, args ...any) (v T) {
	t.Helper()
	db, e := sql.Open("sqlite", path)
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	if e = db.QueryRow(query, args...).Scan(&v); e != nil {
		t.Fatal(query, e)
	}
	return v
}

func execOn(t *testing.T, root, query string) {
	t.Helper()
	db, e := sql.Open("sqlite", filepath.Join(root, "app.db"))
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	if _, e = db.Exec(query); e != nil {
		t.Fatal(query, e)
	}
}

const markerQuery = `SELECT COUNT(*) FROM objects WHERE kind='preferences' AND id='program-version'`

func markerOf(t *testing.T, root string) string {
	t.Helper()
	return queryOne[string](t, filepath.Join(root, "app.db"), `SELECT body FROM objects WHERE kind='preferences' AND id='program-version'`)
}

// The first start of a newer program copies the database and the encrypted keys
// before anything is migrated or written, once.
func TestAnOlderDataFolderIsCopiedBeforeItIsOpened(t *testing.T) {
	root, conn := oldDataFolder(t)
	// As a database that still has to be migrated: the copy must not be.
	execOn(t, root, `PRAGMA user_version=0`)

	if notice := startAndStop(t, root); notice != "" {
		t.Fatal("notice after a good copy:", notice)
	}
	names := upgradeCopies(t, root)
	if len(names) != 1 || !regexp.MustCompile(`^before-`+regexp.QuoteMeta(AppVersion)+`-\d{8}-\d{6}$`).MatchString(names[0]) {
		t.Fatal("copies:", names)
	}
	dir := filepath.Join(root, "backups", names[0])
	db := filepath.Join(dir, "app.db")
	if v := queryOne[int](t, db, `PRAGMA user_version`); v != 0 {
		t.Fatal("the copy was taken after the migration: user_version", v)
	}
	if n := queryOne[int](t, db, markerQuery); n != 0 {
		t.Fatal("the copy was taken after the version was recorded")
	}
	if n := queryOne[int](t, db, `SELECT COUNT(*) FROM objects WHERE kind='connection' AND id=?`, conn.ID); n != 1 {
		t.Fatal("the copy lacks the connection")
	}
	want, e := os.ReadFile(filepath.Join(root, "secrets", conn.Credential+".bin"))
	if e != nil {
		t.Fatal(e)
	}
	got, e := os.ReadFile(filepath.Join(dir, "secrets", conn.Credential+".bin"))
	if e != nil || !slices.Equal(got, want) {
		t.Fatal("the copy lacks the key file", e)
	}
	held, e := os.ReadDir(dir)
	if e != nil || len(held) != 2 {
		t.Fatal("the copy holds more than the database and the keys", held, e)
	}
	if v := markerOf(t, root); v != `"`+AppVersion+`"` {
		t.Fatal("recorded version:", v)
	}
	if v := queryOne[int](t, filepath.Join(root, "app.db"), `PRAGMA user_version`); v != schemaVersion {
		t.Fatal("not migrated:", v)
	}
	if n := queryOne[int](t, filepath.Join(root, "app.db"), `SELECT COUNT(*) FROM app_logs WHERE instr(message,?)>0`, names[0]); n != 1 {
		t.Fatal("the copy is not in the log")
	}

	startAndStop(t, root)
	if again := upgradeCopies(t, root); !slices.Equal(again, names) {
		t.Fatal("copied again on the next start:", again)
	}
}

// What was still in the write-ahead log (the older program was killed) is in the copy.
func TestTheUpgradeCopyHoldsWhatWasNotYetInTheDatabaseFile(t *testing.T) {
	source := filepath.Join(t.TempDir(), "source")
	st, e := Open(source)
	if e != nil {
		t.Fatal(e)
	}
	defer st.Close()
	if _, e = st.db.Exec(`PRAGMA wal_autocheckpoint=0`); e != nil {
		t.Fatal(e)
	}
	if e = st.Put("project", "p1", Project{ID: "p1", Name: "只在日志里"}); e != nil {
		t.Fatal(e)
	}
	// The files as they are while the program runs: a killed program leaves them so.
	root := t.TempDir()
	for _, name := range []string{"app.db", "app.db-wal"} {
		if e = copyExclusive(filepath.Join(source, name), filepath.Join(root, name)); e != nil {
			t.Fatal(e)
		}
	}
	startAndStop(t, root)
	names := upgradeCopies(t, root)
	if len(names) != 1 {
		t.Fatal("copies:", names)
	}
	db := filepath.Join(root, "backups", names[0], "app.db")
	if n := queryOne[int](t, db, `SELECT COUNT(*) FROM objects WHERE kind='project' AND id='p1'`); n != 1 {
		t.Fatal("the copy lacks what was in the write-ahead log")
	}
}

func TestOnlyAnOlderProgramVersionLeadsToACopy(t *testing.T) {
	for _, tc := range []struct {
		marker string
		copies int
	}{
		{`"0.8.3"`, 1},
		{`"0.9.9"`, 1}, // 0.9.9 is older than 0.9.20 although it sorts after it as text
		{`"nonsense"`, 1},
		{`"` + AppVersion + `"`, 0},
		{`"99.0.0"`, 0},
	} {
		t.Run(strings.Trim(tc.marker, `"`), func(t *testing.T) {
			root, _ := oldDataFolder(t)
			execOn(t, root, `INSERT INTO objects(kind,id,body,created) VALUES('preferences','program-version','`+tc.marker+`','x')`)
			startAndStop(t, root)
			if names := upgradeCopies(t, root); len(names) != tc.copies {
				t.Fatal("copies:", names)
			}
			if v := markerOf(t, root); v != `"`+AppVersion+`"` {
				t.Fatal("recorded version:", v)
			}
		})
	}
}

func TestANewDataFolderIsNotCopied(t *testing.T) {
	root := filepath.Join(t.TempDir(), "new")
	startAndStop(t, root)
	if names := upgradeCopies(t, root); len(names) != 0 {
		t.Fatal("copies of a new folder:", names)
	}
	if v := markerOf(t, root); v != `"`+AppVersion+`"` {
		t.Fatal("recorded version:", v)
	}
	// A database that was made and never used counts as new too.
	empty := filepath.Join(t.TempDir(), "empty")
	st, e := Open(empty)
	if e != nil {
		t.Fatal(e)
	}
	st.Close()
	startAndStop(t, empty)
	if names := upgradeCopies(t, empty); len(names) != 0 {
		t.Fatal("copies of an unused folder:", names)
	}
}

func TestTheNewestThreeUpgradeCopiesAreKept(t *testing.T) {
	root, _ := oldDataFolder(t)
	// By their time, not by their name: 0.9.9 sorts after 0.9.100 as text.
	old := []string{"before-0.9.9-20250101-000000", "before-0.9.100-20250301-000000", "before-0.9.12-20250201-000000", "before-0.9.30-20240101-000000"}
	others := []string{"my own copy", "before-0.9.1-20200101-000000 keep"}
	for _, name := range append(slices.Clone(old), others...) {
		if e := os.MkdirAll(filepath.Join(root, "backups", name, "secrets"), 0o700); e != nil {
			t.Fatal(e)
		}
	}
	startAndStop(t, root)
	names := upgradeCopies(t, root)
	for _, gone := range []string{"before-0.9.9-20250101-000000", "before-0.9.30-20240101-000000"} {
		if slices.Contains(names, gone) {
			t.Fatal("an old copy was kept:", names)
		}
	}
	for _, kept := range append([]string{"before-0.9.100-20250301-000000", "before-0.9.12-20250201-000000"}, others...) {
		if !slices.Contains(names, kept) {
			t.Fatal("removed:", kept, names)
		}
	}
	if len(names) != 5 {
		t.Fatal("copies:", names)
	}
}

// A copy that fails does not stop the start: it is logged and said once.
func TestAFailedUpgradeCopyIsSaidOnce(t *testing.T) {
	root, conn := oldDataFolder(t)
	// A file where the folder of the copies goes.
	if e := os.WriteFile(filepath.Join(root, "backups"), []byte("x"), 0o600); e != nil {
		t.Fatal(e)
	}
	s, e := NewService(root)
	if e != nil {
		t.Fatal("the start was stopped:", e)
	}
	// In the interface language of the moment it is said, and the system's own
	// full stop is not doubled by the sentence's.
	if e = s.SetLanguage("en"); e != nil {
		t.Fatal(e)
	}
	notice := s.TakeStartupNotice()
	if !strings.HasPrefix(notice, "Your data could not be copied before the update: ") || !strings.Contains(notice, "backups") || strings.Contains(notice, "..") {
		t.Fatal("notice:", notice)
	}
	if again := s.TakeStartupNotice(); again != "" {
		t.Fatal("said twice:", again)
	}
	if list, e := s.ListConnections(); e != nil || len(list) != 1 || list[0].ID != conn.ID {
		t.Fatal("the data is not there:", list, e)
	}
	s.Dispose()
	db := filepath.Join(root, "app.db")
	if n := queryOne[int](t, db, `SELECT COUNT(*) FROM app_logs WHERE level='error' AND source='app'`); n != 1 {
		t.Fatal("the failure is not in the log:", n)
	}
	if notice = startAndStop(t, root); notice != "" {
		t.Fatal("said again at the next start:", notice)
	}
}

// A database this program refuses is left as it is.
func TestANewerDatabaseIsNotCopied(t *testing.T) {
	root, _ := oldDataFolder(t)
	execOn(t, root, `PRAGMA user_version=99`)
	if s, e := NewService(root); e == nil {
		s.Dispose()
		t.Fatal("a newer database was opened")
	}
	if names := upgradeCopies(t, root); len(names) != 0 {
		t.Fatal("copies:", names)
	}
	if n := queryOne[int](t, filepath.Join(root, "app.db"), markerQuery); n != 0 {
		t.Fatal("something was written into a newer database")
	}
}
