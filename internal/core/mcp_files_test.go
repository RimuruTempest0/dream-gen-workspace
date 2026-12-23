//go:build windows

package core

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// mcpFiles is a service with one allowed folder, and a folder beside it that is not.
type mcpFiles struct {
	s                      *Service
	base, allowed, outside string
}

func newMCPFiles(t *testing.T) mcpFiles {
	t.Helper()
	base, e := realPath(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	v := mcpFiles{newMCPService(t), base, filepath.Join(base, "allowed"), filepath.Join(base, "outside")}
	for _, dir := range []string{v.allowed, v.outside} {
		if e = os.Mkdir(dir, 0700); e != nil {
			t.Fatal(e)
		}
	}
	if e = v.s.AddMCPFolder(v.allowed); e != nil {
		t.Fatal(e)
	}
	return v
}

func writeFile(t *testing.T, path string, data []byte) string {
	t.Helper()
	if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(path, data, 0600); e != nil {
		t.Fatal(e)
	}
	return path
}

func junction(t *testing.T, link, target string) {
	t.Helper()
	if out, e := exec.Command("cmd", "/c", "mklink", "/J", link, target).CombinedOutput(); e != nil {
		t.Fatalf("mklink: %v %s", e, out)
	}
	// The link goes before t.TempDir removes what it points at.
	t.Cleanup(func() { _ = os.Remove(link) })
}

func pngOf(t *testing.T, w, h int, c color.NRGBA) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, c)
		}
	}
	var b bytes.Buffer
	if e := png.Encode(&b, img); e != nil {
		t.Fatal(e)
	}
	return b.Bytes()
}

var red = color.NRGBA{200, 30, 30, 255}

// tinyWebP is a 1 x 1 lossless WebP.
func tinyWebP(t *testing.T) []byte {
	t.Helper()
	b, e := base64.StdEncoding.DecodeString("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==")
	if e != nil {
		t.Fatal(e)
	}
	return b
}

// call runs a file tool; the answer is decoded into out.
func (v mcpFiles) call(t *testing.T, name string, args any, out any) (mcpReply, *mcpError) {
	t.Helper()
	raw, e := json.Marshal(args)
	if e != nil {
		t.Fatal(e)
	}
	for _, tool := range mcpFileTools() {
		if tool.name != name {
			continue
		}
		reply, e := tool.run(context.Background(), v.s, raw)
		if e != nil {
			return reply, v.s.mcpErrorOf(e)
		}
		if out != nil {
			b, _ := json.Marshal(reply.data)
			if e = json.Unmarshal(b, out); e != nil {
				t.Fatal(e)
			}
		}
		return reply, nil
	}
	t.Fatal("no tool", name)
	return mcpReply{}, nil
}

type imported struct {
	Images []mcpImportedImage `json:"images"`
}
type exported struct {
	Files []mcpExportedFile `json:"files"`
}

func (v mcpFiles) importPaths(t *testing.T, paths ...string) ([]mcpImportedImage, *mcpError) {
	t.Helper()
	var out imported
	_, e := v.call(t, "import_references", map[string]any{"paths": paths}, &out)
	return out.Images, e
}

func (v mcpFiles) add(t *testing.T, name string, data []byte) string {
	t.Helper()
	images, e := v.importPaths(t, writeFile(t, filepath.Join(v.allowed, name), data))
	if e != nil {
		t.Fatalf("import %s: %+v", name, e)
	}
	return images[0].AssetID
}

func (v mcpFiles) export(t *testing.T, folder string, overwrite bool, items ...map[string]string) ([]mcpExportedFile, *mcpError) {
	t.Helper()
	var out exported
	_, e := v.call(t, "export_images", map[string]any{"items": items, "folder": folder, "overwrite": overwrite}, &out)
	return out.Files, e
}

func item(id, name string) map[string]string {
	return map[string]string{"assetID": id, "fileName": name}
}

func (v mcpFiles) assets(t *testing.T) []Asset {
	t.Helper()
	all, e := List[Asset](v.s.store, "asset")
	if e != nil {
		t.Fatal(e)
	}
	return all
}

func tree(t *testing.T, root string) []string {
	t.Helper()
	out := []string{}
	if e := filepath.WalkDir(root, func(path string, d os.DirEntry, e error) error {
		if e == nil && path != root {
			out = append(out, strings.TrimPrefix(path, root))
		}
		return e
	}); e != nil {
		t.Fatal(e)
	}
	return out
}

func shortPath(t *testing.T, path string) string {
	t.Helper()
	long, e := windows.UTF16PtrFromString(path)
	if e != nil {
		t.Fatal(e)
	}
	buf := make([]uint16, 512)
	n, e := windows.GetShortPathName(long, &buf[0], uint32(len(buf)))
	if e != nil || int(n) >= len(buf) {
		t.Fatal(n, e)
	}
	return windows.UTF16ToString(buf)
}

func TestMCPImportStoresReferences(t *testing.T) {
	v := newMCPFiles(t)
	plain := pngOf(t, 30, 20, red)
	turned := orientedJPEG(t, 40, 20, 6, false)
	images, e := v.importPaths(t,
		writeFile(t, filepath.Join(v.allowed, "正面.png"), plain),
		writeFile(t, filepath.Join(v.allowed, "sub", "phone.jpg"), turned),
		writeFile(t, filepath.Join(v.allowed, "tiny.webp"), tinyWebP(t)))
	if e != nil || len(images) != 3 {
		t.Fatalf("%+v %+v", images, e)
	}
	want := []mcpImportedImage{{Name: "正面.png", Width: 30, Height: 20}, {Name: "phone.jpg", Width: 20, Height: 40}, {Name: "tiny.webp", Width: 1, Height: 1}}
	for i, got := range images {
		if got.Name != want[i].Name || got.Width != want[i].Width || got.Height != want[i].Height {
			t.Errorf("image %d = %+v, want %+v", i, got, want[i])
		}
		var a Asset
		if e := v.s.store.Get("asset", got.AssetID, &a); e != nil {
			t.Fatal(e)
		}
		if a.Kind != "reference" || a.Origin != originMCP || a.Hidden || !assetRecordOK(a) {
			t.Errorf("asset = %+v", a)
		}
	}
	saved, _ := v.s.AssetForExport(images[0].AssetID)
	if b, e := readOwned(v.s.store.Root, saved.Path); e != nil || !bytes.Equal(b, plain) {
		t.Fatal("the stored original differs", e)
	}
	if _, e := v.importPaths(t); e == nil || e.Code != mcpInvalidArgument {
		t.Fatalf("no paths: %+v", e)
	}
	five := slices.Repeat([]string{filepath.Join(v.allowed, "正面.png")}, 5)
	if _, e := v.importPaths(t, five...); e == nil || e.Code != mcpInvalidArgument {
		t.Fatalf("five paths: %+v", e)
	}
}

