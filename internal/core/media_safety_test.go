package core

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// orientedJPEG makes a w x h JPEG whose left half is red and right half is blue,
// with an EXIF Orientation tag (big-endian when bigEndian is set). orientation 0
// leaves the tag out.
func orientedJPEG(t *testing.T, w, h, orientation int, bigEndian bool) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if x < w/2 {
				img.Set(x, y, color.RGBA{230, 20, 20, 255})
			} else {
				img.Set(x, y, color.RGBA{20, 20, 230, 255})
			}
		}
	}
	var b bytes.Buffer
	if e := jpeg.Encode(&b, img, &jpeg.Options{Quality: 95}); e != nil {
		t.Fatal(e)
	}
	data := b.Bytes()
	if orientation == 0 {
		return data
	}
	var order binary.AppendByteOrder = binary.LittleEndian
	tiff := []byte("II")
	if bigEndian {
		order, tiff = binary.BigEndian, []byte("MM")
	}
	tiff = order.AppendUint16(tiff, 42)
	tiff = order.AppendUint32(tiff, 8)
	tiff = order.AppendUint16(tiff, 1)
	tiff = order.AppendUint16(tiff, 0x0112)
	tiff = order.AppendUint16(tiff, 3)
	tiff = order.AppendUint32(tiff, 1)
	tiff = order.AppendUint16(tiff, uint16(orientation))
	tiff = append(tiff, 0, 0)
	tiff = order.AppendUint32(tiff, 0)
	body := append([]byte("Exif\x00\x00"), tiff...)
	segment := []byte{0xFF, 0xE1, byte((len(body) + 2) >> 8), byte(len(body) + 2)}
	segment = append(segment, body...)
	out := append([]byte{}, data[:2]...)
	out = append(out, segment...)
	return append(out, data[2:]...)
}

func isColor(t *testing.T, img image.Image, x, y int, want string) {
	t.Helper()
	r, _, b, _ := img.At(x, y).RGBA()
	got := "other"
	switch {
	case r>>8 > 180 && b>>8 < 90:
		got = "red"
	case b>>8 > 180 && r>>8 < 90:
		got = "blue"
	}
	if got != want {
		t.Fatalf("pixel (%d,%d) is %s, want %s", x, y, got, want)
	}
}

func decodeJPEG(t *testing.T, b []byte) image.Image {
	t.Helper()
	img, e := jpeg.Decode(bytes.NewReader(b))
	if e != nil {
		t.Fatal(e)
	}
	return img
}

func TestJPEGOrientationReader(t *testing.T) {
	for _, big := range []bool{false, true} {
		for o := 1; o <= 8; o++ {
			if got := jpegOrientation(orientedJPEG(t, 8, 4, o, big)); got != o {
				t.Fatal("orientation", o, "big", big, "read as", got)
			}
		}
	}
	plain := orientedJPEG(t, 8, 4, 0, false)
	if jpegOrientation(plain) != 1 || jpegOrientation(nil) != 1 || jpegOrientation([]byte("not a jpeg")) != 1 || jpegOrientation(tinyPNG()) != 1 {
		t.Fatal("no tag must read as 1")
	}
	// Damaged files never panic or read past the end.
	good := orientedJPEG(t, 8, 4, 6, false)
	for n := 0; n < 80 && n < len(good); n++ {
		jpegOrientation(good[:n])
	}
	bad := append([]byte{}, good...)
	for i := 4; i < 60; i++ {
		copy(bad, good)
		bad[i] ^= 0xFF
		jpegOrientation(bad)
	}
	// A value outside 1-8 is ignored.
	if jpegOrientation(orientedJPEG(t, 8, 4, 9, false)) != 1 {
		t.Fatal("orientation 9 accepted")
	}
}

