package admin

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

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
	records []string // the file names of the records
	dirs    []string // their data folders, each one once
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
			return found, fmt.Errorf("本机配置记录 .local\\%s 无法使用：%w。这份配置里的连接没法检查，所以不构建。请把记录改对（scripts\\remember-profile.ps1），或在确认不再需要后删掉这个记录文件", name, e)
		}
		found.records = append(found.records, name)
		if !slices.ContainsFunc(found.dirs, func(other string) bool { return samePath(other, dir) }) {
			found.dirs = append(found.dirs, dir)
		}
	}
	return found, nil
}

func isProfileRecord(name string) bool {
	name = strings.ToLower(name)
	return name == "profile-source.txt" || strings.HasPrefix(name, "profile-source-") && strings.HasSuffix(name, ".txt")
}

// profileDataDir follows one record to its data folder, which must still hold a
// database and the encrypted keys.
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
	return dir, nil
}

// note is what a build log says about the check against local connections.
func (l localData) note() string {
	if len(l.records) == 0 {
		return "这个源码目录没有记录过本机配置（.local\\profile-source*.txt），没有检查本机连接。"
	}
	return fmt.Sprintf("包里不能有这 %d 份本机配置的连接：%s。", len(l.records), strings.Join(l.records, "、"))
}
