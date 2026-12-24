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
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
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
	// previewVersion changes whenever the size, quality or look of previews changes.
	// It is part of the preview's ETag and of the address the page asks for (&v=),
	// so a browser that cached an older tier fetches the new one.
	previewVersion = 1
	// previewDir is a cache that can always be rebuilt: backups and moving the data
	// folder leave it behind.
	previewDir = "previews"
	// maxPreviewJobs bounds how many large images are decoded at once; a canvas
	// that shows a hundred old images asks for as many previews in one moment.
	maxPreviewJobs = 2
	// An image with more pixels than this is not decoded for a preview (saveImage
	// refuses such images, so only a crafted record can point at one).
	maxPreviewPixels = 64_000_000
	// A saved image never changes, so browsers may keep it for good.
	mediaCacheControl = "public, max-age=31536000, immutable"
	// A request that meets a restore or a data folder move starts over this often.
	mediaAttempts = 3
)

// imageExtensions are what saveImage writes: PNG, JPEG (as .jpg) and WebP.
var imageExtensions = map[string]bool{".png": true, ".jpg": true, ".jpeg": true, ".webp": true}

// assetFileOK reports whether rel is a file the app itself writes: one of the
// folders in dirs, then a plain file name (letters, digits, - and _, then an
// image extension). It keeps /media from serving anything else in the data
// folder (app.db, secrets/) that a damaged or crafted record may point at.
func assetFileOK(rel string, dirs ...string) bool {
	dir, name, ok := strings.Cut(rel, "/")
	if !ok {
		return false
	}
	ext := filepath.Ext(name)
	if !imageExtensions[strings.ToLower(ext)] || !validMediaID(strings.TrimSuffix(name, ext)) {
		return false
	}
	for _, d := range dirs {
		if d == dir {
			return true
		}
	}
	return false
}

// assetRecordOK reports whether an asset record names files the app could have
// written: the original in images/ or references/, the thumbnail in thumbnails/.
func assetRecordOK(a Asset) bool {
	return assetFileOK(a.Path, "images", "references") && assetFileOK(a.Thumbnail, "thumbnails")
}

var (
	// errMediaStale: the data folder was swapped while the work was under way.
	errMediaStale      = errors.New("data folder changed during the request")
	errPreviewTooLarge = errors.New("image too large for a preview")
)

// mediaState is the preview work in flight. The zero value is ready to use.
type mediaState struct {
	mu     sync.Mutex
	jobs   map[string]*previewJob
	slots  chan struct{}
	failed map[string]error
	// fs is held for reading by everything that touches files under the data folder
	// for /media (serving, preview jobs) and for writing by a restore or a data
	// folder move, so the folder is never renamed under an open file or refilled by
	// a job in the middle. Nothing that holds it takes Service.mu, and nothing
	// takes it twice.
	fs sync.RWMutex
	// epoch counts the times the data folder was swapped. Work started under an
	// older epoch is stale: it looked at a folder that is no longer the current one.
	epoch atomic.Int64
	// builds counts previews actually made (tests check concurrent requests share one).
	builds atomic.Int64
	// buildHook, when set by a test, runs inside a preview job while it holds fs.
	buildHook func()
}

type previewJob struct {
	done chan struct{}
	err  error
}

// lockForSwap waits for the requests and jobs in flight and keeps new ones out
// while the data folder is replaced. The caller holds Service.mu. The returned
// function marks the folder as changed and lets the work go on.
func (m *mediaState) lockForSwap() (unlock func()) {
	m.fs.Lock()
	return func() {
		m.epoch.Add(1)
		m.mu.Lock()
		m.failed = nil
		m.mu.Unlock()
		m.fs.Unlock()
	}
}

