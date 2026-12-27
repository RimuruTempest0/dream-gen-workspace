package core

// The copy taken before a newer program first opens a data folder (0.9.20).
// Customers come from 0.8.x by the one-click update, which backs up the program
// and nothing of theirs, and cannot go back: so the database and the encrypted
// keys are copied to <data folder>\backups\before-<version>-<time>\ before
// anything is migrated or written. The newest three copies are kept. Pictures,
// clips and recordings are not copied: an update does not change those files.

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"imageworkbench/internal/i18n"
	"imageworkbench/internal/update"
)

const (
	// programVersionPrefKey is the program version that used the data folder last.
	// It is in the database, so putting an older database back brings its note
	// with it, and the next newer program copies it again.
	programVersionPrefKey = "program-version"
	upgradeCopyDir        = "backups"
	upgradeCopiesKept     = 3
)

// upgradeCopyMargin is what has to stay free on the data folder's volume beside
// the copy: the program's own first writes (the migration, the logs) come after it.
const upgradeCopyMargin = 200 << 20

// diskFreeSpace is how many bytes are free for this program on dir's volume; ok
// is false when that cannot be asked. Tests replace it.
var diskFreeSpace = volumeFreeBytes

// upgradeCopyName is a folder this program made; nothing else in backups\ is touched.
var upgradeCopyName = regexp.MustCompile(`^before-\d+\.\d+\.\d+-(\d{8}-\d{6})$`)

