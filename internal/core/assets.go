package core

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
	"image"
	_ "image/jpeg"
	"image/png"
	"imageworkbench/internal/i18n"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

const MaxImageBytes = 32 << 20

func owned(root, path string) (string, error) {
	if filepath.IsAbs(path) {
		return "", i18n.Fail("data.path.invalid")
	}
	clean := filepath.Clean(filepath.FromSlash(path))
	if clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return "", i18n.Fail("data.path.invalid")
	}
	return filepath.Join(root, clean), nil
}
func readOwned(root, path string) ([]byte, error) {
	p, e := owned(root, path)
	if e != nil {
		return nil, e
	}
	f, e := os.Open(p)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	b, e := io.ReadAll(io.LimitReader(f, MaxImageBytes+1))
	if len(b) > MaxImageBytes {
		return nil, i18n.Fail("app.image.tooLarge")
	}
	return b, e
}
func atomicWrite(path string, data []byte) error { return writeThenRename(path, data, os.Rename) }

// writeThenRename writes data to a temporary file beside path and puts it in place with rename.
func writeThenRename(path string, data []byte, rename func(from, to string) error) error {
	f, e := os.CreateTemp(filepath.Dir(path), ".partial-*")
	if e != nil {
		return e
	}
	name := f.Name()
	defer os.Remove(name)
	if _, e = f.Write(data); e != nil {
		f.Close()
		return e
	}
	if e = f.Sync(); e != nil {
		f.Close()
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	return rename(name, path)
}

// preparedImage is what saveImage works out about an image before anything is
// written; origin is set by a caller that marks the asset (Asset.Origin).
type preparedImage struct {
	ext           string
	width, height int
	thumbnail     []byte
	origin        string
}

// prepareImage checks the image and makes its thumbnail. It needs no lock.
func (s *Service) prepareImage(data []byte) (preparedImage, error) {
	if len(data) > MaxImageBytes {
		return preparedImage{}, s.fail("app.image.tooLarge")
	}
	config, format, e := image.DecodeConfig(bytes.NewReader(data))
	if e != nil {
		return preparedImage{}, s.fail("data.image.format")
	}
	if config.Width*config.Height > 64_000_000 {
		return preparedImage{}, s.fail("data.image.pixels")
	}
	img, _, e := image.Decode(bytes.NewReader(data))
	if e != nil {
		return preparedImage{}, s.fail("data.image.damaged")
	}
	ext := format
	if ext == "jpeg" {
		ext = "jpg"
	}
	// The thumbnail is turned the way a JPEG's EXIF orientation says, as browsers
	// turn the original; its size is worked out for the picture as it is seen.
	orientation := 1
	if format == "jpeg" {
		orientation = jpegOrientation(data)
	}
	seenW, seenH := orientedSize(config.Width, config.Height, orientation)
	width := 320
	height := int(float64(seenH) * float64(width) / float64(seenW))
	if height < 1 {
		height = 1
	}
	if height > 640 {
		height = 640
		width = int(float64(seenW) * float64(height) / float64(seenH))
		if width < 1 {
			width = 1
		}
	}
	// Scaled before turning, so the sides swap back for orientations 5-8.
	scaledW, scaledH := orientedSize(width, height, orientation)
	thumb := image.NewNRGBA(image.Rect(0, 0, scaledW, scaledH))
	draw.CatmullRom.Scale(thumb, thumb.Bounds(), img, img.Bounds(), draw.Over, nil)
	thumb = orientNRGBA(thumb, orientation)
	var b bytes.Buffer
	if e = png.Encode(&b, thumb); e != nil {
		return preparedImage{}, e
	}
	return preparedImage{ext: ext, width: config.Width, height: config.Height, thumbnail: b.Bytes()}, nil
}

func (s *Service) saveImage(data []byte, name, kind, taskID, project string, id string) (Asset, error) {
	prepared, e := s.prepareImage(data)
	if e != nil {
		return Asset{}, e
	}
	return s.storeImage(data, prepared, name, kind, taskID, project, id)
}

// storeImage writes a prepared image into the data folder and records it. The
// caller holds s.mu.
func (s *Service) storeImage(data []byte, prepared preparedImage, name, kind, taskID, project, id string) (Asset, error) {
	a, e := s.writeImage(data, prepared, name, kind, taskID, project, id)
	if e != nil {
		return Asset{}, e
	}
	if e = s.store.Put("asset", a.ID, a); e != nil {
		return Asset{}, e
	}
	return a, nil
}

// writeImage writes the original and the thumbnail of an asset whose record is
// not saved yet. With an error the record still names them, so they can be removed.
func (s *Service) writeImage(data []byte, prepared preparedImage, name, kind, taskID, project, id string) (Asset, error) {
	ext := prepared.ext
	dir := "images"
	if kind == "reference" {
		dir = "references"
	}
	if id == "" {
		id = NewID()
	}
	if kind == "generated" {
		name = id + "." + ext
	}
	a := Asset{ID: id, Name: filepath.Base(name), Path: dir + "/" + id + "." + ext, Thumbnail: "thumbnails/" + id + ".png", Kind: kind, TaskID: taskID, ProjectID: project, CreatedAt: Now(), Width: prepared.width, Height: prepared.height, Origin: prepared.origin}
	p, _ := owned(s.store.Root, a.Path)
	tp, _ := owned(s.store.Root, a.Thumbnail)
	if e := atomicWrite(p, data); e != nil {
		return a, e
	}
	return a, atomicWrite(tp, prepared.thumbnail)
}
func (s *Service) decodeBase64Image(data string) ([]byte, error) {
	if i := strings.Index(data, ","); strings.HasPrefix(data, "data:") && i > 0 {
		data = data[i+1:]
	}
	if len(data) > MaxImageBytes*4/3+16 {
		return nil, s.fail("app.image.tooLarge")
	}
	b, e := base64.StdEncoding.DecodeString(data)
	if e != nil {
		return nil, s.fail("data.image.unreadable")
	}
	return b, nil
}

func (s *Service) ImportImage(name, data string) (Asset, error) {
	b, e := s.decodeBase64Image(data)
	if e != nil {
		return Asset{}, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveImage(b, name, "reference", "", "", "")
}

// ImportCanvasImage decodes a clipboard or dropped image and stores it as a
// reference asset under the canvas's own project, returning [canvas-missing]
// when the canvas no longer exists.
func (s *Service) ImportCanvasImage(canvasID, name, data string) (Asset, error) {
	b, e := s.decodeBase64Image(data)
	if e != nil {
		return Asset{}, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return Asset{}, e
	}
	base := strings.TrimSpace(filepath.Base(name))
	if base == "" || base == "." || base == string(filepath.Separator) {
		base = "clipboard.png"
	}
	return s.saveImage(b, base, "reference", "", c.ProjectID, "")
}
func (s *Service) ReadAsset(id string, thumbnail bool) (string, error) {
	s.mu.Lock()
	var a Asset
	e := s.store.Get("asset", id, &a)
	root := s.store.Root
	s.mu.Unlock()
	if e != nil {
		return "", e
	}
	path := a.Path
	if thumbnail {
		path = a.Thumbnail
	}
	// Read and encode outside the lock: a large original must not hold up the queue
	// or every other screen.
	b, e := readOwned(root, path)
	if e != nil {
		return "", e
	}
	return "data:" + http.DetectContentType(b) + ";base64," + base64.StdEncoding.EncodeToString(b), nil
}
func (s *Service) ExportAsset(id, path string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var a Asset
	if e := s.store.Get("asset", id, &a); e != nil {
		return e
	}
	b, e := readOwned(s.store.Root, a.Path)
	if e != nil {
		return e
	}
	return atomicWrite(path, b)
}
func (s *Service) ListAssets(project string, offset, limit int) (AssetPage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, e := List[Asset](s.store, "asset")
	if e != nil {
		return AssetPage{}, e
	}
	filtered := []Asset{}
	for _, a := range all {
		if !a.Hidden && (project == "" || a.ProjectID == project) {
			filtered = append(filtered, a)
		}
	}
	start, end := bounds(offset, limit, len(filtered))
	return AssetPage{filtered[start:end], len(filtered)}, nil
}
func (s *Service) UpdateAsset(id, project string, hidden bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var a Asset
	if e := s.store.Get("asset", id, &a); e != nil {
		return e
	}
	if project != "" {
		var p Project
		if e := s.store.Get("project", project, &p); e != nil {
			return e
		}
	}
	a.ProjectID = project
	a.Hidden = hidden
	return s.store.Put("asset", id, a)
}

const maxBatchAssets = 500

// selectedAssets loads every selected asset before anything changes, so a stale
// or unknown id rejects the whole batch instead of applying it halfway.
func (s *Service) selectedAssets(ids []string) ([]Asset, error) {
	if len(ids) == 0 {
		return nil, s.fail("data.assets.none")
	}
	if len(ids) > maxBatchAssets {
		return nil, s.fail("data.assets.max", "n", maxBatchAssets)
	}
	seen := map[string]bool{}
	out := []Asset{}
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		var a Asset
		if e := s.store.Get("asset", id, &a); e != nil {
			return nil, missing(e, s.msg("data.assets.missing"))
		}
		out = append(out, a)
	}
	return out, nil
}

// UpdateAssets assigns the selected assets to a project ("" = 不归类) or removes
// them from the library. Removing only hides them; files and task links remain.
func (s *Service) UpdateAssets(ids []string, project string, hidden bool) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	assets, e := s.selectedAssets(ids)
	if e != nil {
		return 0, e
	}
	if project != "" {
		var p Project
		if e := s.store.Get("project", project, &p); e != nil {
			return 0, missing(e, s.msg("data.project.missing"))
		}
	}
	for _, a := range assets {
		if !hidden {
			a.ProjectID = project
		}
		a.Hidden = hidden
		if e := s.store.Put("asset", a.ID, a); e != nil {
			return 0, e
		}
	}
	return len(assets), nil
}

// ExportAssets writes the selected originals into one ZIP in selection order.
func (s *Service) ExportAssets(ids []string, path string) (int, error) {
	s.mu.Lock()
	root := s.store.Root
	assets, e := s.selectedAssets(ids)
	s.mu.Unlock()
	if e != nil {
		return 0, e
	}
	names := make([]string, len(assets))
	for i, a := range assets {
		base := strings.TrimSuffix(filepath.Base(a.Name), filepath.Ext(a.Name))
		if base == "" || base == "." {
			base = a.ID
		}
		names[i] = fmt.Sprintf("%03d-%s%s", i+1, base, filepath.Ext(a.Path))
	}
	return len(assets), writeAssetZip(root, assets, names, path, s.Language())
}

func (s *Service) outputBytes(ctx context.Context, out Output) ([]byte, error) {
	if out.Base64 != "" {
		if len(out.Base64) > MaxImageBytes*4/3+16 {
			return nil, failCtx(ctx, "generation.download.tooLarge")
		}
		return base64.StdEncoding.DecodeString(out.Base64)
	}
	return downloadImage(ctx, out.URL)
}