// Other ways of naming a file that is inside an allowed folder work too.
func TestMCPImportAcceptsOtherNamesOfAnAllowedFile(t *testing.T) {
	v := newMCPFiles(t)
	long := filepath.Join(v.allowed, "a long folder name")
	writeFile(t, filepath.Join(long, "reference picture.png"), pngOf(t, 4, 4, red))
	inner := filepath.Join(v.allowed, "again")
	junction(t, inner, long)
	outsideLink := filepath.Join(v.outside, "in")
	junction(t, outsideLink, long)
	for _, path := range []string{
		filepath.Join(long, "reference picture.png"),
		strings.ToUpper(filepath.Join(long, "reference picture.png")),
		filepath.ToSlash(filepath.Join(long, "reference picture.png")),
		shortPath(t, filepath.Join(long, "reference picture.png")),
		filepath.Join(inner, "reference picture.png"),
		filepath.Join(outsideLink, "reference picture.png"), // the file really is inside
		v.outside + `\..\allowed\again\reference picture.png`,
	} {
		images, e := v.importPaths(t, path)
		if e != nil || !strings.EqualFold(images[0].Name, "reference picture.png") {
			t.Errorf("%s: %+v %+v", path, images, e)
		}
	}
}

func TestMCPImportRefusesWhatIsOutside(t *testing.T) {
	v := newMCPFiles(t)
	data := pngOf(t, 4, 4, red)
	secret := writeFile(t, filepath.Join(v.outside, "a secret picture.png"), data)
	sibling := writeFile(t, filepath.Join(v.base, "allowed2", "a.png"), data) // a sibling that starts the same
	inside := writeFile(t, filepath.Join(v.allowed, "a.png"), data)
	link := filepath.Join(v.allowed, "link")
	junction(t, link, v.outside)
	paths := map[string]string{
		"outside":          secret,
		"missing outside":  filepath.Join(v.outside, "nothing.png"),
		"sibling prefix":   sibling,
		"dot dot":          v.allowed + `\..\outside\a secret picture.png`,
		"junction":         filepath.Join(link, "a secret picture.png"),
		"short name":       shortPath(t, secret),
		"short in a link":  filepath.Join(link, filepath.Base(shortPath(t, secret))),
		"stream":           inside + ":hidden",
		"data stream":      inside + "::$DATA",
		"relative":         `allowed\a.png`,
		"drive relative":   `C:a.png`,
		"rooted":           strings.TrimPrefix(inside, filepath.VolumeName(inside)),
		"network":          `\\server\share\a.png`,
		"device":           `\\?\` + inside,
		"reserved":         filepath.Join(v.allowed, "CON"),
		"reserved ext":     filepath.Join(v.allowed, "com1.png"),
		"trailing dot":     inside + ".",
		"empty":            "",
		"the folder's top": v.base,
	}
	file := filepath.Join(v.allowed, "file-link.png")
	if e := os.Symlink(secret, file); e == nil {
		paths["symbolic link"] = file
		t.Cleanup(func() { _ = os.Remove(file) })
	} else {
		t.Log("symbolic links are not permitted here:", e)
	}
	for name, path := range paths {
		// The good file first: nothing of a refused call is stored.
		if _, e := v.importPaths(t, inside, path); e == nil || e.Code != mcpPathNotAllowed || !strings.Contains(e.Message, "paths[1]") {
			t.Errorf("%s (%s): %+v", name, path, e)
		}
	}
	if n := len(v.assets(t)); n != 0 {
		t.Fatalf("%d assets were stored by refused calls", n)
	}
	if _, e := v.importPaths(t, inside); e != nil {
		t.Fatal(e)
	}
	if e := v.s.RemoveMCPFolder(v.allowed); e != nil {
		t.Fatal(e)
	}
	if _, e := v.importPaths(t, inside); e == nil || e.Code != mcpPathNotAllowed {
		t.Fatalf("after removing the folder: %+v", e)
	}
}

// The data folder stays closed even inside an allowed folder, however it is reached.
func TestMCPNeverTouchesTheDataFolder(t *testing.T) {
	base, e := realPath(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	real, door := filepath.Join(base, "real data"), filepath.Join(base, "door")
	if e = os.Mkdir(real, 0700); e != nil {
		t.Fatal(e)
	}
	// The picture is stored first: some machines refuse to create files through a junction.
	first, e := NewService(real)
	if e != nil {
		t.Fatal(e)
	}
	if e = first.AddMCPFolder(base); e != nil {
		t.Fatal(e)
	}
	id := mcpFiles{s: first, base: base, allowed: base}.add(t, "ref.png", pngOf(t, 4, 4, red))
	first.Dispose()
	junction(t, door, real)
	s, e := NewService(door) // the program knows its data folder by the link's name
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(s.Dispose)
	v := mcpFiles{s: s, base: base, allowed: base}
	a, _ := s.AssetForExport(id)
	other := filepath.Join(base, "other")
	junction(t, other, filepath.Join(real, "references"))
	name := filepath.Base(a.Path)
	for _, folder := range []string{real, door, filepath.Join(real, "references"), filepath.Join(door, "new"), other, filepath.Join(other, "new"), shortPath(t, real)} {
		if _, e := v.export(t, folder, true, item(id, "x.png")); e == nil || e.Code != mcpPathNotAllowed {
			t.Errorf("export to %s: %+v", folder, e)
		}
	}
	for _, path := range []string{filepath.Join(real, "references", name), filepath.Join(door, "references", name), filepath.Join(other, name)} {
		if _, e := v.importPaths(t, path); e == nil || e.Code != mcpPathNotAllowed {
			t.Errorf("import %s: %+v", path, e)
		}
	}
	// Beside the data folder is allowed; a file with its name is not replaced.
	if _, e := v.export(t, base, true, item(id, "x.png")); e != nil {
		t.Fatal(e)
	}
}

func TestMCPDriveRootAllowsItsDrive(t *testing.T) {
	v := newMCPFiles(t)
	drive := filepath.VolumeName(v.base) + `\`
	if e := v.s.AddMCPFolder(drive); e != nil {
		t.Fatal(e)
	}
	path := writeFile(t, filepath.Join(v.outside, "a.png"), pngOf(t, 4, 4, red))
	images, e := v.importPaths(t, path)
	if e != nil {
		t.Fatal(e)
	}
	a, _ := v.s.AssetForExport(images[0].AssetID)
	if _, e := v.importPaths(t, filepath.Join(v.s.store.Root, a.Path)); e == nil || e.Code != mcpPathNotAllowed {
		t.Fatalf("the data folder under a drive root: %+v", e)
	}
}

func TestMCPWithin(t *testing.T) {
	for _, c := range []struct {
		path, root string
		want       bool
	}{
		{`D:\a`, `D:\a`, true}, {`D:\A\b`, `d:\a`, true}, {`D:\ab`, `D:\a`, false}, {`D:\`, `D:\a`, false},
		{`D:\x\y`, `D:\`, true}, {`D:\`, `D:\`, true}, {`E:\x`, `D:\`, false}, {`D:\图\甲`, `D:\图`, true},
		{`D:\k`, "D:\\\u212a", false}, {`D:\a`, ``, false}, {``, `D:\a`, false},
	} {
		if got := mcpWithin(c.path, c.root); got != c.want {
			t.Errorf("mcpWithin(%q, %q) = %v", c.path, c.root, got)
		}
	}
}

// An allowed folder that was later replaced by a junction allows nothing new.
func TestMCPReplacedFolderDoesNotWidenAccess(t *testing.T) {
	v := newMCPFiles(t)
	data := pngOf(t, 4, 4, red)
	id := v.add(t, "a.png", data)
	writeFile(t, filepath.Join(v.outside, "a.png"), data)
	if e := os.RemoveAll(v.allowed); e != nil {
		t.Fatal(e)
	}
	junction(t, v.allowed, v.outside)
	for _, path := range []string{filepath.Join(v.allowed, "a.png"), filepath.Join(v.outside, "a.png")} {
		if _, e := v.importPaths(t, path); e == nil || e.Code != mcpPathNotAllowed {
			t.Errorf("import %s: %+v", path, e)
		}
	}
	for _, folder := range []string{v.allowed, filepath.Join(v.allowed, "new"), v.outside} {
		if _, e := v.export(t, folder, false, item(id, "b.png")); e == nil || e.Code != mcpPathNotAllowed {
			t.Errorf("export %s: %+v", folder, e)
		}
	}
	if got := tree(t, v.outside); len(got) != 1 {
		t.Fatal("written outside:", got)
	}
}

// The path changes between the first check and the use of it.
func TestMCPPathsAreCheckedAgainWhenUsed(t *testing.T) {
	v := newMCPFiles(t)
	t.Cleanup(func() { mcpBeforeOpen, mcpBeforeCreate = nil, nil })
	data := pngOf(t, 4, 4, red)
	id := v.add(t, "a.png", data)
	writeFile(t, filepath.Join(v.outside, "a.png"), data)
	swap := func(dir string) {
		if e := os.RemoveAll(dir); e != nil {
			t.Fatal(e)
		}
		junction(t, dir, v.outside)
	}

	in := filepath.Join(v.allowed, "in")
	writeFile(t, filepath.Join(in, "a.png"), data)
	mcpBeforeOpen = func(string) { swap(in) }
	if _, e := v.importPaths(t, filepath.Join(in, "a.png")); e == nil || e.Code != mcpPathNotAllowed {
		t.Fatalf("import through a swapped folder: %+v", e)
	}
	mcpBeforeOpen = nil

	out := filepath.Join(v.allowed, "out")
	if e := os.Mkdir(out, 0700); e != nil {
		t.Fatal(e)
	}
	mcpBeforeCreate = func(string) { swap(out) }
	if _, e := v.export(t, out, true, item(id, "b.png")); e == nil || e.Code != mcpPathNotAllowed {
		t.Fatalf("export into a swapped folder: %+v", e)
	}
	mcpBeforeCreate = nil
	if got := tree(t, v.outside); len(got) != 1 {
		t.Fatal("written outside:", got)
	}
}

func TestMCPImportRefusesUnsupportedImages(t *testing.T) {
	v := newMCPFiles(t)
	good := writeFile(t, filepath.Join(v.allowed, "good.png"), pngOf(t, 4, 4, red))
	whole := pngOf(t, 64, 64, red)
	big := filepath.Join(v.allowed, "big.png")
	writeFile(t, big, whole)
	if e := os.Truncate(big, MaxImageBytes+1); e != nil {
		t.Fatal(e)
	}
	for _, path := range []string{
		writeFile(t, filepath.Join(v.allowed, "a.gif"), []byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;")),
		writeFile(t, filepath.Join(v.allowed, "text.png"), []byte("not an image")),
		writeFile(t, filepath.Join(v.allowed, "cut.png"), whole[:len(whole)/2]),
		big,
	} {
		if _, e := v.importPaths(t, good, path); e == nil || e.Code != mcpUnsupportedImage || !strings.Contains(e.Message, path) {
			t.Errorf("%s: %+v", path, e)
		}
	}
	for _, path := range []string{filepath.Join(v.allowed, "nothing.png"), v.allowed} {
		if _, e := v.importPaths(t, good, path); e == nil || e.Code != mcpInvalidArgument || !strings.Contains(e.Message, "paths[1]") {
			t.Errorf("%s: %+v", path, e)
		}
	}
	if n := len(v.assets(t)); n != 0 {
		t.Fatalf("%d assets stored", n)
	}
}

func TestMCPImportReusesTheSamePicture(t *testing.T) {
	v := newMCPFiles(t)
	data := pngOf(t, 4, 4, red)
	a := writeFile(t, filepath.Join(v.allowed, "a.png"), data)
	b := writeFile(t, filepath.Join(v.allowed, "b.png"), data)
	images, e := v.importPaths(t, a, b)
	if e != nil || images[0].AssetID != images[1].AssetID || len(v.assets(t)) != 1 || images[1].Name != "a.png" {
		t.Fatalf("%+v %+v", images, e)
	}
	first := images[0].AssetID
	next := func(why string) string {
		t.Helper()
		images, e := v.importPaths(t, b)
		if e != nil {
			t.Fatal(why, e)
		}
		return images[0].AssetID
	}
	if next("again") != first {
		t.Fatal("imported twice")
	}
	if e := v.s.UpdateAsset(first, "", true); e != nil {
		t.Fatal(e)
	}
	second := next("removed from the library")
	if second == first {
		t.Fatal("a removed asset was reused")
	}
	stored, _ := v.s.AssetForExport(second)
	if e := os.Truncate(filepath.Join(v.s.store.Root, stored.Path), 3); e != nil {
		t.Fatal(e)
	}
	third := next("damaged file")
	if third == second {
		t.Fatal("a damaged asset was reused")
	}
	stored, _ = v.s.AssetForExport(third)
	if e := os.Remove(filepath.Join(v.s.store.Root, stored.Path)); e != nil {
		t.Fatal(e)
	}
	fourth := next("missing file")
	if fourth == third {
		t.Fatal("a missing asset was reused")
	}
	if e := v.s.store.Delete("asset", fourth); e != nil {
		t.Fatal(e)
	}
	if next("deleted asset") == fourth {
		t.Fatal("a deleted asset was reused")
	}
}

// view runs view_image and returns the decoded picture.
func (v mcpFiles) view(t *testing.T, id string, edge int) (image.Image, string, int) {
	t.Helper()
	args := map[string]any{"assetID": id}
	if edge != 0 {
		args["maxEdge"] = edge
	}
	var out struct {
		AssetID       string
		Width, Height int
	}
	reply, e := v.call(t, "view_image", args, &out)
	if e != nil {
		t.Fatal(e)
	}
	if out.AssetID != id || out.Width < 1 || len(reply.content) != 1 {
		t.Fatalf("%+v, %d blocks", out, len(reply.content))
	}
	block := reply.content[0].(map[string]any)
	data, e2 := base64.StdEncoding.DecodeString(block["data"].(string))
	if e2 != nil || block["type"] != "image" {
		t.Fatal(block["type"], e2)
	}
	img, format, e2 := image.Decode(bytes.NewReader(data))
	if e2 != nil || "image/"+format != block["mimeType"] {
		t.Fatal(format, block["mimeType"], e2)
	}
	return img, format, len(data)
}

func TestMCPViewImageScalesAndTurns(t *testing.T) {
	v := newMCPFiles(t)
	wide := v.add(t, "wide.png", pngOf(t, 2000, 1000, red))
	small := v.add(t, "small.png", pngOf(t, 300, 100, red))
	turned := v.add(t, "turned.jpg", orientedJPEG(t, 400, 200, 6, false))
	for _, c := range []struct {
		id         string
		edge, w, h int
	}{{wide, 0, 1024, 512}, {wide, 1568, 1568, 784}, {wide, 256, 256, 128}, {small, 0, 300, 100}, {small, 1568, 300, 100}, {turned, 0, 200, 400}, {turned, 256, 128, 256}} {
		img, format, _ := v.view(t, c.id, c.edge)
		if img.Bounds().Dx() != c.w || img.Bounds().Dy() != c.h || format != "jpeg" {
			t.Errorf("maxEdge %d: %s %v, want %dx%d", c.edge, format, img.Bounds(), c.w, c.h)
		}
	}
	img, _, _ := v.view(t, turned, 0)
	isColor(t, img, 100, 50, "red") // turned clockwise: the left half is on top
	isColor(t, img, 100, 350, "blue")
	var size struct{ Width, Height int }
	if _, e := v.call(t, "view_image", map[string]any{"assetID": turned}, &size); e != nil || size.Width != 200 || size.Height != 400 {
		t.Fatalf("original size %+v %+v", size, e)
	}
	for _, edge := range []int{255, 1569, -1} {
		if _, e := v.call(t, "view_image", map[string]any{"assetID": wide, "maxEdge": edge}, nil); e == nil || e.Code != mcpInvalidArgument {
			t.Errorf("maxEdge %d: %+v", edge, e)
		}
	}
	for _, id := range []string{"nothing", `..\app.db`} {
		if _, e := v.call(t, "view_image", map[string]any{"assetID": id}, nil); e == nil || e.Code != mcpNotFound {
			t.Errorf("asset %q: %+v", id, e)
		}
	}
	// A record that points elsewhere in the data folder is not read.
	if e := v.s.store.Put("asset", "crafted", Asset{ID: "crafted", Path: "app.db"}); e != nil {
		t.Fatal(e)
	}
	if _, e := v.call(t, "view_image", map[string]any{"assetID": "crafted"}, nil); e == nil || e.Code != mcpUnsupportedImage {
		t.Errorf("crafted record: %+v", e)
	}
}

func TestMCPViewImagePNGOnlyWhenTransparentAndAboutOneMegabyte(t *testing.T) {
	v := newMCPFiles(t)
	solid := v.add(t, "solid.png", pngOf(t, 40, 40, red)) // NRGBA on disk, nothing transparent
	if _, format, _ := v.view(t, solid, 0); format != "jpeg" {
		t.Fatal("opaque picture as", format)
	}
	holed := image.NewNRGBA(image.Rect(0, 0, 40, 40))
	for i := range holed.Pix {
		holed.Pix[i] = 255
	}
	holed.SetNRGBA(10, 10, color.NRGBA{255, 255, 255, 0})
	var b bytes.Buffer
	png.Encode(&b, holed)
	img, format, _ := v.view(t, v.add(t, "holed.png", b.Bytes()), 0)
	if _, _, _, a := img.At(10, 10).RGBA(); format != "png" || a != 0 {
		t.Fatal("transparency lost:", format, a)
	}
	random := rand.New(rand.NewSource(1))
	for _, transparent := range []bool{false, true} {
		noise := image.NewNRGBA(image.Rect(0, 0, 1600, 1600))
		random.Read(noise.Pix)
		if !transparent {
			for i := 3; i < len(noise.Pix); i += 4 {
				noise.Pix[i] = 255
			}
		}
		b.Reset()
		png.Encode(&b, noise)
		img, format, size := v.view(t, v.add(t, "noise.png", b.Bytes()), 1568)
		t.Log(format, img.Bounds(), size)
		if size > mcpViewBytes || (format == "png") != transparent || img.Bounds().Dx() < 256 {
			t.Fatal("transparent", transparent, format, img.Bounds(), size)
		}
	}
}

func TestMCPExportWritesOriginals(t *testing.T) {
	v := newMCPFiles(t)
	pngData, jpgData := pngOf(t, 30, 20, red), orientedJPEG(t, 40, 20, 6, false)
	p, j, w := v.add(t, "正面.png", pngData), v.add(t, "phone.jpg", jpgData), v.add(t, "tiny.webp", tinyWebP(t))
	folder := filepath.Join(v.allowed, "导出", "一")
	files, e := v.export(t, folder, false, item(p, ""), item(j, "角色 v1.2"), item(w, "w.PNG"), item(j, "b.JPEG"), item(p, "c.txt"), item(p, "d.jpg"))
	if e != nil {
		t.Fatal(e)
	}
	want := []struct {
		name string
		data []byte
		w, h int
	}{{"正面.png", pngData, 30, 20}, {"角色 v1.2.jpg", jpgData, 20, 40}, {"w.webp", tinyWebP(t), 1, 1}, {"b.JPEG", jpgData, 20, 40}, {"c.txt.png", pngData, 30, 20}, {"d.png", pngData, 30, 20}}
	if len(files) != len(want) {
		t.Fatal(files)
	}
	for i, f := range files {
		c := want[i]
		if f.Path != filepath.Join(folder, c.name) || f.Width != c.w || f.Height != c.h || f.Bytes != len(c.data) {
			t.Errorf("file %d = %+v, want %+v", i, f, c.name)
		}
		if b, e := os.ReadFile(f.Path); e != nil || !bytes.Equal(b, c.data) {
			t.Error(c.name, "differs from the original", e)
		}
	}
	if got := tree(t, folder); len(got) != len(want) {
		t.Fatal("left behind:", got)
	}
}

func TestMCPExportIsAllOrNothing(t *testing.T) {
	v := newMCPFiles(t)
	data := pngOf(t, 4, 4, red)
	id := v.add(t, "ref.png", data)
	folder := filepath.Join(v.allowed, "out")
	taken := writeFile(t, filepath.Join(folder, "Taken.png"), []byte("old"))
	also := writeFile(t, filepath.Join(folder, "also.png"), []byte("old"))
	_, e := v.export(t, folder, false, item(id, "new.png"), item(id, "taken.png"), item(id, "also"))
	if e == nil || e.Code != mcpFileExists {
		t.Fatalf("%+v", e)
	}
	listed := e.Details.(map[string]any)["files"].([]string)
	if len(listed) != 2 || !strings.EqualFold(listed[0], taken) || listed[1] != also {
		t.Fatal(listed)
	}
	if got := tree(t, folder); len(got) != 2 {
		t.Fatal("written despite the refusal:", got)
	}
	if _, e = v.export(t, folder, true, item(id, "new.png"), item(id, "taken.png")); e != nil {
		t.Fatal(e)
	}
	if b, _ := os.ReadFile(taken); !bytes.Equal(b, data) {
		t.Fatal("not overwritten")
	}
	if e := os.Remove(filepath.Join(folder, "new.png")); e != nil {
		t.Fatal(e)
	}
	// A directory or a link at a target is refused, overwrite or not, before anything is written.
	if e := os.Mkdir(filepath.Join(folder, "dir.png"), 0700); e != nil {
		t.Fatal(e)
	}
	junction(t, filepath.Join(folder, "jump.png"), v.outside)
	victim := writeFile(t, filepath.Join(v.outside, "victim.png"), []byte("keep"))
	targets := map[string]string{"dir.png": mcpInvalidArgument, "jump.png": mcpPathNotAllowed}
	if e := os.Symlink(victim, filepath.Join(folder, "sym.png")); e == nil {
		targets["sym.png"] = mcpPathNotAllowed
	} else {
		t.Log("symbolic links are not permitted here:", e)
	}
	before := tree(t, folder)
	for name, code := range targets {
		for _, overwrite := range []bool{false, true} {
			if _, e := v.export(t, folder, overwrite, item(id, "new.png"), item(id, name)); e == nil || e.Code != code || !strings.Contains(e.Message, "items[1]") {
				t.Errorf("%s overwrite %v: %+v", name, overwrite, e)
			}
		}
	}
	if got := tree(t, folder); !slices.Equal(got, before) {
		t.Fatal("changed:", got)
	}
	if b, _ := os.ReadFile(victim); string(b) != "keep" {
		t.Fatal("wrote through a link")
	}
}

// renameNew is what keeps a file that appears after the check.
func TestMCPRenameNewDoesNotReplace(t *testing.T) {
	dir := t.TempDir()
	path := writeFile(t, filepath.Join(dir, "a.png"), []byte("old"))
	if e := writeThenRename(path, []byte("new"), renameNew); !os.IsExist(e) {
		t.Fatal(e)
	}
	if b, _ := os.ReadFile(path); string(b) != "old" || len(tree(t, dir)) != 1 {
		t.Fatal(string(b), tree(t, dir))
	}
}

func TestMCPExportChecksNamesAndFolder(t *testing.T) {
	v := newMCPFiles(t)
	id := v.add(t, "ref.png", pngOf(t, 4, 4, red))
	folder := filepath.Join(v.allowed, "out")
	for _, name := range []string{`a\b.png`, "a/b.png", "..", ".", "a<b", "a>b", "a:b", `a"b`, "a|b", "a?b", "a*b", "a\x00b", "a\tb", "a\x7fb", "a.", "a ", "a.png.",
		"CON", "con.png", "PRN.jpg", "aux", "NUL.tar.gz", "COM1.png", "com¹", "LPT9.png", "lpt³.txt", "CONIN$", "conout$.png", "nul .png", strings.Repeat("长", 256), strings.Repeat("a", 253)} {
		_, e := v.export(t, folder, false, item(id, "fine.png"), item(id, name))
		if e == nil || e.Code != mcpInvalidArgument || !strings.Contains(e.Message, "items[1].fileName") {
			t.Errorf("name %q: %+v", name, e)
		}
	}
	for _, pair := range [][2]string{{"a.png", "A.PNG"}, {"a", "a.png"}, {"a.jpg", "a.png"}} {
		if _, e := v.export(t, folder, true, item(id, pair[0]), item(id, pair[1])); e == nil || e.Code != mcpInvalidArgument {
			t.Errorf("same target %v: %+v", pair, e)
		}
	}
	link := filepath.Join(v.allowed, "link")
	junction(t, link, v.outside)
	dangling := filepath.Join(v.allowed, "dangling")
	junction(t, dangling, filepath.Join(v.base, "gone"))
	for _, bad := range []string{v.outside, filepath.Join(v.outside, "new"), v.allowed + `\..\outside`, v.base + `\allowed2`, v.base,
		link, filepath.Join(link, "new", "deeper"), shortPath(t, v.outside), folder + ":stream", `\\server\share`, `out`, filepath.Join(v.allowed, "NUL"),
		filepath.Join(v.allowed, "x. "), v.allowed + `\.. \outside`, dangling, filepath.Join(dangling, "new")} {
		if _, e := v.export(t, bad, false, item(id, "a.png")); e == nil || e.Code != mcpPathNotAllowed {
			t.Errorf("folder %q: %+v", bad, e)
		}
	}
	file := writeFile(t, filepath.Join(v.allowed, "plain"), []byte("x"))
	for _, bad := range []string{file, filepath.Join(file, "sub")} {
		if _, e := v.export(t, bad, false, item(id, "a.png")); e == nil || e.Code != mcpInvalidArgument && e.Code != mcpPathNotAllowed {
			t.Errorf("folder %q: %+v", bad, e)
		}
	}
	if got := tree(t, v.outside); len(got) != 0 {
		t.Fatal("written outside:", got)
	}
	if _, e := os.Stat(folder); e == nil {
		t.Fatal("a refused call made the folder")
	}
	if _, e := v.export(t, folder, false, item(id, "a.png"), item("nothing", "b.png")); e == nil || e.Code != mcpNotFound || !strings.Contains(e.Message, "items[1].assetID") {
		t.Fatalf("%+v", e)
	}
	for _, n := range []int{0, 21} {
		if _, e := v.export(t, folder, false, slices.Repeat([]map[string]string{item(id, "")}, n)...); e == nil || e.Code != mcpInvalidArgument {
			t.Errorf("%d items: %+v", n, e)
		}
	}
}

