// Package ffmpegpack describes the film component (成片组件): a ZIP with the
// bundled ffmpeg and its licence texts (docs/adr/0007), which the program
// downloads when it needs ffmpeg and has none, because a one-click update cannot
// bring one. scripts\make-ffmpeg-component.ps1 makes the ZIP; this package pins
// what the script writes, checks a file against it and unpacks it into the
// program folder. It does not download anything.
package ffmpegpack

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"imageworkbench/internal/i18n"
)

// The component as it is published beside the updates. Any change to a byte of
// the ZIP needs a new Name: programs already delivered keep asking for the old
// name with the old hash.
const (
	Name         = "ImageWorkbench-ffmpeg-n8.1.3-41-r1.zip"
	Size   int64 = 55758092
	SHA256       = "f5a3bf108cc39ca348620819b822d5e175fbb57395630ab5504b5e991df76773"
	// ExeSHA256 is the hash of ffmpeg.exe, the one scripts\build.ps1 pins.
	ExeSHA256 = "f5b1839c0dd71bb78d690628c1a72adf169365f10402b8038430e3c759e42d4b"

	// Dir is the folder below the program folder that the files go into.
	Dir = "ffmpeg"
	// ExeName is the program in that folder.
	ExeName = "ffmpeg.exe"
)

// names are the files of the component, in the order they have in the ZIP.
var names = []string{ExeName, "LICENSE.txt", "COPYING.GPLv3.txt", "THIRD-PARTY.txt", "来源说明.txt"}

// Entries are the names of the five entries of the ZIP, in their order.
func Entries() []string {
	out := make([]string, len(names))
	for i, name := range names {
		out[i] = Dir + "/" + name
	}
	return out
}

// Archive is a file that stands on the release page: its name and size there.
type Archive struct {
	Name string
	Size int64
}

// SourceArchives are the two source archives that stand beside the component on
// the release page: the FFmpeg source of this build and the build scripts that
// made it. scripts/ffmpeg-notice.txt, which is inside the component, tells the
// reader they are there, so the admin tool does not announce a program that
// downloads the component while one of them is missing or of another size.
func SourceArchives() []Archive {
	return []Archive{
		{"ffmpeg-n8.1.3-41-ga8029b6528-source.tar.gz", 16924184},
		{"FFmpeg-Builds-b9ebe81995-source.tar.gz", 119514},
	}
}

// An entry that claims to unpack to more than this is not one of ours.
const (
	maxExe  = 400 << 20
	maxText = 1 << 20
)

// Component is what a ZIP must be. The program uses Pinned; tests and the
// desktop QA describe a tiny stand-in instead.
type Component struct {
	Name      string // the file name at the download address
	Size      int64  // of the ZIP
	SHA256    string // of the ZIP
	ExeSHA256 string // of ffmpeg.exe inside it
}

// Pinned is the component this program installs.
func Pinned() Component {
	return Component{Name: Name, Size: Size, SHA256: SHA256, ExeSHA256: ExeSHA256}
}

// ErrMismatch: the file is not the expected component (size, hash, entries or
// ffmpeg.exe). Nothing of it was installed.
var ErrMismatch = i18n.Fail("component.err.mismatch")

func writeError(cause error) error { return i18n.Fail("component.err.write", "error", cause) }

// Check reports whether the ZIP at zipPath is the component: its size and hash,
// exactly the five entries, their sizes within bounds, and the hash of
// ffmpeg.exe. Anything else is ErrMismatch.
func (c Component) Check(zipPath string) error {
	f, files, e := c.open(zipPath)
	if e != nil {
		return e
	}
	defer f.Close()
	for _, name := range names {
		if e = c.copyEntry(context.Background(), io.Discard, files[name], name); e != nil {
			return e
		}
	}
	return nil
}

// open is the ZIP after everything that can be checked without unpacking it,
// with its entries by file name. The hash and the entries are read from the
// same open file.
func (c Component) open(zipPath string) (*os.File, map[string]*zip.File, error) {
	f, e := os.Open(zipPath)
	if e != nil {
		return nil, nil, e
	}
	files, e := c.entries(f)
	if e != nil {
		f.Close()
		return nil, nil, e
	}
	return f, files, nil
}

func (c Component) entries(f *os.File) (map[string]*zip.File, error) {
	h := sha256.New()
	size, e := io.Copy(h, f)
	if e != nil {
		return nil, e
	}
	if size != c.Size || !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), c.SHA256) {
		return nil, ErrMismatch
	}
	z, e := zip.NewReader(f, size)
	if e != nil || len(z.File) != len(names) {
		return nil, ErrMismatch
	}
	files := map[string]*zip.File{}
	for _, entry := range z.File {
		name, inDir := strings.CutPrefix(entry.Name, Dir+"/")
		limit := uint64(maxText)
		if name == ExeName {
			limit = maxExe
		}
		if !inDir || !known(name) || files[name] != nil || entry.UncompressedSize64 == 0 || entry.UncompressedSize64 > limit {
			return nil, ErrMismatch
		}
		files[name] = entry
	}
	return files, nil
}

func known(name string) bool {
	for _, n := range names {
		if n == name {
			return true
		}
	}
	return false
}

