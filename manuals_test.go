package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
	"time"

	"imageworkbench/internal/update"
)

func manualBytes(t *testing.T, path string) []byte {
	t.Helper()
	b, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	return b
}

func onlyManuals(t *testing.T, dir string) {
	t.Helper()
	entries, e := os.ReadDir(dir)
	if e != nil {
		t.Fatal(e)
	}
	if len(entries) != len(update.Manuals) {
		names := []string{}
		for _, v := range entries {
			names = append(names, v.Name())
		}
		t.Fatal("the program folder holds:", names)
	}
}

// A one-click update carries only the Chinese manual, so the program carries all
// five and puts them beside itself.
func TestManualsAreWrittenBesideTheProgram(t *testing.T) {
	dir := t.TempDir()
	writeManuals(dir)
	for _, name := range update.Manuals {
		if !bytes.Equal(manualBytes(t, filepath.Join(dir, name)), manualBytes(t, filepath.Join("docs", name))) {
			t.Fatal("not the manual of this version:", name)
		}
	}
	onlyManuals(t, dir)

	// An older one is replaced, a missing one comes back, a current one is left alone.
	old, gone, same := filepath.Join(dir, update.Manuals[1]), filepath.Join(dir, update.Manuals[2]), filepath.Join(dir, update.Manuals[3])
	if e := os.WriteFile(old, []byte("0.8.3"), 0o644); e != nil {
		t.Fatal(e)
	}
	if e := os.Remove(gone); e != nil {
		t.Fatal(e)
	}
	then := time.Date(2020, 1, 2, 3, 4, 5, 0, time.UTC)
	if e := os.Chtimes(same, then, then); e != nil {
		t.Fatal(e)
	}
	writeManuals(dir)
	for _, path := range []string{old, gone} {
		if !bytes.Equal(manualBytes(t, path), manualBytes(t, filepath.Join("docs", filepath.Base(path)))) {
			t.Fatal("not brought up to date:", path)
		}
	}
	if info, e := os.Stat(same); e != nil || !info.ModTime().Equal(then) {
		t.Fatal("a current manual was written again", e)
	}
	onlyManuals(t, dir)
}

// Best effort: what cannot be written is left, the others are written, and
// nothing is left over.
func TestManualsThatCannotBeWrittenAreLeft(t *testing.T) {
	writeManuals(filepath.Join(t.TempDir(), "no such folder"))

	dir := t.TempDir()
	blocked := filepath.Join(dir, update.Manuals[0])
	if e := os.MkdirAll(filepath.Join(blocked, "inside"), 0o755); e != nil {
		t.Fatal(e)
	}
	writeManuals(dir)
	for _, name := range update.Manuals[1:] {
		if !bytes.Equal(manualBytes(t, filepath.Join(dir, name)), manualBytes(t, filepath.Join("docs", name))) {
			t.Fatal("not written:", name)
		}
	}
	onlyManuals(t, dir)
}

// The embedded set is exactly the five manuals: a sixth .txt in docs would ride
// along in every program, and a manual that left docs would silently stop being
// written. The directive names no file with a space in it (wails build splits
// the line at spaces and leaves folders named after the pieces in the source
// folder: the 0.9.20 rehearsal found dẫn\ and sử\ there after each build).
func TestEmbeddedManualsAreTheFive(t *testing.T) {
	entries, e := manualFiles.ReadDir("docs")
	if e != nil {
		t.Fatal(e)
	}
	got := map[string]bool{}
	for _, v := range entries {
		got[v.Name()] = true
	}
	if len(got) != len(update.Manuals) {
		t.Fatalf("embedded: %v, want exactly %v", got, update.Manuals)
	}
	for _, name := range update.Manuals {
		if !got[name] {
			t.Errorf("%s is not embedded", name)
		}
	}
	source := manualBytes(t, "manuals.go")
	for _, line := range bytes.Split(source, []byte("\n")) {
		line = bytes.TrimRight(line, "\r")
		if bytes.HasPrefix(line, []byte("//go:embed ")) && (bytes.ContainsAny(line[len("//go:embed "):], "\" ")) {
			t.Errorf("the embed directive names a file with a space or a quote: %s", line)
		}
	}
}