func TestMCPDefaultExportName(t *testing.T) {
	long := strings.Repeat("a", 260)
	for name, want := range map[string]string{
		"正面.png": "正面", "v1.2": "v1.2", "a:b?.jpg": "a_b_", "x. .png": "x", "CON.png": "id", "": "id", ".png": "id", long: "id",
	} {
		if got := mcpDefaultName(Asset{ID: "id", Name: name}); got != want {
			t.Errorf("%q → %q, want %q", name, got, want)
		}
	}
}

// hooks clears the test hooks when the test ends.
func hooks(t *testing.T) {
	t.Cleanup(func() { mcpBeforeOpen, mcpBeforeCreate, mcpBeforeWrite, mcpBeforePlace = nil, nil, nil, nil })
}

func contentOf(t *testing.T, path string) string {
	t.Helper()
	b, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	return string(b)
}

// The export folder cannot be swapped for a junction while it is written, so the
// undo of a failed call cannot remove a file somewhere else.
func TestMCPExportHoldsItsFolder(t *testing.T) {
	v := newMCPFiles(t)
	hooks(t)
	id := v.add(t, "ref.png", pngOf(t, 4, 4, red))
	parent := filepath.Join(v.allowed, "p")
	out := filepath.Join(parent, "out")
	victims := []string{writeFile(t, filepath.Join(v.outside, "1.png"), []byte("unrelated")), writeFile(t, filepath.Join(v.outside, "2.png"), []byte("unrelated"))}
	var folderMoved, parentMoved bool
	mcpBeforePlace = func(path string) {
		if filepath.Base(path) != "2.png" {
			return
		}
		if folderMoved = os.Rename(out, out+" moved") == nil; folderMoved {
			junction(t, out, v.outside)
		} else if parentMoved = os.Rename(parent, parent+" moved") == nil; !parentMoved {
			writeFile(t, path, []byte("mine")) // the call fails and takes its first file back
		}
	}
	_, e := v.export(t, out, false, item(id, "1.png"), item(id, "2.png"))
	if folderMoved || parentMoved {
		t.Error("the folder in use was renamed", folderMoved, parentMoved)
	}
	if e == nil || e.Code != mcpFileExists {
		t.Errorf("%+v", e)
	}
	for _, victim := range victims {
		if b, e := os.ReadFile(victim); e != nil || string(b) != "unrelated" {
			t.Error("a file outside the allowed folders was touched", victim, e)
		}
	}
	if !folderMoved && !parentMoved {
		if got := tree(t, out); len(got) != 1 {
			t.Error("left in the folder:", got)
		}
		// The folders are free again afterwards.
		if e := os.Rename(parent, parent+" after"); e != nil {
			t.Error("still held:", e)
		}
	}
}