func TestPreviewAndThumbnailFollowExifOrientation(t *testing.T) {
	s := testService(t)
	for _, c := range []struct {
		name        string
		orientation int
		w, h        int // preview size
		red, blue   [2]int
	}{
		{"keeps", 1, 40, 20, [2]int{8, 10}, [2]int{32, 10}},
		{"half turn", 3, 40, 20, [2]int{32, 10}, [2]int{8, 10}},
		{"quarter turn clockwise", 6, 20, 40, [2]int{10, 8}, [2]int{10, 32}},
		{"quarter turn counterclockwise", 8, 20, 40, [2]int{10, 32}, [2]int{10, 8}},
		{"mirrored", 2, 40, 20, [2]int{32, 10}, [2]int{8, 10}},
	} {
		a := importPNG(t, s, "照片.jpg", orientedJPEG(t, 40, 20, c.orientation, false))
		w := getMedia(s, "GET", "/media/"+a.ID+"?size=preview")
		if w.Code != 200 {
			t.Fatal(c.name, w.Code)
		}
		img := decodeJPEG(t, w.Body.Bytes())
		if img.Bounds().Dx() != c.w || img.Bounds().Dy() != c.h {
			t.Fatal(c.name, "preview size", img.Bounds())
		}
		isColor(t, img, c.red[0], c.red[1], "red")
		isColor(t, img, c.blue[0], c.blue[1], "blue")
		// The thumbnail is turned too, and kept in proportion.
		thumb := getMedia(s, "GET", "/media/"+a.ID+"?size=thumb")
		ti, _ := decodeConfig(t, thumb.Body.Bytes())
		if thumb.Code != 200 || ti.Width*c.h != ti.Height*c.w {
			t.Fatal(c.name, "thumbnail size", ti.Width, ti.Height)
		}
		timg, _, e := image.Decode(bytes.NewReader(thumb.Body.Bytes()))
		if e != nil {
			t.Fatal(e)
		}
		fx, fy := float64(ti.Width)/float64(c.w), float64(ti.Height)/float64(c.h)
		isColor(t, timg, int(float64(c.red[0])*fx), int(float64(c.red[1])*fy), "red")
		isColor(t, timg, int(float64(c.blue[0])*fx), int(float64(c.blue[1])*fy), "blue")
	}
}

func TestPreviewOfALargeJPEGIsTurnedAndScaledInTwoSteps(t *testing.T) {
	// 3300 > 3 x 1024: the two-step scaler runs; orientation 6 swaps the sides.
	b, e := makePreview(orientedJPEG(t, 3300, 1100, 6, false))
	if e != nil {
		t.Fatal(e)
	}
	img := decodeJPEG(t, b)
	if img.Bounds().Dx() != 341 || img.Bounds().Dy() != 1024 {
		t.Fatal("size", img.Bounds())
	}
	isColor(t, img, 170, 100, "red")
	isColor(t, img, 170, 900, "blue")
}

func TestServeMediaPreviewETagCarriesTierVersion(t *testing.T) {
	s := testService(t)
	a := importPNG(t, s, "版本.png", gradientPNG(1500, 800, 255))
	preview := getMedia(s, "GET", "/media/"+a.ID+"?size=preview&v=1")
	if want := `"` + a.ID + `-preview-v1"`; preview.Header().Get("ETag") != want {
		t.Fatal("preview etag", preview.Header().Get("ETag"), want)
	}
	if w := getMedia(s, "GET", "/media/"+a.ID+"?size=preview&v=1", "If-None-Match", preview.Header().Get("ETag")); w.Code != 304 {
		t.Fatal("revalidation", w.Code)
	}
	// An ETag from an older tier does not match.
	if w := getMedia(s, "GET", "/media/"+a.ID+"?size=preview", "If-None-Match", `"`+a.ID+`-preview"`); w.Code != 200 {
		t.Fatal("old tier tag matched", w.Code)
	}
	if got := getMedia(s, "GET", "/media/"+a.ID+"?size=thumb").Header().Get("ETag"); got != `"`+a.ID+`-thumb"` {
		t.Fatal("thumb etag", got)
	}
}

