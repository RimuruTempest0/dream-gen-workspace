package admin

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"imageworkbench/internal/packcheck"
	"imageworkbench/internal/update"
)

// The provider's own connections must never be in a package. The source folder
// records where they are, one record per local profile, as
// scripts/local-profile.ps1 writes them: .local\profile-source.txt and, for a
// named profile (the canvas line's), .local\profile-source-<name>.txt. Each
// holds the folder of a program; its data folder is the one its
// data-location.txt names, else data beside the program.

// localData is the data of every recorded local profile of a source folder.
type localData struct {
	records []string         // the file names of the records
	dirs    []packcheck.Data // their data folders, each one once
}

// readLocalData resolves every record of repo. A record whose data cannot be
// found is an error that names the record: its connections could not be checked,
// and a package that was not checked must not be made.
func readLocalData(repo string) (localData, error) {
	var found localData
	folder := filepath.Join(repo, ".local")
	entries, e := os.ReadDir(folder)
	if errors.Is(e, fs.ErrNotExist) {
		return found, nil
	}
	if e != nil {
		return found, fmt.Errorf("无法读取本机配置记录所在的 %s：%w", folder, e)
	}
	for _, entry := range entries {
		name := entry.Name()
		if !isProfileRecord(name) {
			continue
		}
		dir, e := profileDataDir(filepath.Join(folder, name))
		if e != nil {
			return found, fmt.Errorf("本机配置记录 .local\\%s 无法使用：%w。这份配置里的连接没法检查，所以不构建。%s", name, e, repairRecord(name))
		}
		found.records = append(found.records, name)
		if i := slices.IndexFunc(found.dirs, func(other packcheck.Data) bool { return samePath(other.Dir, dir) }); i >= 0 {
			found.dirs[i].Record += ", " + name
		} else {
			found.dirs = append(found.dirs, packcheck.Data{Dir: dir, Record: name})
		}
	}
	return found, nil
}

func isProfileRecord(name string) bool {
	name = strings.ToLower(name)
	return name == "profile-source.txt" || strings.HasPrefix(name, "profile-source-") && strings.HasSuffix(name, ".txt")
}

// writtenRecord matches the file names the scripts write (Get-LocalProfileSourceFile).
var writtenRecord = regexp.MustCompile(`(?i)^profile-source(?:-([a-z0-9]+))?\.txt$`)

// repairRecord is what to do about the record called name. The command names the
// profile: without -ProfileName the script writes the default record, which
// would leave a named one broken and lose what the default one held.
func repairRecord(name string) string {
	m := writtenRecord.FindStringSubmatch(name)
	if m == nil {
		return "这个文件名不是脚本写出的记录，确认不需要后删掉这个文件"
	}
	profile := ""
	if m[1] != "" {
		profile = "-ProfileName " + m[1] + " "
	}
	return "要改对它，在源码目录里运行：powershell -ExecutionPolicy Bypass -File scripts\\remember-profile.ps1 " + profile + "-ApplicationDirectory '<已配置的程序目录>'。确认不再需要这份配置，就删掉这个记录文件"
}

// profileDataDir follows one record to its data folder, which must still hold a
// database that can be read and the encrypted keys.
func profileDataDir(record string) (string, error) {
	text := func(path string) (string, error) {
		b, e := os.ReadFile(path)
		return strings.TrimSpace(string(update.TrimBOM(b))), e
	}
	app, e := text(record)
	if e != nil {
		return "", e
	}
	if !filepath.IsAbs(app) {
		return "", errors.New("里面不是一个程序目录的完整路径")
	}
	dir := filepath.Join(app, "data")
	saved, e := text(filepath.Join(app, "data-location.txt"))
	switch {
	case e != nil && !errors.Is(e, fs.ErrNotExist):
		return "", e
	case saved != "" && filepath.IsAbs(saved):
		dir = filepath.Clean(saved)
	case saved != "":
		dir = filepath.Join(app, saved)
	}
	database, e1 := os.Stat(filepath.Join(dir, "app.db"))
	secrets, e2 := os.Stat(filepath.Join(dir, "secrets"))
	if e1 != nil || database.IsDir() || e2 != nil || !secrets.IsDir() {
		return "", fmt.Errorf("它指向的数据目录 %s 不存在，或里面没有 app.db 和 secrets", dir)
	}
	// Read now, as the check after the build will: an empty or damaged database
	// is better said before the minutes of a build than after.
	if e := packcheck.Readable(dir); e != nil {
		return "", fmt.Errorf("读不出 %s 里的数据库（文件是空的或损坏了）：%w", dir, e)
	}
	return dir, nil
}

// note is what a build log says about the check against local connections.
func (l localData) note() string {
	if len(l.records) == 0 {
		return "这个源码目录没有记录过本机配置（.local\\profile-source*.txt），没有检查本机连接。"
	}
	return fmt.Sprintf("包里不能有这 %d 份本机配置的连接：%s。", len(l.records), strings.Join(l.records, "、"))
}