// copyBeforeUpgrade runs before the data folder is opened. When an older program
// version used it last (or the version is not known) it copies the database and
// the keys and returns the folder of the copy. This version is noted here only
// when the copy was made (so a start that keeps failing does not take it again
// and push the good one out) or none was needed. A failed copy is noted by
// NewService once the start has come up and can say so: a start that does not
// open tries again. A new or unused folder, and a database too new for this
// program, are left alone.
func copyBeforeUpgrade(root string, now time.Time) (string, error) {
	path := filepath.Join(root, "app.db")
	if _, e := os.Stat(path); os.IsNotExist(e) {
		return "", nil
	} else if e != nil {
		return "", e
	}
	db, e := sql.Open("sqlite", path)
	if e != nil {
		return "", e
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	var schema int
	if _, e = db.Exec(`PRAGMA busy_timeout=5000`); e == nil {
		e = db.QueryRow(`PRAGMA user_version`).Scan(&schema)
	}
	if e != nil {
		return "", e
	}
	if schema > schemaVersion {
		return "", nil
	}
	if used, e := databaseHasData(db); e != nil || !used {
		return "", e
	}
	last, body := "", ""
	if db.QueryRow(`SELECT body FROM objects WHERE kind='preferences' AND id=?`, programVersionPrefKey).Scan(&body) == nil {
		_ = json.Unmarshal([]byte(body), &last)
	}
	if last == AppVersion {
		return "", nil
	}
	made := ""
	if update.Compare(last, AppVersion) < 0 {
		if made, e = writeUpgradeCopy(db, root, now); e != nil {
			return "", e
		}
	}
	version, _ := json.Marshal(AppVersion)
	// A record that cannot be written is tried again after the database is open.
	_, _ = db.Exec(`INSERT INTO objects(kind,id,body,created) VALUES('preferences',?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body`, programVersionPrefKey, string(version), Now())
	return made, nil
}

// databaseHasData says whether any table holds a row, whichever tables the
// program version that made the database had.
func databaseHasData(db *sql.DB) (bool, error) {
	rows, e := db.Query(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
	if e != nil {
		return false, e
	}
	defer rows.Close()
	tables := []string{}
	for rows.Next() {
		var name string
		if e = rows.Scan(&name); e != nil {
			return false, e
		}
		tables = append(tables, name)
	}
	if e = rows.Err(); e != nil {
		return false, e
	}
	rows.Close()
	for _, name := range tables {
		var used bool
		if e = db.QueryRow(`SELECT EXISTS(SELECT 1 FROM "` + strings.ReplaceAll(name, `"`, `""`) + `")`).Scan(&used); e != nil || used {
			return used, e
		}
	}
	return false, nil
}

// writeUpgradeCopy copies the database (one consistent snapshot, with what is
// still in its write-ahead log) and secrets\ into a new folder under backups\.
// It is put together aside and renamed, so a copy with this name is complete.
func writeUpgradeCopy(db *sql.DB, root string, now time.Time) (string, error) {
	dir := filepath.Join(root, upgradeCopyDir)
	if e := os.MkdirAll(dir, 0700); e != nil {
		return "", e
	}
	// Left by a copy that was cut short. (Not a glob: the path of the data folder
	// may hold characters a pattern reads as its own.)
	entries, _ := os.ReadDir(dir)
	for _, d := range entries {
		if d.IsDir() && strings.HasPrefix(d.Name(), ".partial-") {
			_ = os.RemoveAll(filepath.Join(dir, d.Name()))
		}
	}
	if e := roomForUpgradeCopy(root, dir); e != nil {
		return "", e
	}
	temp, e := os.MkdirTemp(dir, ".partial-*")
	if e != nil {
		return "", e
	}
	defer os.RemoveAll(temp)
	if _, e = db.Exec(`VACUUM INTO '` + escapeSQL(filepath.Join(temp, "app.db")) + `'`); e != nil {
		return "", e
	}
	if e = os.Mkdir(filepath.Join(temp, "secrets"), 0700); e != nil {
		return "", e
	}
	keys, e := os.ReadDir(filepath.Join(root, "secrets"))
	if e != nil && !os.IsNotExist(e) {
		return "", e
	}
	for _, d := range keys {
		if d.Type().IsRegular() {
			if e = copyExclusive(filepath.Join(root, "secrets", d.Name()), filepath.Join(temp, "secrets", d.Name())); e != nil {
				return "", e
			}
		}
	}
	final := ""
	for at := now; ; at = at.Add(time.Second) {
		final = filepath.Join(dir, "before-"+AppVersion+"-"+at.Format("20060102-150405"))
		if _, e = os.Lstat(final); e != nil {
			break
		}
	}
	// A virus scanner may hold a file just written for a moment.
	for tries := 0; ; tries++ {
		if e = os.Rename(temp, final); e == nil || tries == 9 {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	if e != nil {
		return "", e
	}
	pruneUpgradeCopies(dir, filepath.Base(final))
	return final, nil
}

// roomForUpgradeCopy refuses a copy that would leave the volume nearly full: it
// comes before the program's own first writes, which would then fail. It counts
// the database and what is still in its write-ahead log (the copy itself is at
// most as large). A volume that cannot be asked is copied to.
func roomForUpgradeCopy(root, dir string) error {
	free, ok := diskFreeSpace(dir)
	if !ok {
		return nil
	}
	need := uint64(upgradeCopyMargin)
	for _, name := range []string{"app.db", "app.db-wal"} {
		if info, e := os.Stat(filepath.Join(root, name)); e == nil {
			need += uint64(info.Size())
		}
	}
	if free >= need {
		return nil
	}
	return i18n.Fail("data.upgradeCopy.diskFull", "free", free>>20, "need", (need+1<<20-1)>>20)
}

// pruneUpgradeCopies keeps the copy just made and the newest of the others, by
// the time in their names (the clock may have been wrong: the new one stays).
func pruneUpgradeCopies(dir, made string) {
	entries, e := os.ReadDir(dir)
	if e != nil {
		return
	}
	others := []string{}
	for _, d := range entries {
		if d.IsDir() && d.Name() != made && upgradeCopyName.MatchString(d.Name()) {
			others = append(others, d.Name())
		}
	}
	at := func(name string) string { return upgradeCopyName.FindStringSubmatch(name)[1] }
	sort.Slice(others, func(i, j int) bool { return at(others[i]) > at(others[j]) })
	for i := upgradeCopiesKept - 1; i < len(others); i++ {
		_ = os.RemoveAll(filepath.Join(dir, others[i]))
	}
}

// recordProgramVersion notes this version in a data folder that has no note yet
// (a new one).
func recordProgramVersion(st *Store) {
	var last string
	if st.Get("preferences", programVersionPrefKey, &last) != nil || last != AppVersion {
		_ = st.Put("preferences", programVersionPrefKey, AppVersion)
	}
}

// reportUpgradeCopy logs where the copy went, or that it failed; a failure is
// also kept to be said once in the program.
func (s *Service) reportUpgradeCopy(made string, failed error) {
	if made != "" {
		_ = s.store.appendLog("info", "app", "", s.msg("data.upgradeCopy.done", "path", made))
	}
	if failed != nil {
		s.upgradeCopyFailed = failed
		_ = s.store.appendLog("error", "app", "", s.upgradeCopyFailureText(failed))
	}
}

func (s *Service) upgradeCopyFailureText(failed error) string {
	// The sentence has its own full stop; the system's message often ends in one.
	return s.msg("data.upgradeCopy.failed", "error", strings.TrimRight(s.errText(failed), " .。"))
}

// TakeStartupNotice is what the program has to say once about its start, in the
// interface language of the moment ("" when nothing, or when it has been said).
func (s *Service) TakeStartupNotice() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	failed := s.upgradeCopyFailed
	if failed == nil {
		return ""
	}
	s.upgradeCopyFailed = nil
	return s.upgradeCopyFailureText(failed)
}