func TestServeMediaOnlyServesFilesTheAppWrites(t *testing.T) {
	s := testService(t)
	os.WriteFile(filepath.Join(s.Root(), "secrets", "x"), []byte("secret"), 0600)
	os.WriteFile(filepath.Join(s.Root(), "images", "notes.txt"), []byte("text"), 0600)
	os.MkdirAll(filepath.Join(s.Root(), "images", "sub"), 0700)
	os.WriteFile(filepath.Join(s.Root(), "images", "sub", "a.png"), tinyPNG(), 0600)
	good := importPNG(t, s, "好.png", tinyPNG())
	var refusedOriginals []string
	for i, c := range []struct{ path, thumb string }{
		{"app.db", good.Thumbnail},
		{good.Path, "app.db"},
		{"secrets/x", good.Thumbnail},
		{good.Path, "secrets/x"},
		{"images/notes.txt", good.Thumbnail},
		{"images/sub/a.png", good.Thumbnail},
		{"thumbnails/" + good.ID + ".png", good.Thumbnail},
		{good.Path, "images/" + good.ID + ".png"},
		{good.Path, "app.db-wal"},
		{"images/" + good.ID + ".png:stream", good.Thumbnail},
		{"images\\" + good.ID + ".png", good.Thumbnail},
		{"agent-cache/a.png", good.Thumbnail},
	} {
		id := "crafted" + string(rune('a'+i))
		refusedOriginals = append(refusedOriginals, c.path)
		if c.path == good.Path {
			refusedOriginals[len(refusedOriginals)-1] = "" // only the thumbnail is bad: the preview is fine
		}
		rec := Asset{ID: id, Name: "x.png", Path: c.path, Thumbnail: c.thumb, Kind: "reference", CreatedAt: Now(), Width: 16, Height: 12}
		if e := s.store.Put("asset", id, rec); e != nil {
			t.Fatal(e)
		}
		for _, size := range []string{"full", "thumb", "preview"} {
			w := getMedia(s, "GET", "/media/"+id+"?size="+size)
			// A record with one good and one bad file still serves the good one.
			bad := (size == "thumb" && c.thumb != good.Thumbnail) || (size != "thumb" && c.path != good.Path)
			if bad && w.Code != 404 {
				t.Fatalf("path %q thumb %q size %s: status %d", c.path, c.thumb, size, w.Code)
			}
			if w.Code == 200 && bytes.Contains(w.Body.Bytes(), []byte("secret")) {
				t.Fatal("served a secret")
			}
		}
	}
	for i, c := range refusedOriginals {
		id := "crafted" + string(rune('a'+i))
		if c == "" {
			continue
		}
		if _, e := os.Stat(filepath.Join(s.Root(), previewDir, id+".jpg")); e == nil {
			t.Fatalf("a record with original %q made a preview", c)
		}
	}
	// What the app wrote is still served, whatever the extension case.
	for _, size := range []string{"full", "thumb", "preview"} {
		if w := getMedia(s, "GET", "/media/"+good.ID+"?size="+size); w.Code != 200 {
			t.Fatal(size, w.Code)
		}
	}
}

func TestRestoreRefusesRecordsThatPointOutsideTheImageFolders(t *testing.T) {
	for name, edit := range map[string]func(*Asset){
		"thumbnail is the database": func(a *Asset) { a.Thumbnail = "app.db" },
		"thumbnail in secrets":      func(a *Asset) { a.Thumbnail = "secrets/x" },
		"path is the database":      func(a *Asset) { a.Path = "app.db" },
		"path in skills":            func(a *Asset) { a.Path = "skills/a.png" },
		"path is a text file":       func(a *Asset) { a.Path = "images/a.txt" },
	} {
		s := testService(t)
		a := importPNG(t, s, "备份.png", tinyPNG())
		bad := a
		edit(&bad)
		if e := s.store.Put("asset", a.ID, bad); e != nil {
			t.Fatal(e)
		}
		backup := filepath.Join(t.TempDir(), "b.zip")
		if e := s.CreateBackup(backup); e != nil {
			t.Fatal(name, e)
		}
		if e := s.store.Put("asset", a.ID, a); e != nil {
			t.Fatal(e)
		}
		e := s.RestoreBackup(backup)
		if e == nil {
			t.Fatal(name, "restore accepted the record")
		}
		if strings.Contains(e.Error(), "rename") || !strings.Contains(e.Error(), "备份") {
			t.Fatal(name, "error is not the translated message:", e)
		}
		// The current data was not touched.
		var kept Asset
		if s.store.Get("asset", a.ID, &kept) != nil || kept.Thumbnail != a.Thumbnail || kept.Path != a.Path {
			t.Fatal(name, "current data changed", kept)
		}
		if w := getMedia(s, "GET", "/media/"+a.ID+"?size=full"); w.Code != 200 {
			t.Fatal(name, "media after a refused restore", w.Code)
		}
	}
}

