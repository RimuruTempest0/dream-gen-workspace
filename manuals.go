package main

import (
	"bytes"
	"embed"
	"os"
	"path/filepath"

	"imageworkbench/internal/update"
)

// The 《使用说明》 of this version, one per display language (update.Manuals). A
// one-click update carries only the Chinese one (programs before 0.8.0 refuse
// any other file), so the program carries all five itself. The pattern has no
// quoted name: wails build splits this line at spaces and would leave folders
// named after the pieces of "docs/Hướng dẫn sử dụng.txt" in the source folder.
//
//go:embed docs/*.txt
var manualFiles embed.FS

// writeManuals puts into the program folder each manual that is missing there or
// is not this version's. Best effort: what cannot be written is left as it is,
// and the program starts all the same.
func writeManuals(dir string) {
	for _, name := range update.Manuals {
		want, e := manualFiles.ReadFile("docs/" + name)
		if e != nil {
			continue
		}
		path := filepath.Join(dir, name)
		if have, e := os.ReadFile(path); e == nil && bytes.Equal(have, want) {
			continue
		}
		// Written aside and renamed, so a manual is never left half written.
		temp, e := os.CreateTemp(dir, ".manual-*")
		if e != nil {
			continue
		}
		_, e = temp.Write(want)
		if closeErr := temp.Close(); e == nil {
			e = closeErr
		}
		if e == nil {
			e = os.Rename(temp.Name(), path)
		}
		if e != nil {
			_ = os.Remove(temp.Name())
		}
	}
}