// A parent swapped before the folder is made gets no new folders outside.
func TestMCPExportMakesNoFolderOutside(t *testing.T) {
	v := newMCPFiles(t)
	hooks(t)
	id := v.add(t, "ref.png", pngOf(t, 4, 4, red))
	parent := filepath.Join(v.allowed, "p")
	if e := os.Mkdir(parent, 0700); e != nil {
		t.Fatal(e)
	}
	mcpBeforeCreate = func(string) {
		if e := os.Remove(parent); e != nil {
			t.Fatal(e)
		}
		junction(t, parent, v.outside)
	}
	if _, e := v.export(t, filepath.Join(parent, "a", "b"), false, item(id, "x.png")); e == nil || e.Code != mcpPathNotAllowed {
		t.Fatalf("%+v", e)
	}
	if got := tree(t, v.outside); len(got) != 0 {
		t.Fatal("made outside:", got)
	}
}

// setJunction turns an existing empty folder into a junction, which needs no rename.
func setJunction(t *testing.T, dir, target string) {
	t.Helper()
	name, e := windows.UTF16PtrFromString(dir)
	if e != nil {
		t.Fatal(e)
	}
	h, e := windows.CreateFile(name, windows.GENERIC_WRITE, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if e != nil {
		t.Fatal(e)
	}
	defer windows.CloseHandle(h)
	to, e := windows.UTF16FromString(`\??\` + target)
	if e != nil {
		t.Fatal(e)
	}
	n := uint16(2 * (len(to) - 1))
	// REPARSE_DATA_BUFFER of a mount point: tag, length, four offsets and the two names.
	buf := []uint16{0x0003, 0xA000, 8 + n + 4, 0, 0, n, n + 2, 0}
	buf = append(append(buf, to...), 0)
	var done uint32
	if e = windows.DeviceIoControl(h, windows.FSCTL_SET_REPARSE_POINT, (*byte)(unsafe.Pointer(&buf[0])), uint32(2*len(buf)), nil, 0, &done, nil); e != nil {
		t.Fatal(e)
	}
}

func TestMCPExportIntoAFolderTurnedIntoAJunction(t *testing.T) {
	v := newMCPFiles(t)
	hooks(t)
	id := v.add(t, "ref.png", pngOf(t, 4, 4, red))
	out := filepath.Join(v.allowed, "out")
	if e := os.Mkdir(out, 0700); e != nil {
		t.Fatal(e)
	}
	done := false
	mcpBeforeWrite = func(string) {
		if !done {
			done = true
			setJunction(t, out, v.outside)
			t.Cleanup(func() { _ = os.Remove(out) })
			if real, e := realPath(out); e != nil || real != v.outside {
				t.Fatal("no junction", real, e)
			}
		}
	}
	if _, e := v.export(t, out, false, item(id, "x.png")); e == nil || e.Code != mcpPathNotAllowed {
		t.Fatalf("%+v", e)
	}
	if got := tree(t, v.outside); len(got) != 0 {
		t.Fatal("written outside:", got)
	}
}

// A replacement that fails part way puts the replaced files back.
func TestMCPExportOverwriteIsAllOrNothing(t *testing.T) {
	v := newMCPFiles(t)
	data := pngOf(t, 4, 4, red)
	id := v.add(t, "ref.png", data)
	folder := filepath.Join(v.allowed, "out")
	a := writeFile(t, filepath.Join(folder, "a.png"), []byte("old a"))
	b := writeFile(t, filepath.Join(folder, "b.png"), []byte("old b"))
	items := []map[string]string{item(id, "a.png"), item(id, "new.png"), item(id, "b.png")}
	check := func(why string, e *mcpError, code string) {
		t.Helper()
		if e == nil || e.Code != code {
			t.Errorf("%s: %+v", why, e)
		}
		if contentOf(t, a) != "old a" || contentOf(t, b) != "old b" {
			t.Errorf("%s: an old file changed", why)
		}
		if got := tree(t, folder); len(got) != 2 {
			t.Errorf("%s: left %v", why, got)
		}
	}
	open, e := os.Open(b) // as a viewer that does not share deleting
	if e != nil {
		t.Fatal(e)
	}
	_, failed := v.export(t, folder, true, items...)
	open.Close()
	check("open elsewhere", failed, mcpInternal)

	if e = os.Chmod(b, 0400); e != nil {
		t.Fatal(e)
	}
	_, failed = v.export(t, folder, true, items...)
	check("read-only", failed, mcpInvalidArgument)
	if e = os.Chmod(b, 0600); e != nil {
		t.Fatal(e)
	}

	files, failed := v.export(t, folder, true, items...)
	if failed != nil || len(files) != 3 || contentOf(t, a) != string(data) || contentOf(t, b) != string(data) || len(tree(t, folder)) != 3 {
		t.Fatal(files, failed, tree(t, folder))
	}
}

// What cannot be put back is listed, with the place of the old file.
func TestMCPExportListsWhatItCouldNotPutBack(t *testing.T) {
	v := newMCPFiles(t)
	hooks(t)
	id := v.add(t, "ref.png", pngOf(t, 4, 4, red))
	folder := filepath.Join(v.allowed, "out")
	a := writeFile(t, filepath.Join(folder, "a.png"), []byte("old a"))
	var held *os.File
	mcpBeforePlace = func(path string) {
		if filepath.Base(path) != "b.png" {
			return
		}
		var e error
		if held, e = os.Open(a); e != nil { // a is new by now and cannot be renamed
			t.Fatal(e)
		}
		writeFile(t, path, []byte("someone else's")) // so b fails
	}
	_, failed := v.export(t, folder, true, item(id, "a.png"), item(id, "b.png"))
	held.Close()
	if failed == nil || failed.Code != mcpInternal || failed.Details == nil {
		t.Fatalf("%+v", failed)
	}
	changed := failed.Details.(map[string]any)["changed"].([]map[string]string)
	if len(changed) != 1 || changed[0]["path"] != a || contentOf(t, changed[0]["oldFileAt"]) != "old a" || !strings.HasSuffix(changed[0]["oldFileAt"], "-a.png") {
		t.Fatal(changed)
	}
	if got := tree(t, folder); len(got) != 3 {
		t.Fatal("left:", got)
	}
}

// The name an old file has meanwhile fits whatever its own length is.
func TestMCPExportOverwritesAVeryLongName(t *testing.T) {
	v := newMCPFiles(t)
	data := pngOf(t, 4, 4, red)
	id := v.add(t, "ref.png", data)
	name := strings.Repeat("长", maxMCPNameUnits-len(".png")) + ".png"
	path := writeFile(t, filepath.Join(v.allowed, name), []byte("old"))
	if _, e := v.export(t, v.allowed, true, item(id, name)); e != nil {
		t.Fatal(e)
	}
	if contentOf(t, path) != string(data) {
		t.Fatal("not overwritten")
	}
}

// A file that appears where an old one was moved aside is neither replaced nor
// called "already there".
func TestMCPExportOverwriteKeepsWhatAppears(t *testing.T) {
	v := newMCPFiles(t)
	hooks(t)
	id := v.add(t, "ref.png", pngOf(t, 4, 4, red))
	folder := filepath.Join(v.allowed, "out")
	a := writeFile(t, filepath.Join(folder, "a.png"), []byte("old a"))
	mcpBeforePlace = func(path string) { writeFile(t, path, []byte("someone else's")) }
	_, failed := v.export(t, folder, true, item(id, "a.png"))
	if failed == nil || failed.Code != mcpInternal || failed.Details == nil {
		t.Fatalf("%+v", failed)
	}
	changed := failed.Details.(map[string]any)["changed"].([]map[string]string)
	if contentOf(t, a) != "someone else's" || len(changed) != 1 || contentOf(t, changed[0]["oldFileAt"]) != "old a" {
		t.Fatal(changed, contentOf(t, a))
	}
}

// filesIn lists the files under the data folder's image folders.
func filesIn(t *testing.T, s *Service) []string {
	t.Helper()
	out := []string{}
	for _, dir := range []string{"references", "images", "thumbnails"} {
		for _, f := range tree(t, filepath.Join(s.store.Root, dir)) {
			out = append(out, dir+f)
		}
	}
	return out
}

func TestMCPImportStoresAllOrNothing(t *testing.T) {
	v := newMCPFiles(t)
	a := writeFile(t, filepath.Join(v.allowed, "a.png"), pngOf(t, 4, 4, red))
	b := writeFile(t, filepath.Join(v.allowed, "b.png"), pngOf(t, 5, 5, red))
	if _, e := v.s.store.db.Exec(`CREATE TRIGGER refuse_b BEFORE INSERT ON objects WHEN new.kind='asset' AND json_extract(new.body,'$.name')='b.png' BEGIN SELECT RAISE(ABORT,'refused by the test'); END`); e != nil {
		t.Fatal(e)
	}
	_, failed := v.importPaths(t, a, b)
	if failed == nil || failed.Code != mcpInternal || strings.Contains(failed.Message, "refused by the test") || strings.Contains(failed.Message, "constraint") {
		t.Fatalf("%+v", failed)
	}
	records, e := List[mcpImport](v.s.store, mcpImportKind)
	if e != nil || len(records) != 0 || len(v.assets(t)) != 0 {
		t.Fatal("stored:", records, v.assets(t), e)
	}
	if got := filesIn(t, v.s); len(got) != 0 {
		t.Fatal("left behind:", got)
	}
	logs, e := v.s.ListLogs("error", "mcp", "refused by the test", 0, 10)
	if e != nil || logs.Total != 1 {
		t.Fatal("not in the log", logs, e)
	}
}

// No answer carries an error of the system or the database, or a path in the data folder.
func TestMCPFileErrorsSayNothingAboutTheInside(t *testing.T) {
	v := newMCPFiles(t)
	refused := func(name string, args any) {
		t.Helper()
		_, e := v.call(t, name, args, nil)
		if e == nil || e.Code != mcpInternal {
			t.Fatalf("%s: %+v", name, e)
		}
		for _, inside := range []string{v.s.store.Root, ".partial", "unexpected end", "sql"} {
			if strings.Contains(e.Message, inside) {
				t.Errorf("%s answers %q", name, e.Message)
			}
		}
	}
	path := writeFile(t, filepath.Join(v.allowed, "a.png"), pngOf(t, 4, 4, red))
	references := filepath.Join(v.s.store.Root, "references")
	if e := os.Remove(references); e != nil {
		t.Fatal(e)
	}
	writeFile(t, references, []byte("in the way"))
	refused("import_references", map[string]any{"paths": []string{path}})
	if _, e := v.s.store.db.Exec(`INSERT INTO objects(kind,id,body,created) VALUES('asset','broken','{','')`); e != nil {
		t.Fatal(e)
	}
	refused("view_image", map[string]any{"assetID": "broken"})
	refused("export_images", map[string]any{"folder": v.allowed, "items": []any{item("broken", "a")}})
	if logs, e := v.s.ListLogs("error", "mcp", "", 0, 10); e != nil || logs.Total != 3 {
		t.Fatal("not in the log", logs, e)
	}
}

// A short name of an existing file is that file, not a second target.
func TestMCPExportRefusesAnotherNameOfAFile(t *testing.T) {
	v := newMCPFiles(t)
	id := v.add(t, "ref.png", pngOf(t, 4, 4, red))
	folder := filepath.Join(v.allowed, "out")
	long := writeFile(t, filepath.Join(folder, "a long file name.png"), []byte("old"))
	short := filepath.Base(shortPath(t, long))
	if strings.EqualFold(short, filepath.Base(long)) {
		t.Skip("this volume makes no short names")
	}
	for _, items := range [][]map[string]string{{item(id, filepath.Base(long)), item(id, short)}, {item(id, short)}} {
		_, e := v.export(t, folder, true, items...)
		if e == nil || e.Code != mcpInvalidArgument || !strings.Contains(e.Message, short) {
			t.Errorf("%v: %+v", items, e)
		}
		if contentOf(t, long) != "old" || len(tree(t, folder)) != 1 {
			t.Fatal("changed", tree(t, folder))
		}
	}
	// The short name appears only when the first file is written.
	if e := os.Remove(long); e != nil {
		t.Fatal(e)
	}
	if _, e := v.export(t, folder, true, item(id, filepath.Base(long)), item(id, short)); e == nil || e.Code != mcpInvalidArgument {
		t.Errorf("new files: %+v", e)
	}
	if got := tree(t, folder); len(got) != 0 {
		t.Fatal("left:", got)
	}
}

func TestMCPFileArgumentsThatAreMissing(t *testing.T) {
	v := newMCPFiles(t)
	id := v.add(t, "ref.png", pngOf(t, 4, 4, red))
	for _, c := range []struct {
		tool, argument string
		args           any
	}{
		{"view_image", "assetID", map[string]any{}},
		{"view_image", "assetID", map[string]any{"assetID": ""}},
		{"export_images", "folder", map[string]any{"items": []any{item(id, "")}}},
		{"export_images", "items[0].assetID", map[string]any{"folder": v.allowed, "items": []any{map[string]string{}}}},
	} {
		if _, e := v.call(t, c.tool, c.args, nil); e == nil || e.Code != mcpInvalidArgument || !strings.Contains(e.Message, c.argument) {
			t.Errorf("%s without %s: %+v", c.tool, c.argument, e)
		}
	}
	// An extension alone is no file name.
	for _, name := range []string{".png", ".JPG", "..webp"} {
		if _, e := v.export(t, v.allowed, false, item(id, name)); e == nil || e.Code != mcpInvalidArgument || !strings.Contains(e.Message, "items[0].fileName") {
			t.Errorf("name %q: %+v", name, e)
		}
	}
}

// A restore leaves copies of the data folder beside it (backup.go).
func TestMCPNeverTouchesTheCopiesOfARestore(t *testing.T) {
	base, e := realPath(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	s, e := NewService(filepath.Join(base, "data"))
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(s.Dispose)
	if e = s.AddMCPFolder(base); e != nil {
		t.Fatal(e)
	}
	v := mcpFiles{s: s, base: base, allowed: base}
	data := pngOf(t, 4, 4, red)
	id := v.add(t, "ref.png", data)
	for _, name := range []string{"Data.before-restore-20261223-101500-a1b2c3", ".restore-123456789"} {
		path := writeFile(t, filepath.Join(base, name, "references", "x.png"), data)
		if _, e := v.importPaths(t, path); e == nil || e.Code != mcpPathNotAllowed {
			t.Errorf("import %s: %+v", path, e)
		}
		for _, folder := range []string{filepath.Join(base, name), filepath.Join(base, name, "new")} {
			if _, e := v.export(t, folder, false, item(id, "y.png")); e == nil || e.Code != mcpPathNotAllowed {
				t.Errorf("export %s: %+v", folder, e)
			}
		}
	}
	for _, name := range []string{"data.before-restore", "data2.before-restore-1", "restore-1"} {
		if _, e := v.export(t, filepath.Join(base, name), false, item(id, "y.png")); e != nil {
			t.Errorf("export %s: %+v", name, e)
		}
	}
}

// A change of the data folder does not wait for an export to finish writing.
func TestMCPExportDoesNotHoldUpAFolderChange(t *testing.T) {
	v := newMCPFiles(t)
	hooks(t)
	id := v.add(t, "ref.png", pngOf(t, 4, 4, red))
	folder := filepath.Join(v.allowed, "out")
	swapped := make(chan struct{})
	waited := false
	mcpBeforeWrite = func(path string) {
		if filepath.Base(path) != "1.png" {
			return
		}
		go func() {
			v.s.media.lockForSwap()()
			close(swapped)
		}()
		select {
		case <-swapped:
		case <-time.After(2 * time.Second):
			waited = true
		}
	}
	_, e := v.export(t, folder, false, item(id, "1.png"), item(id, "2.png"))
	<-swapped
	if waited {
		t.Fatal("the change waited for the export")
	}
	// The second original would be read from the new folder: the call gives up and may be repeated.
	if e == nil || e.Code != mcpInternal || !e.Retryable {
		t.Fatalf("%+v", e)
	}
	if got := tree(t, folder); len(got) != 0 {
		t.Fatal("left:", got)
	}
}

func TestMCPFileToolsAnswerACancelledCall(t *testing.T) {
	v := newMCPFiles(t)
	hooks(t)
	path := writeFile(t, filepath.Join(v.allowed, "a.png"), pngOf(t, 4, 4, red))
	id := v.add(t, "ref.png", pngOf(t, 5, 5, red))
	run := func(ctx context.Context, name string, args any) {
		t.Helper()
		raw, _ := json.Marshal(args)
		for _, tool := range mcpFileTools() {
			if tool.name != name {
				continue
			}
			_, err := tool.run(ctx, v.s, raw)
			if err == nil {
				t.Fatal(name, "went on")
			}
			if e := v.s.mcpErrorOf(err); e.Message == "" || strings.Contains(e.Message, context.Canceled.Error()) {
				t.Errorf("%s: %+v", name, e)
			}
		}
	}
	folder := filepath.Join(v.allowed, "out")
	ctx, cancel := context.WithCancel(context.Background())
	mcpBeforeWrite = func(p string) {
		if filepath.Base(p) == "2.png" {
			cancel()
		}
	}
	run(ctx, "export_images", map[string]any{"folder": folder, "items": []any{item(id, "1.png"), item(id, "2.png"), item(id, "3.png")}})
	if got := tree(t, folder); len(got) != 0 {
		t.Fatal("left:", got)
	}
	for range cap(mcpDecodeSlots) { // no slot: only the cancellation can end the wait
		mcpDecodeSlots <- struct{}{}
	}
	defer func() {
		for range cap(mcpDecodeSlots) {
			<-mcpDecodeSlots
		}
	}()
	run(ctx, "import_references", map[string]any{"paths": []string{path}})
	run(ctx, "view_image", map[string]any{"assetID": id})
}
