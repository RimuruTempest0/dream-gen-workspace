package core

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func gradientPNG(w, h int, alpha uint8) []byte {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.NRGBA{uint8(x * 255 / w), uint8(y * 255 / h), 120, alpha})
		}
	}
	var b bytes.Buffer
	png.Encode(&b, img)
	return b.Bytes()
}

func importPNG(t *testing.T, s *Service, name string, data []byte) Asset {
	t.Helper()
	a, e := s.ImportImage(name, base64.StdEncoding.EncodeToString(data))
	if e != nil {
		t.Fatal(e)
	}
	return a
}

func getMedia(s *Service, method, target string, header ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, target, nil)
	for i := 0; i+1 < len(header); i += 2 {
		r.Header.Set(header[i], header[i+1])
	}
	w := httptest.NewRecorder()
	s.ServeMedia(w, r)
	return w
}

func decodeConfig(t *testing.T, b []byte) (image.Config, string) {
	t.Helper()
	c, format, e := image.DecodeConfig(bytes.NewReader(b))
	if e != nil {
		t.Fatal(e)
	}
	return c, format
}

func TestServeMediaThreeSizes(t *testing.T) {
	s := testService(t)
	original := gradientPNG(2400, 1200, 255)
	a := importPNG(t, s, "大图.png", original)
	base := "/media/" + a.ID

	full := getMedia(s, "GET", base+"?size=full")
	if full.Code != 200 || full.Header().Get("Content-Type") != "image/png" || !bytes.Equal(full.Body.Bytes(), original) {
		t.Fatal("full", full.Code, full.Header())
	}
	thumb := getMedia(s, "GET", base+"?size=thumb")
	if thumb.Code != 200 || thumb.Header().Get("Content-Type") != "image/png" {
		t.Fatal("thumb", thumb.Code, thumb.Header())
	}
	if c, _ := decodeConfig(t, thumb.Body.Bytes()); c.Width != 320 {
		t.Fatal("thumb width", c.Width)
	}
	preview := getMedia(s, "GET", base+"?size=preview")
	if preview.Code != 200 || preview.Header().Get("Content-Type") != "image/jpeg" {
		t.Fatal("preview", preview.Code, preview.Header())
	}
	if c, format := decodeConfig(t, preview.Body.Bytes()); format != "jpeg" || c.Width != 1024 || c.Height != 512 {
		t.Fatal("preview size", format, c)
	}
	cached, e := os.ReadFile(filepath.Join(s.Root(), "previews", a.ID+".jpg"))
	if e != nil || !bytes.Equal(cached, preview.Body.Bytes()) {
		t.Fatal("preview not cached under previews/", e)
	}
	for name, w := range map[string]*httptest.ResponseRecorder{"full": full, "thumb": thumb, "preview": preview} {
		if cc := w.Header().Get("Cache-Control"); !strings.Contains(cc, "immutable") || !strings.Contains(cc, "max-age=31536000") {
			t.Fatal(name, "cache header", cc)
		}
		if w.Header().Get("ETag") == "" || w.Header().Get("Last-Modified") == "" {
			t.Fatal(name, "validators missing")
		}
	}
	// A second request is served from the cached file, not made again.
	if getMedia(s, "GET", base+"?size=preview").Code != 200 || s.media.builds.Load() != 1 {
		t.Fatal("preview made twice", s.media.builds.Load())
	}
	// The browser's revalidation answers 304; HEAD has no body; ranges work.
	if w := getMedia(s, "GET", base+"?size=full", "If-None-Match", full.Header().Get("ETag")); w.Code != 304 {
		t.Fatal("etag", w.Code)
	}
	if w := getMedia(s, "HEAD", base+"?size=preview"); w.Code != 200 || w.Body.Len() != 0 {
		t.Fatal("head", w.Code, w.Body.Len())
	}
	if w := getMedia(s, "GET", base+"?size=full", "Range", "bytes=0-9"); w.Code != 206 || w.Body.Len() != 10 {
		t.Fatal("range", w.Code, w.Body.Len())
	}
}

