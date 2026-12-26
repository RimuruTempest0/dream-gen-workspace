//go:build desktopqa

package core

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"math/rand/v2"
	"os"
	"strings"

	"imageworkbench/internal/ffmpegpack"
)

// PrepareTestComponent makes this QA process behave as a program that has no
// ffmpeg and keeps its programs in dir (IW_FFMPEG does not count), and whose
// film component is a small stand-in: it returns the ZIP for the spec's own
// server to serve beside base/update.json. base "" is a program without an
// update address. The stand-in's ffmpeg.exe is random bytes and runs nothing.
func (s *Service) PrepareTestComponent(base, dir string) ([]byte, error) {
	if e := os.MkdirAll(dir, 0o700); e != nil {
		return nil, e
	}
	var noise [32]byte
	// 3 MB that do not compress, so that a slow server shows progress.
	exe := make([]byte, 3<<20)
	rand.NewChaCha8(noise).Read(exe)
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	for _, name := range ffmpegpack.Entries() {
		f, e := w.Create(name)
		if e != nil {
			return nil, e
		}
		if strings.HasSuffix(name, "/"+ffmpegpack.ExeName) {
			f.Write(exe)
		} else {
			f.Write([]byte("QA stand-in, not the real component: " + name))
		}
	}
	if e := w.Close(); e != nil {
		return nil, e
	}
	sum, exeSum := sha256.Sum256(b.Bytes()), sha256.Sum256(exe)
	stand := &componentStandIn{
		pack: ffmpegpack.Component{Name: "qa-component.zip", Size: int64(b.Len()), SHA256: hex.EncodeToString(sum[:]), ExeSHA256: hex.EncodeToString(exeSum[:])},
		qa:   true,
		dir:  dir,
	}
	if base != "" {
		stand.manifest = strings.TrimSuffix(base, "/") + "/update.json"
	}
	s.CancelComponentDownload()
	s.waitComponent()
	s.mu.Lock()
	s.comp.standIn, s.comp.err = stand, nil
	s.mu.Unlock()
	return b.Bytes(), nil
}

// ClearTestComponent puts the real ffmpeg lookup back.
func (s *Service) ClearTestComponent() {
	s.CancelComponentDownload()
	s.waitComponent()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.comp.standIn, s.comp.err = nil, nil
}