// rawPNGHeader is a PNG that claims w x h pixels but holds no image data: enough
// for DecodeConfig, and a decoder would have to be fooled into allocating.
func rawPNGHeader(w, h uint32) []byte {
	chunk := func(kind string, data []byte) []byte {
		out := binary.BigEndian.AppendUint32(nil, uint32(len(data)))
		out = append(out, kind...)
		out = append(out, data...)
		return binary.BigEndian.AppendUint32(out, crc32.ChecksumIEEE(append([]byte(kind), data...)))
	}
	ihdr := binary.BigEndian.AppendUint32(nil, w)
	ihdr = binary.BigEndian.AppendUint32(ihdr, h)
	ihdr = append(ihdr, 8, 2, 0, 0, 0)
	out := append([]byte("\x89PNG\r\n\x1a\n"), chunk("IHDR", ihdr)...)
	return append(out, chunk("IEND", nil)...)
}

func TestPreviewRefusesHugeImagesAndRemembersBrokenOnes(t *testing.T) {
	s := testService(t)
	huge := importPNG(t, s, "巨.png", tinyPNG())
	// 20000 x 20000 = 400 megapixels, claimed by a header with no pixels behind it.
	os.WriteFile(filepath.Join(s.Root(), huge.Path), rawPNGHeader(20000, 20000), 0600)
	if w := getMedia(s, "GET", "/media/"+huge.ID+"?size=preview"); w.Code != 404 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("huge image", w.Code)
	}
	if s.media.builds.Load() != 0 {
		t.Fatal("a preview was made of a huge image")
	}

	bad := importPNG(t, s, "坏.png", tinyPNG())
	original := filepath.Join(s.Root(), bad.Path)
	os.WriteFile(original, []byte("not an image"), 0600)
	if w := getMedia(s, "GET", "/media/"+bad.ID+"?size=preview"); w.Code != 500 {
		t.Fatal("damaged original", w.Code)
	}
	// Even a fixed file is not looked at again until the data folder changes: the
	// failure is remembered instead of decoding on every request.
	os.WriteFile(original, tinyPNG(), 0600)
	if w := getMedia(s, "GET", "/media/"+bad.ID+"?size=preview"); w.Code != 500 || s.media.builds.Load() != 0 {
		t.Fatal("failure not remembered", w.Code)
	}
}

func TestPreviewOfAVeryLargeImageIsFast(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 6000, 4000))
	for i := range img.Pix {
		img.Pix[i] = byte(i >> 3)
	}
	for i := 3; i < len(img.Pix); i += 4 {
		img.Pix[i] = 255
	}
	var b bytes.Buffer
	if e := jpeg.Encode(&b, img, &jpeg.Options{Quality: 60}); e != nil {
		t.Fatal(e)
	}
	started := time.Now()
	out, e := makePreview(b.Bytes())
	if e != nil {
		t.Fatal(e)
	}
	if c, _ := decodeConfig(t, out); c.Width != 1024 || c.Height != 682 {
		t.Fatal(c)
	}
	t.Log("24 MP preview took", time.Since(started))
}