func TestServeMediaPreviewKeepsSmallImagesAndFlattensTransparency(t *testing.T) {
	s := testService(t)
	small := importPNG(t, s, "小.png", tinyPNG())
	w := getMedia(s, "GET", "/media/"+small.ID+"?size=preview")
	if c, format := decodeConfig(t, w.Body.Bytes()); w.Code != 200 || format != "jpeg" || c.Width != 16 || c.Height != 12 {
		t.Fatal("small image rescaled", w.Code, format, c)
	}
	clear := importPNG(t, s, "透明.png", gradientPNG(40, 40, 0))
	w = getMedia(s, "GET", "/media/"+clear.ID+"?size=preview")
	img, e := jpeg.Decode(w.Body)
	if e != nil {
		t.Fatal(e)
	}
	r, g, b, _ := img.At(20, 20).RGBA()
	if r>>8 < 250 || g>>8 < 250 || b>>8 < 250 {
		t.Fatal("transparent area is not white", r>>8, g>>8, b>>8)
	}
}

func TestServeMediaRejectsUnknownAndMalformedRequests(t *testing.T) {
	s := testService(t)
	a := importPNG(t, s, "a.png", tinyPNG())
	for _, target := range []string{
		"/media/" + NewID() + "?size=full",
		"/media/?size=full",
		"/media/" + a.ID,
		"/media/" + a.ID + "?size=huge",
		"/media/" + a.ID + "?size=",
		"/media/" + a.ID + "/extra?size=full",
		"/media/..%2Fapp.db?size=full",
		"/media/" + strings.Repeat("a", 65) + "?size=full",
		"/other/" + a.ID + "?size=full",
	} {
		w := getMedia(s, "GET", target)
		if w.Code != 404 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(target, w.Code, w.Header().Get("Cache-Control"))
		}
	}
	if w := getMedia(s, "POST", "/media/"+a.ID+"?size=full"); w.Code != 405 {
		t.Fatal("POST", w.Code)
	}
	if entries, _ := os.ReadDir(filepath.Join(s.Root(), "previews")); len(entries) != 0 {
		t.Fatal("a rejected request made a preview")
	}
}

func TestServeMediaStaysInsideDataDirectory(t *testing.T) {
	s := testService(t)
	outside := filepath.Join(filepath.Dir(s.Root()), "outside.png")
	if e := os.WriteFile(outside, tinyPNG(), 0600); e != nil {
		t.Fatal(e)
	}
	absolute := filepath.Join(s.Root(), "images", "inside.png")
	os.WriteFile(absolute, tinyPNG(), 0600)
	for i, path := range []string{"../outside.png", "images/../../outside.png", outside, absolute, "", "."} {
		id := "evil" + string(rune('a'+i))
		bad := Asset{ID: id, Name: "x.png", Path: path, Thumbnail: path, Kind: "reference", CreatedAt: Now(), Width: 16, Height: 12}
		if e := s.store.Put("asset", id, bad); e != nil {
			t.Fatal(e)
		}
		for _, size := range []string{"full", "thumb", "preview"} {
			if w := getMedia(s, "GET", "/media/"+id+"?size="+size); w.Code != 404 {
				t.Fatalf("path %q size %s: status %d", path, size, w.Code)
			}
		}
	}
	// A missing file of a good record is a 404 too.
	missing := Asset{ID: "gone", Name: "x.png", Path: "images/gone.png", Thumbnail: "thumbnails/gone.png", Kind: "reference", CreatedAt: Now()}
	s.store.Put("asset", "gone", missing)
	if w := getMedia(s, "GET", "/media/gone?size=full"); w.Code != 404 {
		t.Fatal("missing file", w.Code)
	}
}

func TestServeMediaPreviewForAnOldAssetAndDamagedOriginal(t *testing.T) {
	s := testService(t)
	a := importPNG(t, s, "旧.png", gradientPNG(1500, 900, 255))
	// An asset saved before previews existed has no previews/ folder at all.
	os.RemoveAll(filepath.Join(s.Root(), "previews"))
	w := getMedia(s, "GET", "/media/"+a.ID+"?size=preview")
	if c, _ := decodeConfig(t, w.Body.Bytes()); w.Code != 200 || c.Width != 1024 || c.Height != 614 {
		t.Fatal("old asset", w.Code, c)
	}
	// A cache entry that is gone is made again.
	os.Remove(filepath.Join(s.Root(), "previews", a.ID+".jpg"))
	if getMedia(s, "GET", "/media/"+a.ID+"?size=preview").Code != 200 || s.media.builds.Load() != 2 {
		t.Fatal("not rebuilt", s.media.builds.Load())
	}
	bad := importPNG(t, s, "坏.png", tinyPNG())
	os.WriteFile(filepath.Join(s.Root(), bad.Path), []byte("not an image"), 0600)
	if w := getMedia(s, "GET", "/media/"+bad.ID+"?size=preview"); w.Code != 500 {
		t.Fatal("damaged original", w.Code)
	}
	entries, _ := os.ReadDir(filepath.Join(s.Root(), "previews"))
	for _, e := range entries {
		if e.Name() != a.ID+".jpg" {
			t.Fatal("leftover in previews/", e.Name())
		}
	}
}

