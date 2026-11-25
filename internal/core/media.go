package core

// Saved images by address (0.9.0): the interface shows them with
// <img src="/media/<assetID>?size=thumb|preview|full"> instead of reading each
// one through a binding as base64. The Wails asset server hands every request it
// has no built page for to ServeMedia.

import (
	"bytes"
	"database/sql"
	"errors"
	"golang.org/x/image/draw"
	"image"
	"image/jpeg"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
)

const (
	// MediaPrefix is the address prefix of saved images.
	MediaPrefix = "/media/"
	// previewEdge and previewQuality describe the middle tier: a JPEG whose long
	// edge is at most 1024 pixels, made on first request and kept in previews/.
	previewEdge    = 1024
	previewQuality = 85
	// previewDir is a cache that can always be rebuilt: backups and moving the data
	// folder leave it behind.
	previewDir = "previews"
	// maxPreviewJobs bounds how many large images are decoded at once; a canvas
	// that shows a hundred old images asks for as many previews in one moment.
	maxPreviewJobs = 2
	// A saved image never changes, so browsers may keep it for good.
	mediaCacheControl = "public, max-age=31536000, immutable"
)

// mediaState is the preview work in flight. The zero value is ready to use.
type mediaState struct {
	mu    sync.Mutex
	jobs  map[string]*previewJob
	slots chan struct{}
	// builds counts previews actually made (tests check concurrent requests share one).
	builds atomic.Int64
}

type previewJob struct {
	done chan struct{}
	err  error
}

// ServeMedia answers GET /media/<assetID>?size=thumb|preview|full. Only assets
// in the database are served and only from inside the data folder; an unknown id,
// size or path is a 404. The data folder is read on every request, so it follows
// a move or restore.
func (s *Service) ServeMedia(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		mediaError(w, http.StatusMethodNotAllowed)
		return
	}
	id := strings.TrimPrefix(r.URL.Path, MediaPrefix)
	size := r.URL.Query().Get("size")
	if !strings.HasPrefix(r.URL.Path, MediaPrefix) || !validMediaID(id) || (size != "thumb" && size != "preview" && size != "full") {
		mediaError(w, http.StatusNotFound)
		return
	}
	s.mu.Lock()
	var a Asset
	e := s.store.Get("asset", id, &a)
	root := s.store.Root
	s.mu.Unlock()
	if e != nil {
		if errors.Is(e, sql.ErrNoRows) {
			mediaError(w, http.StatusNotFound)
		} else {
			mediaError(w, http.StatusInternalServerError)
		}
		return
	}
	rel := a.Path
	switch size {
	case "thumb":
		rel = a.Thumbnail
	case "preview":
		// Checked here too, so a record with a bad original path never reaches the decoder.
		if _, e = owned(root, a.Path); e != nil {
			mediaError(w, http.StatusNotFound)
			return
		}
		rel = previewDir + "/" + a.ID + ".jpg"
	}
	path, e := owned(root, rel)
	if e != nil {
		mediaError(w, http.StatusNotFound)
		return
	}
	if size == "preview" {
		if e = s.ensurePreview(r, root, a, path); e != nil {
			if r.Context().Err() != nil {
				return
			}
			mediaError(w, http.StatusInternalServerError)
			return
		}
	}
	f, e := os.Open(path)
	if e != nil {
		mediaError(w, http.StatusNotFound)
		return
	}
	defer f.Close()
	info, e := f.Stat()
	if e != nil || !info.Mode().IsRegular() {
		mediaError(w, http.StatusNotFound)
		return
	}
	h := w.Header()
	h.Set("Content-Type", mediaType(rel, f))
	h.Set("Cache-Control", mediaCacheControl)
	h.Set("ETag", `"`+id+"-"+size+`"`)
	h.Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", info.ModTime(), f)
}

func mediaError(w http.ResponseWriter, status int) {
	w.Header().Set("Cache-Control", "no-store")
	http.Error(w, http.StatusText(status), status)
}

// validMediaID accepts the ids the app makes (hex) and nothing that could be a path.
func validMediaID(id string) bool {
	if id == "" || len(id) > 64 {
		return false
	}
	for _, c := range id {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

func mediaType(rel string, f *os.File) string {
	switch strings.ToLower(filepath.Ext(rel)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	}
	head := make([]byte, 512)
	n, _ := f.Read(head)
	f.Seek(0, 0)
	if t := http.DetectContentType(head[:n]); strings.HasPrefix(t, "image/") {
		return t
	}
	return "application/octet-stream"
}

// ensurePreview makes previews/<id>.jpg when it is not there yet. Requests for
// the same image in the same data folder share one job, and only maxPreviewJobs
// images are decoded at a time. The job outlives the request that started it, so
// an image scrolled away from still ends up cached.
func (s *Service) ensurePreview(r *http.Request, root string, a Asset, dest string) error {
	if info, e := os.Stat(dest); e == nil && info.Mode().IsRegular() && info.Size() > 0 {
		return nil
	}
	m := &s.media
	key := root + "\x00" + a.ID
	m.mu.Lock()
	if m.jobs == nil {
		m.jobs = map[string]*previewJob{}
		m.slots = make(chan struct{}, maxPreviewJobs)
	}
	job, running := m.jobs[key]
	if !running {
		job = &previewJob{done: make(chan struct{})}
		m.jobs[key] = job
		slots := m.slots
		go func() {
			slots <- struct{}{}
			job.err = s.buildPreview(root, a, dest)
			<-slots
			m.mu.Lock()
			delete(m.jobs, key)
			m.mu.Unlock()
			close(job.done)
		}()
	}
	m.mu.Unlock()
	select {
	case <-job.done:
		return job.err
	case <-r.Context().Done():
		return r.Context().Err()
	}
}

func (s *Service) buildPreview(root string, a Asset, dest string) error {
	// Another job may have finished between the caller's check and this one.
	if info, e := os.Stat(dest); e == nil && info.Mode().IsRegular() && info.Size() > 0 {
		return nil
	}
	data, e := readOwned(root, a.Path)
	if e != nil {
		return e
	}
	b, e := makePreview(data)
	if e != nil {
		return e
	}
	if e = os.MkdirAll(filepath.Dir(dest), 0700); e != nil {
		return e
	}
	if e = atomicWrite(dest, b); e != nil {
		return e
	}
	s.media.builds.Add(1)
	return nil
}

// makePreview scales an image down to a long edge of previewEdge (never up) and
// encodes it as JPEG; transparent areas become white.
func makePreview(data []byte) ([]byte, error) {
	config, _, e := image.DecodeConfig(bytes.NewReader(data))
	if e != nil {
		return nil, e
	}
	if config.Width < 1 || config.Height < 1 || config.Width*config.Height > 64_000_000 {
		return nil, errors.New("image size out of range")
	}
	img, _, e := image.Decode(bytes.NewReader(data))
	if e != nil {
		return nil, e
	}
	w, h := config.Width, config.Height
	if long := max(w, h); long > previewEdge {
		w, h = max(1, w*previewEdge/long), max(1, h*previewEdge/long)
	}
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(out, out.Bounds(), image.White, image.Point{}, draw.Src)
	if w == config.Width && h == config.Height {
		draw.Draw(out, out.Bounds(), img, img.Bounds().Min, draw.Over)
	} else {
		draw.CatmullRom.Scale(out, out.Bounds(), img, img.Bounds(), draw.Over, nil)
	}
	var b bytes.Buffer
	if e = jpeg.Encode(&b, out, &jpeg.Options{Quality: previewQuality}); e != nil {
		return nil, e
	}
	return b.Bytes(), nil
}