// ServeMedia answers GET /media/<assetID>?size=thumb|preview|full. Only assets
// in the database are served, and only the image files the app writes
// (images/, references/, thumbnails/, previews/); an unknown id, size or path is
// a 404. The data folder is read on every request, so it follows a move or restore.
func (s *Service) ServeMedia(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		mediaError(w, http.StatusMethodNotAllowed)
		return
	}
	if rest, ok := strings.CutPrefix(r.URL.Path, MediaPrefix+"clip/"); ok {
		s.serveClipMedia(w, r, rest)
		return
	}
	if rest, ok := strings.CutPrefix(r.URL.Path, MediaPrefix+"film/"); ok {
		s.serveFilmMedia(w, r, rest)
		return
	}
	if rest, ok := strings.CutPrefix(r.URL.Path, MediaPrefix+"audio/"); ok {
		s.serveAudioMedia(w, r, rest)
		return
	}
	id := strings.TrimPrefix(r.URL.Path, MediaPrefix)
	size := r.URL.Query().Get("size")
	if !strings.HasPrefix(r.URL.Path, MediaPrefix) || !validMediaID(id) || (size != "thumb" && size != "preview" && size != "full") {
		mediaError(w, http.StatusNotFound)
		return
	}
	for attempt := 0; attempt < mediaAttempts; attempt++ {
		if !s.serveMedia(w, r, id, size) {
			return
		}
	}
	mediaError(w, http.StatusServiceUnavailable)
}

// serveMedia answers one request; it returns true when the data folder was
// swapped while it worked and the request has to start over.
func (s *Service) serveMedia(w http.ResponseWriter, r *http.Request, id, size string) (retry bool) {
	m := &s.media
	s.mu.Lock()
	var a Asset
	e := s.store.Get("asset", id, &a)
	root := s.store.Root
	epoch := m.epoch.Load()
	s.mu.Unlock()
	if e != nil {
		if errors.Is(e, sql.ErrNoRows) {
			mediaError(w, http.StatusNotFound)
		} else {
			mediaError(w, http.StatusInternalServerError)
		}
		return false
	}
	var rel string
	switch size {
	case "full":
		if !assetFileOK(a.Path, "images", "references") {
			mediaError(w, http.StatusNotFound)
			return false
		}
		rel = a.Path
	case "thumb":
		if !assetFileOK(a.Thumbnail, "thumbnails") {
			mediaError(w, http.StatusNotFound)
			return false
		}
		rel = a.Thumbnail
	default:
		// The original is checked here too, so a record with a bad path never reaches the decoder.
		if !assetFileOK(a.Path, "images", "references") {
			mediaError(w, http.StatusNotFound)
			return false
		}
		rel = previewDir + "/" + id + ".jpg"
	}
	path, e := owned(root, rel)
	if e != nil {
		mediaError(w, http.StatusNotFound)
		return false
	}
	if size == "preview" {
		if e = s.ensurePreview(r, root, epoch, id, a.Path, path); e != nil {
			switch {
			case errors.Is(e, errMediaStale):
				return true
			case r.Context().Err() != nil:
			case errors.Is(e, errPreviewTooLarge):
				mediaError(w, http.StatusNotFound)
			default:
				mediaError(w, http.StatusInternalServerError)
			}
			return false
		}
	}
	m.fs.RLock()
	defer m.fs.RUnlock()
	if m.epoch.Load() != epoch {
		return true
	}
	f, e := os.Open(path)
	if e != nil {
		mediaError(w, http.StatusNotFound)
		return false
	}
	defer f.Close()
	info, e := f.Stat()
	if e != nil || !info.Mode().IsRegular() {
		mediaError(w, http.StatusNotFound)
		return false
	}
	tag := id + "-" + size
	if size == "preview" {
		tag += "-v" + strconv.Itoa(previewVersion)
	}
	h := w.Header()
	h.Set("Content-Type", mediaType(rel, f))
	h.Set("Cache-Control", mediaCacheControl)
	h.Set("ETag", `"`+tag+`"`)
	h.Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", info.ModTime(), f)
	return false
}