// raceFixture imports an image with no preview yet and arranges for the first
// preview job to stop inside its critical section until release is called.
func raceFixture(t *testing.T) (s *Service, a Asset, entered chan struct{}, release func()) {
	t.Helper()
	s = testService(t)
	a = importPNG(t, s, "竞争.png", gradientPNG(1800, 900, 255))
	entered = make(chan struct{})
	hold := make(chan struct{})
	var once sync.Once
	s.media.buildHook = func() {
		once.Do(func() { close(entered) })
		<-hold
	}
	var released sync.Once
	return s, a, entered, func() { released.Do(func() { close(hold) }) }
}

func waitSignal(t *testing.T, what string, done <-chan struct{}) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		t.Fatal("timed out waiting for", what)
	}
}

// swapDuringJob runs swap while a preview job is stopped in the middle of its
// work: the swap must wait for the job, and the request that asked for the
// preview must still be answered, from the new folder.
func swapDuringJob(t *testing.T, swap func(s *Service) error) {
	s, a, entered, release := raceFixture(t)
	defer release()
	reply := make(chan int, 1)
	go func() { reply <- getMedia(s, "GET", "/media/"+a.ID+"?size=preview").Code }()
	waitSignal(t, "the job to start", entered)

	swapped := make(chan error, 1)
	go func() { swapped <- swap(s) }()
	select {
	case e := <-swapped:
		t.Fatal("the swap did not wait for the running job", e)
	case <-time.After(300 * time.Millisecond):
	}
	release()
	select {
	case e := <-swapped:
		if e != nil {
			t.Fatal(e)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("swap never finished")
	}
	select {
	case code := <-reply:
		if code != 200 {
			t.Fatal("request answered", code)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("request never answered")
	}
	if _, e := os.Stat(filepath.Join(s.Root(), previewDir, a.ID+".jpg")); e != nil {
		t.Fatal("no preview in the current folder", e)
	}
	if getMedia(s, "GET", "/media/"+a.ID+"?size=full").Code != 200 {
		t.Fatal("original not served after the swap")
	}
}

func TestRestoreWaitsForRunningPreviewJob(t *testing.T) {
	var backup string
	swapDuringJob(t, func(s *Service) error {
		backup = filepath.Join(t.TempDir(), "b.zip")
		if e := s.CreateBackup(backup); e != nil {
			return e
		}
		return s.RestoreBackup(backup)
	})
}

func TestDataFolderMoveWaitsForRunningPreviewJob(t *testing.T) {
	target := filepath.Join(t.TempDir(), "新位置")
	swapDuringJob(t, func(s *Service) error {
		return s.ChangeDataDirectory(target, func(string) error { return nil })
	})
}

func TestJobStartedBeforeASwapNeverWritesIntoTheNewFolder(t *testing.T) {
	s := testService(t)
	a := importPNG(t, s, "旧世界.png", gradientPNG(1500, 700, 255))
	root := s.Root()
	epoch := s.media.epoch.Load()
	dest := filepath.Join(root, previewDir, a.ID+".jpg")
	// The folder is swapped before the job gets its turn.
	unlock := s.media.lockForSwap()
	unlock()
	if e := s.buildPreview("k", root, epoch, a.Path, dest); e != errMediaStale {
		t.Fatal("stale job ran:", e)
	}
	if _, e := os.Stat(dest); !os.IsNotExist(e) {
		t.Fatal("stale job wrote a preview", e)
	}
	// A job whose data folder is gone does not bring it back: only previews/ is
	// ever created, and only inside a folder that is there.
	missing := filepath.Join(t.TempDir(), "gone")
	lost := filepath.Join(missing, previewDir, a.ID+".jpg")
	if e := s.buildPreview("k2", root, s.media.epoch.Load(), a.Path, lost); e == nil {
		t.Fatal("job succeeded in a missing folder")
	}
	if _, e := os.Stat(missing); !os.IsNotExist(e) {
		t.Fatal("job recreated the data folder", e)
	}
}