// copyEntry writes one entry to w and, for ffmpeg.exe, compares its hash.
func (c Component) copyEntry(ctx context.Context, w io.Writer, entry *zip.File, name string) error {
	r, e := entry.Open()
	if e != nil {
		return ErrMismatch
	}
	defer r.Close()
	h := sha256.New()
	out := &writer{w: w}
	_, e = io.Copy(io.MultiWriter(out, h), reader{ctx, r})
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case out.err != nil:
		return writeError(out.err)
	case e != nil: // the entry itself cannot be read
		return ErrMismatch
	case name == ExeName && !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), c.ExeSHA256):
		return ErrMismatch
	}
	return nil
}

// writer keeps the error of the writing side apart from that of the ZIP.
type writer struct {
	w   io.Writer
	err error
}

func (w *writer) Write(b []byte) (int, error) {
	n, e := w.w.Write(b)
	if e != nil {
		w.err = e
	}
	return n, e
}

// reader stops when ctx is cancelled.
type reader struct {
	ctx context.Context
	r   io.Reader
}

func (r reader) Read(b []byte) (int, error) {
	if e := r.ctx.Err(); e != nil {
		return 0, e
	}
	return r.r.Read(b)
}

const (
	unpackPrefix   = Dir + ".unpack-"   // the temporary folder beside Dir
	replacedPrefix = Dir + ".replaced-" // the folder that was there before
	// A temporary folder older than this was left by a program that was closed
	// while unpacking.
	leftoverAge = time.Hour
)

// unpacking lets one Unpack at a time work on the folders.
var unpacking sync.Mutex

// Unpack makes the same checks as Check and puts the files into
// programDir\ffmpeg; programDir must exist. They are written to a temporary
// folder beside it first, which gets the name by one rename only when everything
// matched, so ffmpeg\ffmpeg.exe is never a half-written or unchecked file.
//
// An ffmpeg folder that is already there is replaced; files in it that are not
// the component's are kept, in a folder named ffmpeg.replaced-*.
//
// The error is ErrMismatch for a file that is not the component, ctx.Err() when
// cancelled, and a message that the program folder could not be written when
// that is what failed. A zipPath that cannot be opened or read is the system's
// own error.
func (c Component) Unpack(ctx context.Context, zipPath, programDir string) error {
	if e := ctx.Err(); e != nil {
		return e
	}
	unpacking.Lock()
	defer unpacking.Unlock()
	f, files, e := c.open(zipPath)
	if e != nil {
		return e
	}
	defer f.Close()
	removeLeftovers(programDir)
	temp, e := os.MkdirTemp(programDir, unpackPrefix+"*")
	if e != nil {
		return writeError(e)
	}
	defer os.RemoveAll(temp) // gone already when it became the ffmpeg folder
	for _, name := range names {
		out, e := os.OpenFile(filepath.Join(temp, name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o700)
		if e != nil {
			return writeError(e)
		}
		e = c.copyEntry(ctx, out, files[name], name)
		// Onto the disk before the folder gets its name: the program takes
		// ffmpeg.exe for installed because it is there, so a power loss must not
		// leave the name without the contents.
		if e == nil {
			if flushed := syncFile(out); flushed != nil {
				e = writeError(flushed)
			}
		}
		if closed := out.Close(); e == nil && closed != nil {
			e = writeError(closed)
		}
		if e != nil {
			return e
		}
	}
	return takePlace(ctx, temp, filepath.Join(programDir, Dir))
}

// takePlace renames the unpacked folder to dest, moving aside what is there.
func takePlace(ctx context.Context, temp, dest string) error {
	info, e := os.Lstat(dest)
	switch {
	case errors.Is(e, fs.ErrNotExist):
		return rename(ctx, temp, dest)
	case e != nil:
		return writeError(e)
	case !info.IsDir(): // a file, or a link whose target is not ours to change
		return writeError(&fs.PathError{Op: "replace", Path: dest, Err: fs.ErrExist})
	}
	aside := filepath.Join(filepath.Dir(dest), replacedPrefix+strings.TrimPrefix(filepath.Base(temp), unpackPrefix))
	if e = rename(ctx, dest, aside); e != nil {
		return e
	}
	if e = rename(ctx, temp, dest); e != nil {
		_ = rename(context.Background(), aside, dest)
		return e
	}
	for _, name := range names {
		_ = os.Remove(filepath.Join(aside, name))
	}
	_ = os.Remove(aside) // stays when something else is in it
	return nil
}

// syncFile is replaced by tests.
var syncFile = (*os.File).Sync

// renameDir and renameWait are replaced by tests. A rename is tried again for a
// while: an antivirus program may still be reading the file that was written.
var (
	renameDir  = os.Rename
	renameWait = 10 * time.Second
)

func rename(ctx context.Context, from, to string) error {
	deadline := time.Now().Add(renameWait)
	for {
		e := renameDir(from, to)
		if e == nil {
			return nil
		}
		if time.Now().After(deadline) {
			return writeError(e)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(250 * time.Millisecond):
		}
	}
}

func removeLeftovers(programDir string) {
	entries, _ := os.ReadDir(programDir)
	for _, d := range entries {
		if !d.IsDir() || !strings.HasPrefix(d.Name(), unpackPrefix) {
			continue
		}
		if info, e := d.Info(); e == nil && time.Since(info.ModTime()) > leftoverAge {
			_ = os.RemoveAll(filepath.Join(programDir, d.Name()))
		}
	}
}