func TestServeMediaConcurrentPreviewRequestsShareOneJob(t *testing.T) {
	s := testService(t)
	a := importPNG(t, s, "并发.png", gradientPNG(2000, 1500, 255))
	var wg sync.WaitGroup
	bodies := make([][]byte, 24)
	codes := make([]int, len(bodies))
	for i := range bodies {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w := getMedia(s, "GET", "/media/"+a.ID+"?size=preview")
			codes[i], bodies[i] = w.Code, w.Body.Bytes()
		}()
	}
	wg.Wait()
	for i := range bodies {
		if codes[i] != 200 || !bytes.Equal(bodies[i], bodies[0]) {
			t.Fatal("request", i, codes[i])
		}
	}
	if n := s.media.builds.Load(); n != 1 {
		t.Fatal("preview made", n, "times")
	}
	entries, _ := os.ReadDir(filepath.Join(s.Root(), "previews"))
	if len(entries) != 1 {
		t.Fatal("previews/ holds", len(entries), "files")
	}
}

func TestServeMediaFollowsDataDirectoryChangeAndLeavesPreviewsBehind(t *testing.T) {
	s := testService(t)
	a := importPNG(t, s, "迁移.png", gradientPNG(1600, 800, 255))
	if getMedia(s, "GET", "/media/"+a.ID+"?size=preview").Code != 200 {
		t.Fatal("preview")
	}
	target := filepath.Join(t.TempDir(), "新位置")
	if e := s.ChangeDataDirectory(target, func(string) error { return nil }); e != nil {
		t.Fatal(e)
	}
	if _, e := os.Stat(filepath.Join(s.Root(), "previews")); !os.IsNotExist(e) {
		t.Fatal("previews/ was copied by the move", e)
	}
	w := getMedia(s, "GET", "/media/"+a.ID+"?size=preview")
	if w.Code != 200 || s.media.builds.Load() != 2 {
		t.Fatal("not made again in the new folder", w.Code, s.media.builds.Load())
	}
	if _, e := os.Stat(filepath.Join(s.Root(), "previews", a.ID+".jpg")); e != nil {
		t.Fatal("preview not in the new folder", e)
	}
	if getMedia(s, "GET", "/media/"+a.ID+"?size=full").Code != 200 || getMedia(s, "GET", "/media/"+a.ID+"?size=thumb").Code != 200 {
		t.Fatal("images missing after the move")
	}
}

func TestBackupLeavesPreviewsOut(t *testing.T) {
	s := testService(t)
	a := importPNG(t, s, "备份.png", gradientPNG(1300, 700, 255))
	if getMedia(s, "GET", "/media/"+a.ID+"?size=preview").Code != 200 {
		t.Fatal("preview")
	}
	path := filepath.Join(t.TempDir(), "backup.zip")
	if e := s.CreateBackup(path); e != nil {
		t.Fatal(e)
	}
	z, e := zip.OpenReader(path)
	if e != nil {
		t.Fatal(e)
	}
	defer z.Close()
	images := 0
	for _, f := range z.File {
		if strings.HasPrefix(f.Name, previewDir+"/") {
			t.Fatal("backup holds", f.Name)
		}
		if strings.HasPrefix(f.Name, "images/") || strings.HasPrefix(f.Name, "references/") {
			images++
		}
	}
	if images == 0 {
		t.Fatal("backup lost the images")
	}
	// Restoring leaves a working library; previews come back on demand.
	if e = s.RestoreBackup(path); e != nil {
		t.Fatal(e)
	}
	if w := getMedia(s, "GET", "/media/"+a.ID+"?size=preview"); w.Code != http.StatusOK {
		t.Fatal("after restore", w.Code)
	}
}