// serveClipMedia answers GET /media/clip/<id> (0.9.2): the finished video of a
// clip, with Range (the progress bar of the player seeks). Only a task of the
// database that finished, and only the file videos/<id>.mp4 it names.
func (s *Service) serveClipMedia(w http.ResponseWriter, r *http.Request, id string) {
	if !validMediaID(id) {
		mediaError(w, http.StatusNotFound)
		return
	}
	for attempt := 0; attempt < mediaAttempts; attempt++ {
		if !s.serveClip(w, r, id) {
			return
		}
	}
	mediaError(w, http.StatusServiceUnavailable)
}

// serveClip answers one request; it returns true when the data folder was
// swapped while it worked and the request has to start over.
func (s *Service) serveClip(w http.ResponseWriter, r *http.Request, id string) (retry bool) {
	m := &s.media
	s.mu.Lock()
	var t VideoTask
	e := s.store.Get("video_task", id, &t)
	root := s.store.Root
	epoch := m.epoch.Load()
	s.mu.Unlock()
	if e != nil {
		if errors.Is(e, sql.ErrNoRows) {
			mediaError(w, http.StatusNotFound)
		} else {
			mediaError(w, http.StatusInternalServerError)
		}
		return false
	}
	if t.Status != "succeeded" || !clipFileOK(t.File, id) {
		mediaError(w, http.StatusNotFound)
		return false
	}
	path, e := owned(root, t.File)
	if e != nil {
		mediaError(w, http.StatusNotFound)
		return false
	}
	m.fs.RLock()
	defer m.fs.RUnlock()
	if m.epoch.Load() != epoch {
		return true
	}
	f, e := os.Open(path)
	if e != nil {
		mediaError(w, http.StatusNotFound)
		return false
	}
	defer f.Close()
	info, e := f.Stat()
	if e != nil || !info.Mode().IsRegular() {
		mediaError(w, http.StatusNotFound)
		return false
	}
	h := w.Header()
	h.Set("Content-Type", "video/mp4")
	h.Set("Cache-Control", mediaCacheControl)
	h.Set("ETag", `"clip-`+id+`"`)
	h.Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", info.ModTime(), f)
	return false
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
// an image scrolled away from still ends up cached. An image that failed to
// decode is not tried again until the data folder changes.
func (s *Service) ensurePreview(r *http.Request, root string, epoch int64, id, original, dest string) error {
	if info, e := os.Stat(dest); e == nil && info.Mode().IsRegular() && info.Size() > 0 {
		return nil
	}
	m := &s.media
	key := root + "\x00" + strconv.FormatInt(epoch, 10) + "\x00" + id
	m.mu.Lock()
	if e, bad := m.failed[key]; bad {
		m.mu.Unlock()
		return e
	}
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
			job.err = s.buildPreview(key, root, epoch, original, dest)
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

// buildPreview runs as a job. It holds the media lock for reading while it
// touches files, so a restore or a data folder move waits for it, and it gives up
// when the data folder it started with is no longer the service's. It never
// creates the data folder: only previews/ inside it.
func (s *Service) buildPreview(key, root string, epoch int64, original, dest string) error {
	m := &s.media
	m.fs.RLock()
	defer m.fs.RUnlock()
	if m.epoch.Load() != epoch {
		return errMediaStale
	}
	if m.buildHook != nil {
		m.buildHook()
	}
	// Another job may have finished between the caller's check and this one.
	if info, e := os.Stat(dest); e == nil && info.Mode().IsRegular() && info.Size() > 0 {
		return nil
	}
	data, e := readOwned(root, original)
	if e != nil {
		return e
	}
	b, e := makePreview(data)
	if e != nil {
		m.mu.Lock()
		if m.failed == nil {
			m.failed = map[string]error{}
		}
		m.failed[key] = e
		m.mu.Unlock()
		return e
	}
	if e = os.Mkdir(filepath.Dir(dest), 0700); e != nil && !errors.Is(e, fs.ErrExist) {
		return e
	}
	if e = atomicWrite(dest, b); e != nil {
		return e
	}
	m.builds.Add(1)
	return nil
}

// makePreview scales an image down to a long edge of previewEdge (never up),
// turns it as the EXIF orientation of a JPEG says, and encodes it as JPEG;
// transparent areas become white.
func makePreview(data []byte) ([]byte, error) {
	config, _, e := image.DecodeConfig(bytes.NewReader(data))
	if e != nil {
		return nil, e
	}
	if config.Width < 1 || config.Height < 1 || config.Width*config.Height > maxPreviewPixels {
		return nil, errPreviewTooLarge
	}
	img, _, e := image.Decode(bytes.NewReader(data))
	if e != nil {
		return nil, e
	}
	w, h := config.Width, config.Height
	long := max(w, h)
	if long > previewEdge {
		w, h = max(1, w*previewEdge/long), max(1, h*previewEdge/long)
	}
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(out, out.Bounds(), image.White, image.Point{}, draw.Src)
	switch {
	case w == config.Width && h == config.Height:
		draw.Draw(out, out.Bounds(), img, img.Bounds().Min, draw.Over)
	case long > 3*previewEdge:
		// A big photo: shrink it cheaply to twice the target first (the fast
		// approximate scaler), then do the careful scale from there.
		mw, mh := max(1, config.Width*2*previewEdge/long), max(1, config.Height*2*previewEdge/long)
		mid := image.NewRGBA(image.Rect(0, 0, mw, mh))
		draw.ApproxBiLinear.Scale(mid, mid.Bounds(), img, img.Bounds(), draw.Src, nil)
		draw.CatmullRom.Scale(out, out.Bounds(), mid, mid.Bounds(), draw.Over, nil)
	default:
		draw.CatmullRom.Scale(out, out.Bounds(), img, img.Bounds(), draw.Over, nil)
	}
	out = orient(out, jpegOrientation(data))
	var b bytes.Buffer
	if e = jpeg.Encode(&b, out, &jpeg.Options{Quality: previewQuality}); e != nil {
		return nil, e
	}
	return b.Bytes(), nil
}

// serveFilmMedia answers GET /media/film/<id> (0.9.3): the finished video of a
// 成片, with Range. Only a film of the database that succeeded, and only the file
// films/<id>.mp4.
func (s *Service) serveFilmMedia(w http.ResponseWriter, r *http.Request, id string) {
	if !validMediaID(id) {
		mediaError(w, http.StatusNotFound)
		return
	}
	for attempt := 0; attempt < mediaAttempts; attempt++ {
		if !s.serveFilm(w, r, id) {
			return
		}
	}
	mediaError(w, http.StatusServiceUnavailable)
}

func (s *Service) serveFilm(w http.ResponseWriter, r *http.Request, id string) (retry bool) {
	m := &s.media
	s.mu.Lock()
	var f Film
	e := s.store.Get("film", id, &f)
	root := s.store.Root
	epoch := m.epoch.Load()
	s.mu.Unlock()
	if e != nil {
		if errors.Is(e, sql.ErrNoRows) {
			mediaError(w, http.StatusNotFound)
		} else {
			mediaError(w, http.StatusInternalServerError)
		}
		return false
	}
	if f.Status != "succeeded" {
		mediaError(w, http.StatusNotFound)
		return false
	}
	path, e := owned(root, filmFile(id, ".mp4"))
	if e != nil {
		mediaError(w, http.StatusNotFound)
		return false
	}
	m.fs.RLock()
	defer m.fs.RUnlock()
	if m.epoch.Load() != epoch {
		return true
	}
	file, e := os.Open(path)
	if e != nil {
		mediaError(w, http.StatusNotFound)
		return false
	}
	defer file.Close()
	info, e := file.Stat()
	if e != nil || !info.Mode().IsRegular() {
		mediaError(w, http.StatusNotFound)
		return false
	}
	h := w.Header()
	h.Set("Content-Type", "video/mp4")
	h.Set("Cache-Control", mediaCacheControl)
	h.Set("ETag", `"film-`+id+`"`)
	h.Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", info.ModTime(), file)
	return false
}
