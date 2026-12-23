package core

// The tools that touch files (see mcp.go): import_references, view_image and
// export_images, and the rule of which files they may touch.
//
// The rule is about real paths (realPath: links, junctions and short names
// followed). A tool reads or writes only inside a folder the user allowed, as
// the real path saved then, and never inside the data folder or a copy a restore
// left beside it. An import checks the handle it reads from; an export holds the
// folder it writes into, so it cannot be swapped meanwhile. Nothing is stored or
// written until every item of a call passes, and a call that fails later takes
// back what it wrote.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"

	"golang.org/x/image/draw"
)

const (
	mcpImportKind   = "mcp_import" // id: SHA-256 of an imported file
	maxMCPImports   = 4
	maxMCPExports   = 20
	minMCPViewEdge  = 256
	maxMCPViewEdge  = 1568
	mcpViewEdge     = 1024
	mcpViewBytes    = 1 << 20
	maxMCPNameUnits = 255 // of a file name, in UTF-16 as NTFS counts
)

// mcpImport remembers which asset the bytes of an imported file became.
type mcpImport struct {
	AssetID string `json:"assetID"`
}

// mcpDecodeSlots bounds how many large images the tools decode at once. A slot
// is taken before media.fs, never while holding it.
var mcpDecodeSlots = make(chan struct{}, maxPreviewJobs)

// Set by tests to change the file system between a check and its use.
var mcpBeforeOpen, mcpBeforeCreate, mcpBeforeWrite, mcpBeforePlace func(path string)

// ---- failures --------------------------------------------------------------------

// mcpBrokenLocked is a failure that is not the caller's doing: the detail, which
// may name the data folder, goes to the program log only.
func (s *Service) mcpBrokenLocked(e error) *mcpError {
	s.mcpLogLocked(e)
	return s.mcpFail(mcpInternal, s.msg("mcpFile.failed"))
}

func (s *Service) mcpLogLocked(e error) {
	_ = s.store.appendLog("error", "mcp", "", s.msg("mcpFile.log.failed", "error", s.errText(e)))
}

// mcpWriteFailed names the file the caller asked for; why goes to the log.
func (s *Service) mcpWriteFailed(path string, e error) *mcpError {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.mcpLogLocked(e)
	return s.mcpFail(mcpInternal, s.msg("mcpFile.write", "path", path))
}

// mcpAgain is a failure that the same call, made again, need not meet.
func (s *Service) mcpAgain(message string) *mcpError {
	failed := s.mcpFail(mcpInternal, message)
	failed.Retryable = true
	return failed
}

func mcpFileTools() []mcpTool {
	return []mcpTool{
		{
			name:        "import_references",
			description: "把本机图片导入成参考图，返回每张的 assetID、名称和尺寸（按 EXIF 方向转正后）。只能读 workbench_status 返回的 allowedFolders 里的文件，链接按实际位置判断。支持 PNG、JPG、WebP，每张不超过 32 MB，一次 1–4 张；全部检查通过才导入。内容完全相同的图片再次导入时返回原来的 assetID。",
			schema: toolSchema(map[string]any{
				"paths": map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "minItems": 1, "maxItems": maxMCPImports, "description": "本机绝对路径"},
			}, "paths"),
			run: mcpImportReferences,
		},
		{
			name:        "view_image",
			description: "查看一张图片的内容。返回缩放后的图片（长边不超过 maxEdge，不放大小图，按 EXIF 方向转正，约 1 MB 以内；有透明像素时是 PNG，否则是 JPEG），以及原图尺寸和 assetID。",
			schema: toolSchema(map[string]any{
				"assetID": textProperty("素材 ID"),
				"maxEdge": map[string]any{"type": "integer", "minimum": minMCPViewEdge, "maximum": maxMCPViewEdge, "default": mcpViewEdge, "description": "返回图片的长边像素上限"},
			}, "assetID"),
			readOnly: true,
			run:      mcpViewImage,
		},
		{
			name:        "export_images",
			destructive: true, // with overwrite
			description: "把原图导出到 allowedFolders 里的文件夹（不存在时创建），导出的文件与原图逐字节相同。扩展名以图片的实际格式为准：fileName 没有扩展名时补上，是另一种图片扩展名时换掉。fileName 不含路径，省略时用素材自己的名字。已有同名文件且 overwrite 为 false 时整次拒绝，details.files 列出这些文件，不会自动改名。只读文件不会被覆盖。有一个文件写不进去时整次撤销，已换掉的旧文件放回原处；放不回去时 details.changed 列出这些文件和旧文件现在的位置。返回每个文件的完整路径、尺寸和字节数。",
			schema: toolSchema(map[string]any{
				"items": map[string]any{"type": "array", "minItems": 1, "maxItems": maxMCPExports, "items": toolSchema(map[string]any{
					"assetID":  textProperty("素材 ID"),
					"fileName": textProperty("文件名，不含路径，可省略"),
				}, "assetID")},
				"folder":    textProperty("allowedFolders 里的绝对路径"),
				"overwrite": map[string]any{"type": "boolean", "default": false, "description": "是否覆盖已有的同名文件"},
			}, "items", "folder"),
			run: mcpExportImages,
		},
	}
}

// ---- which files ---------------------------------------------------------------

// mcpGuard decides which real paths the file tools may touch.
type mcpGuard struct {
	// allowed are the real paths saved when the user added the folders, so a
	// folder replaced by a junction since then allows nothing more.
	allowed []string
	data    string // the data folder's real path
	// homes are the data folder's real path and its path as the program names it:
	// RestoreBackup makes its copies beside the latter.
	homes []string
}

func newMCPGuard(allowed []string, dataRoot string) mcpGuard {
	data, e := realPath(dataRoot)
	if e != nil { // the data folder cannot be told apart: allow nothing
		return mcpGuard{}
	}
	homes := []string{data}
	if parent, e := realPath(filepath.Dir(dataRoot)); e == nil {
		homes = append(homes, filepath.Join(parent, filepath.Base(dataRoot)))
	}
	return mcpGuard{allowed, data, homes}
}

func (g mcpGuard) allows(real string) bool {
	return !mcpWithin(real, g.data) && !g.restoreCopy(real) && slices.ContainsFunc(g.allowed, func(folder string) bool { return mcpWithin(real, folder) })
}

// restoreCopy reports whether real is in a folder RestoreBackup makes beside the
// data folder: the one it unpacks into and the one it keeps the old data in.
func (g mcpGuard) restoreCopy(real string) bool {
	for p := real; filepath.Dir(p) != p; p = filepath.Dir(p) {
		name := strings.ToLower(filepath.Base(p))
		for _, home := range g.homes {
			if (strings.HasPrefix(name, ".restore-") || strings.HasPrefix(name, strings.ToLower(filepath.Base(home))+".before-restore-")) && samePath(filepath.Dir(p), filepath.Dir(home)) {
				return true
			}
		}
	}
	return false
}

// mcpWithin reports whether the real path is root or lies inside it, name by
// name, so D:\ab is not inside D:\a.
func mcpWithin(path, root string) bool {
	if path == "" || root == "" {
		return false
	}
	sep := string(filepath.Separator)
	p, r := strings.Split(strings.TrimRight(path, sep), sep), strings.Split(strings.TrimRight(root, sep), sep)
	return len(p) >= len(r) && slices.EqualFunc(p[:len(r)], r, samePath)
}

// mcpCleanPath is path in its plain form, when it is an absolute path on a local
// drive made of ordinary names: no network or device path, no alternate stream,
// no reserved name (opening CON or COM1 is not opening a file).
func mcpCleanPath(path string) (string, bool) {
	if !localPath(path) {
		return "", false
	}
	clean := filepath.Clean(filepath.FromSlash(path))
	sep := string(filepath.Separator)
	rest := strings.TrimPrefix(clean[len(filepath.VolumeName(clean)):], sep)
	if rest != "" && slices.ContainsFunc(strings.Split(rest, sep), mcpBadName) {
		return "", false
	}
	return clean, true
}

// mcpBadName reports whether name cannot be one ordinary file or folder name.
func mcpBadName(name string) bool {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `<>:"/\|?*`) || strings.ContainsFunc(name, unicode.IsControl) ||
		strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") || len(utf16.Encode([]rune(name))) > maxMCPNameUnits {
		return true
	}
	// A device name stays one with any extension: CON.png, COM¹.tar.gz.
	base, _, _ := strings.Cut(name, ".")
	base = strings.ToUpper(strings.TrimRight(base, " "))
	switch base {
	case "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "CLOCK$":
		return true
	}
	r := []rune(base)
	return len(r) == 4 && (strings.HasPrefix(base, "COM") || strings.HasPrefix(base, "LPT")) && strings.ContainsRune("0123456789¹²³", r[3])
}

// mcpResolve is the real path that opening or creating path would reach: the
// real path of the deepest part that exists, then the rest of it.
func mcpResolve(path string) (string, error) {
	rest := []string{}
	for {
		_, e := os.Lstat(path)
		if e == nil {
			break
		}
		parent := filepath.Dir(path)
		if !errors.Is(e, fs.ErrNotExist) || parent == path {
			return "", e
		}
		rest = append([]string{filepath.Base(path)}, rest...)
		path = parent
	}
	real, e := realPath(path) // fails for a link that leads nowhere
	if e != nil {
		return "", e
	}
	return filepath.Join(append([]string{real}, rest...)...), nil
}

// ---- import_references -----------------------------------------------------------

type mcpImportedImage struct {
	AssetID string `json:"assetID"`
	Name    string `json:"name"`
	Width   int    `json:"width"`
	Height  int    `json:"height"`
}

// mcpImportFile is a file that passed every check, ready to be stored.
type mcpImportFile struct {
	name, hash  string
	data        []byte
	prepared    preparedImage
	orientation int
}

func mcpImportReferences(ctx context.Context, s *Service, args json.RawMessage) (mcpReply, error) {
	var in struct {
		Paths []string `json:"paths"`
	}
	if e := decodeMCPArgs(s, args, &in); e != nil {
		return mcpReply{}, e
	}
	if len(in.Paths) < 1 || len(in.Paths) > maxMCPImports {
		return mcpReply{}, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.paths.count", "max", maxMCPImports))
	}
	s.mu.Lock()
	st, root, epoch := s.store, s.store.Root, s.media.epoch.Load()
	folders := s.mcpPreferencesLocked().Folders
	s.mu.Unlock()
	guard := newMCPGuard(folders, root)

	files := make([]mcpImportFile, len(in.Paths))
	for i, path := range in.Paths {
		var e error
		if files[i], e = s.mcpReadImport(ctx, guard, fmt.Sprintf("paths[%d]", i), path); e != nil {
			return mcpReply{}, e
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.store != st || s.store.Root != root || s.media.epoch.Load() != epoch {
		return mcpReply{}, s.mcpAgain(s.msg("mcpFile.changed"))
	}
	assets, e := s.mcpSaveReferencesLocked(files)
	if e != nil {
		return mcpReply{}, s.mcpBrokenLocked(e)
	}
	images := []mcpImportedImage{}
	for i, a := range assets {
		w, h := orientedSize(a.Width, a.Height, files[i].orientation)
		images = append(images, mcpImportedImage{a.ID, a.Name, w, h})
	}
	return mcpReply{data: struct {
		Images []mcpImportedImage `json:"images"`
	}{images}}, nil
}

// mcpReadImport opens one file, checks where it really is from that handle and
// reads it from the same handle.
func (s *Service) mcpReadImport(ctx context.Context, guard mcpGuard, name, path string) (mcpImportFile, error) {
	var none mcpImportFile
	outside := func() (mcpImportFile, error) {
		return none, s.mcpFail(mcpPathNotAllowed, s.msg("mcpFile.path.notAllowed", "name", name, "path", path))
	}
	unreadable := func() (mcpImportFile, error) {
		return none, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.path.unreadable", "name", name, "path", path))
	}
	bad := func(reason error) (mcpImportFile, error) {
		return none, s.mcpFail(mcpUnsupportedImage, s.msg("mcpFile.image.bad", "name", name, "path", path, "error", s.errText(reason)))
	}
	clean, ok := mcpCleanPath(path)
	if !ok {
		return none, s.mcpFail(mcpPathNotAllowed, s.msg("mcpFile.path.notLocal", "name", name, "path", path))
	}
	// First without opening it: a file outside is refused the same way whether it exists or not.
	if real, e := mcpResolve(clean); e != nil || !guard.allows(real) {
		return outside()
	}
	if mcpBeforeOpen != nil {
		mcpBeforeOpen(clean)
	}
	f, e := os.Open(clean)
	if e != nil {
		return unreadable()
	}
	defer f.Close()
	real, e := openedPath(f)
	if e != nil || !guard.allows(real) {
		return outside()
	}
	info, e := f.Stat()
	if e != nil || !info.Mode().IsRegular() {
		return none, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.path.notFile", "name", name, "path", path))
	}
	if info.Size() > MaxImageBytes {
		return bad(s.fail("app.image.tooLarge"))
	}
	select {
	case mcpDecodeSlots <- struct{}{}:
		defer func() { <-mcpDecodeSlots }()
	case <-ctx.Done():
		return none, s.mcpAgain(s.msg("mcpFile.canceled"))
	}
	data, e := io.ReadAll(io.LimitReader(f, MaxImageBytes+1))
	if e != nil {
		return unreadable()
	}
	prepared, e := s.prepareImage(data) // refuses what is too large or damaged
	if e != nil {
		return bad(e)
	}
	if !imageExtensions["."+prepared.ext] {
		return bad(s.fail("data.image.format"))
	}
	prepared.origin = originMCP
	sum := sha256.Sum256(data)
	return mcpImportFile{name: filepath.Base(real), hash: hex.EncodeToString(sum[:]), data: data, prepared: prepared, orientation: jpegOrientation(data)}, nil
}

// mcpSaveReferencesLocked stores a reference for each file, or names the asset an
// earlier import made of the same bytes while that one is still in the library.
// The files are written first and the records saved in one transaction; a
// failure removes the files this call wrote.
func (s *Service) mcpSaveReferencesLocked(files []mcpImportFile) (assets []Asset, e error) {
	records, written := []storeRecord{}, []Asset{}
	defer func() {
		if e == nil {
			return
		}
		for _, a := range written {
			for _, path := range []string{a.Path, a.Thumbnail} {
				if full, e := owned(s.store.Root, path); e == nil {
					_ = os.Remove(full)
				}
			}
		}
	}()
	for i, f := range files {
		if j := slices.IndexFunc(files[:i], func(x mcpImportFile) bool { return x.hash == f.hash }); j >= 0 {
			assets = append(assets, assets[j])
			continue
		}
		var seen mcpImport
		var a Asset
		switch e := s.store.Get(mcpImportKind, f.hash, &seen); {
		case e == nil:
			if s.store.Get("asset", seen.AssetID, &a) == nil && !a.Hidden && assetRecordOK(a) && mcpFileIs(s.store.Root, a.Path, len(f.data)) {
				assets = append(assets, a)
				continue
			}
		case !errors.Is(e, sql.ErrNoRows):
			return nil, e
		}
		a, e := s.writeImage(f.data, f.prepared, f.name, "reference", "", "", "")
		written = append(written, a)
		if e != nil {
			return nil, e
		}
		records = append(records, storeRecord{"asset", a.ID, a}, storeRecord{mcpImportKind, f.hash, mcpImport{a.ID}})
		assets = append(assets, a)
	}
	return assets, s.store.putRecords(records)
}

// putRecords saves the records in one transaction, replacing those with the same id.
func (s *Store) putRecords(records []storeRecord) error {
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	for _, r := range records {
		b, e := json.Marshal(r.value)
		if e != nil {
			return e
		}
		if _, e = tx.Exec(`INSERT INTO objects(kind,id,body,created) VALUES(?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body`, r.kind, r.id, string(b), Now()); e != nil {
			return e
		}
	}
	return tx.Commit()
}

// mcpFileIs reports whether the file in the data folder can be opened and has size bytes.
func mcpFileIs(root, path string, size int) bool {
	full, e := owned(root, path)
	if e != nil {
		return false
	}
	f, e := os.Open(full)
	if e != nil {
		return false
	}
	defer f.Close()
	info, e := f.Stat()
	return e == nil && info.Mode().IsRegular() && info.Size() == int64(size)
}

// mcpAssetLocked is the asset a tool named, with an original that can be served.
func (s *Service) mcpAssetLocked(name, id string) (Asset, error) {
	var a Asset
	if id == "" {
		return a, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.required", "name", name))
	}
	e := error(sql.ErrNoRows)
	if validMediaID(id) {
		e = s.store.Get("asset", id, &a)
	}
	switch {
	case errors.Is(e, sql.ErrNoRows):
		return a, s.mcpFail(mcpNotFound, s.msg("mcpFile.asset.missing", "name", name, "id", id))
	case e != nil:
		return a, s.mcpBrokenLocked(e)
	case !assetFileOK(a.Path, "images", "references"):
		return a, s.mcpFail(mcpUnsupportedImage, s.msg("mcpFile.asset.unreadable", "name", name, "id", id))
	}
	return a, nil
}

// ---- view_image ------------------------------------------------------------------

func mcpViewImage(ctx context.Context, s *Service, args json.RawMessage) (mcpReply, error) {
	var in struct {
		AssetID string `json:"assetID"`
		MaxEdge *int   `json:"maxEdge"`
	}
	if e := decodeMCPArgs(s, args, &in); e != nil {
		return mcpReply{}, e
	}
	edge := mcpViewEdge
	if in.MaxEdge != nil {
		edge = *in.MaxEdge
	}
	if edge < minMCPViewEdge || edge > maxMCPViewEdge {
		return mcpReply{}, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.maxEdge", "min", minMCPViewEdge, "max", maxMCPViewEdge))
	}
	s.mu.Lock()
	a, e := s.mcpAssetLocked("assetID", in.AssetID)
	root, epoch := s.store.Root, s.media.epoch.Load()
	s.mu.Unlock()
	if e != nil {
		return mcpReply{}, e
	}
	select {
	case mcpDecodeSlots <- struct{}{}:
		defer func() { <-mcpDecodeSlots }()
	case <-ctx.Done():
		return mcpReply{}, s.mcpAgain(s.msg("mcpFile.canceled"))
	}
	s.media.fs.RLock()
	stale := s.media.epoch.Load() != epoch
	var data []byte
	if !stale {
		data, e = readOwned(root, a.Path)
	}
	s.media.fs.RUnlock()
	if stale {
		return mcpReply{}, s.mcpAgain(s.msg("mcpFile.changed"))
	}
	var picture mcpPicture
	if e == nil {
		picture, e = mcpMakePicture(data, edge)
	}
	if e != nil {
		return mcpReply{}, s.mcpFail(mcpUnsupportedImage, s.msg("mcpFile.asset.unreadable", "name", "assetID", "id", a.ID))
	}
	return mcpReply{
		content: []any{map[string]any{"type": "image", "data": base64.StdEncoding.EncodeToString(picture.data), "mimeType": picture.mime}},
		data: struct {
			AssetID string `json:"assetID"`
			Width   int    `json:"width"`
			Height  int    `json:"height"`
		}{a.ID, picture.width, picture.height},
	}, nil
}

type mcpPicture struct {
	data          []byte
	mime          string
	width, height int // of the original, as seen
}

// mcpMakePicture scales an original down to a long edge of at most maxEdge,
// turned as its EXIF orientation says: JPEG, or PNG when a pixel is really
// transparent. Over mcpViewBytes the quality goes down first, then the size.
func mcpMakePicture(data []byte, maxEdge int) (mcpPicture, error) {
	config, _, e := image.DecodeConfig(bytes.NewReader(data))
	if e != nil {
		return mcpPicture{}, e
	}
	if config.Width < 1 || config.Height < 1 || config.Width*config.Height > maxPreviewPixels {
		return mcpPicture{}, errPreviewTooLarge
	}
	img, _, e := image.Decode(bytes.NewReader(data))
	if e != nil {
		return mcpPicture{}, e
	}
	turn := jpegOrientation(data)
	out := mcpPicture{}
	out.width, out.height = orientedSize(config.Width, config.Height, turn)
	o, ok := img.(interface{ Opaque() bool })
	opaque := ok && o.Opaque()
	for edge := min(maxEdge, max(config.Width, config.Height)); ; edge = edge * 4 / 5 {
		scaled := orient(mcpScale(img, edge), turn)
		var b bytes.Buffer
		if !opaque && !scaled.Opaque() {
			out.mime = "image/png"
			if e = png.Encode(&b, scaled); e != nil {
				return mcpPicture{}, e
			}
		} else {
			out.mime = "image/jpeg"
			for _, quality := range []int{85, 75, 65, 55} {
				b.Reset()
				if e = jpeg.Encode(&b, scaled, &jpeg.Options{Quality: quality}); e != nil {
					return mcpPicture{}, e
				}
				if b.Len() <= mcpViewBytes {
					break
				}
			}
		}
		if b.Len() <= mcpViewBytes || edge <= 64 {
			out.data = b.Bytes()
			return out, nil
		}
	}
}

// mcpScale is img with a long edge of at most edge; a smaller one is not enlarged.
func mcpScale(img image.Image, edge int) *image.RGBA {
	b := img.Bounds()
	w, h, long := b.Dx(), b.Dy(), max(b.Dx(), b.Dy())
	if long <= edge {
		out := image.NewRGBA(image.Rect(0, 0, w, h))
		draw.Draw(out, out.Bounds(), img, b.Min, draw.Src)
		return out
	}
	out := image.NewRGBA(image.Rect(0, 0, max(1, w*edge/long), max(1, h*edge/long)))
	if long > 3*edge { // a big photo: shrink it cheaply first, as makePreview does
		mid := image.NewRGBA(image.Rect(0, 0, 2*out.Rect.Dx(), 2*out.Rect.Dy()))
		draw.ApproxBiLinear.Scale(mid, mid.Bounds(), img, b, draw.Src, nil)
		img, b = mid, mid.Bounds()
	}
	draw.CatmullRom.Scale(out, out.Bounds(), img, b, draw.Src, nil)
	return out
}

// ---- export_images ---------------------------------------------------------------

type mcpExportedFile struct {
	Path   string `json:"path"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Bytes  int    `json:"bytes"`
}

func mcpExportImages(ctx context.Context, s *Service, args json.RawMessage) (mcpReply, error) {
	var in struct {
		Items []struct {
			AssetID  string `json:"assetID"`
			FileName string `json:"fileName"`
		} `json:"items"`
		Folder    string `json:"folder"`
		Overwrite bool   `json:"overwrite"`
	}
	if e := decodeMCPArgs(s, args, &in); e != nil {
		return mcpReply{}, e
	}
	if len(in.Items) < 1 || len(in.Items) > maxMCPExports {
		return mcpReply{}, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.items.count", "max", maxMCPExports))
	}
	badName := func(i int, file string) error {
		return s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.name.invalid", "name", fmt.Sprintf("items[%d].fileName", i), "file", file))
	}
	for i, item := range in.Items {
		if item.FileName == "" {
			continue
		}
		if mcpBadName(item.FileName) {
			return mcpReply{}, badName(i, item.FileName)
		}
		ext := filepath.Ext(item.FileName)
		if mcpImageExtensions[strings.ToLower(ext)] != "" && strings.Trim(strings.TrimSuffix(item.FileName, ext), ". ") == "" {
			return mcpReply{}, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.name.empty", "name", fmt.Sprintf("items[%d].fileName", i), "file", item.FileName))
		}
	}
	if in.Folder == "" {
		return mcpReply{}, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.required", "name", "folder"))
	}
	outside := s.mcpFail(mcpPathNotAllowed, s.msg("mcpFile.path.notAllowed", "name", "folder", "path", in.Folder))
	unusable := s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.folder.unusable", "path", in.Folder))
	clean, ok := mcpCleanPath(in.Folder)
	if !ok {
		return mcpReply{}, s.mcpFail(mcpPathNotAllowed, s.msg("mcpFile.path.notLocal", "name", "folder", "path", in.Folder))
	}

	assets := make([]Asset, len(in.Items))
	s.mu.Lock()
	root, epoch := s.store.Root, s.media.epoch.Load()
	folders := s.mcpPreferencesLocked().Folders
	var e error
	for i, item := range in.Items {
		if assets[i], e = s.mcpAssetLocked(fmt.Sprintf("items[%d].assetID", i), item.AssetID); e != nil {
			break
		}
	}
	s.mu.Unlock()
	if e != nil {
		return mcpReply{}, e
	}
	guard := newMCPGuard(folders, root)
	planned, e := mcpResolve(clean)
	if e != nil || !guard.allows(planned) {
		return mcpReply{}, outside
	}

	// A change of the data folder waits for one original, not for the whole export:
	// it holds s.mu while it waits.
	original := func(i int) ([]byte, error) {
		s.media.fs.RLock()
		defer s.media.fs.RUnlock()
		if s.media.epoch.Load() != epoch {
			return nil, s.mcpAgain(s.msg("mcpFile.changed"))
		}
		data, e := readOwned(root, assets[i].Path)
		if e != nil {
			return nil, s.mcpFail(mcpUnsupportedImage, s.msg("mcpFile.asset.unreadable", "name", fmt.Sprintf("items[%d].assetID", i), "id", assets[i].ID))
		}
		return data, nil
	}
	files := make([]mcpExportedFile, len(in.Items))
	names := make([]string, len(in.Items))
	for i, item := range in.Items {
		data, e := original(i)
		if e != nil {
			return mcpReply{}, e
		}
		config, format, e := image.DecodeConfig(bytes.NewReader(data))
		if e != nil {
			return mcpReply{}, s.mcpFail(mcpUnsupportedImage, s.msg("mcpFile.asset.unreadable", "name", fmt.Sprintf("items[%d].assetID", i), "id", assets[i].ID))
		}
		if item.FileName != "" {
			names[i] = mcpExportName(item.FileName, format)
		} else {
			names[i] = mcpExportName(mcpDefaultName(assets[i]), format)
		}
		if mcpBadName(names[i]) { // the added extension made it too long
			return mcpReply{}, badName(i, names[i])
		}
		if slices.ContainsFunc(names[:i], func(n string) bool { return samePath(n, names[i]) }) {
			return mcpReply{}, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.name.duplicate", "name", fmt.Sprintf("items[%d].fileName", i), "file", names[i]))
		}
		files[i].Width, files[i].Height = orientedSize(config.Width, config.Height, jpegOrientation(data))
		files[i].Bytes = len(data)
	}

	if mcpBeforeCreate != nil {
		mcpBeforeCreate(planned)
	}
	folder, release, e := mcpHoldFolder(guard, planned)
	switch {
	case errors.Is(e, errMCPOutside):
		return mcpReply{}, outside
	case e != nil:
		return mcpReply{}, unusable
	}
	defer release()
	existing := []string{}
	for i := range files {
		files[i].Path = filepath.Join(folder, names[i])
		found, e := s.mcpTarget(fmt.Sprintf("items[%d].fileName", i), files[i].Path, in.Overwrite)
		if e != nil {
			return mcpReply{}, e
		}
		if found && !in.Overwrite {
			existing = append(existing, files[i].Path)
		}
	}
	exists := func(paths []string) *mcpError {
		failed := s.mcpFail(mcpFileExists, s.msg("mcpFile.target.exists", "n", len(paths)))
		failed.Details = map[string]any{"files": paths}
		return failed
	}
	if len(existing) > 0 {
		return mcpReply{}, exists(existing)
	}

	// Every file is written beside its target first, then each is renamed into
	// place. An old file is moved aside, not replaced, and removed only when all
	// are in place: until then it can be put back, and a program killed here
	// leaves it under a name that says what it is.
	writes := make([]mcpWrite, len(files))
	defer func() { // before release
		for _, w := range writes {
			if w.temp != "" {
				_ = os.Remove(w.temp)
			}
		}
	}()
	failed := func(cause error) (mcpReply, error) {
		if left := mcpPutBack(files, writes); len(left) > 0 {
			s.mu.Lock()
			s.mcpLogLocked(cause)
			s.mu.Unlock()
			broken := s.mcpFail(mcpInternal, s.msg("mcpFile.notRestored", "n", len(left)))
			broken.Details = map[string]any{"changed": left}
			return mcpReply{}, broken
		}
		return mcpReply{}, cause
	}
	for i := range files {
		if ctx.Err() != nil {
			return mcpReply{}, s.mcpAgain(s.msg("mcpFile.canceled"))
		}
		data, e := original(i)
		if e != nil {
			return mcpReply{}, e
		}
		if mcpBeforeWrite != nil {
			mcpBeforeWrite(files[i].Path)
		}
		// An empty folder can become a junction without being renamed.
		if real, e := realPath(folder); e != nil || !samePath(real, folder) {
			return mcpReply{}, outside
		}
		temp := filepath.Join(folder, ".partial-export-"+NewID())
		if e = writeThenRename(temp, data, renameNew); e != nil {
			return mcpReply{}, s.mcpWriteFailed(files[i].Path, e)
		}
		writes[i].temp = temp
	}
	for i := range files {
		path := files[i].Path
		if in.Overwrite {
			// Again: what is there may have appeared since, even by this call.
			found, e := s.mcpTarget(fmt.Sprintf("items[%d].fileName", i), path, true)
			if e != nil {
				return failed(e)
			}
			if found {
				aside := mcpAsidePath(path)
				if e := renameNew(path, aside); e != nil {
					return failed(s.mcpWriteFailed(path, e))
				}
				writes[i].aside = aside
			}
		}
		if mcpBeforePlace != nil {
			mcpBeforePlace(path)
		}
		if e := renameNew(writes[i].temp, path); e != nil {
			if !in.Overwrite && errors.Is(e, fs.ErrExist) {
				return failed(exists([]string{path}))
			}
			return failed(s.mcpWriteFailed(path, e))
		}
		writes[i].temp, writes[i].placed = "", true
	}
	for _, w := range writes {
		if w.aside == "" {
			continue
		}
		if e := os.Remove(w.aside); e != nil {
			s.mu.Lock()
			s.mcpLogLocked(e)
			s.mu.Unlock()
		}
	}
	return mcpReply{data: struct {
		Files []mcpExportedFile `json:"files"`
	}{files}}, nil
}

var errMCPOutside = errors.New("outside the allowed folders")

// mcpHoldFolder makes the folder of an export and returns its real path, held
// (holdPath) until release. Missing levels are made one at a time, each inside a
// level that is held and checked, so nothing is made outside the allowed folders.
func mcpHoldFolder(guard mcpGuard, planned string) (string, func(), error) {
	missing := []string{}
	folder, release, e := holdPath(planned)
	for errors.Is(e, fs.ErrNotExist) && filepath.Dir(planned) != planned {
		missing = append([]string{filepath.Base(planned)}, missing...)
		planned = filepath.Dir(planned)
		folder, release, e = holdPath(planned)
	}
	if e != nil {
		return "", nil, e
	}
	for {
		if !guard.allows(filepath.Join(append([]string{folder}, missing...)...)) {
			release()
			return "", nil, errMCPOutside
		}
		if len(missing) == 0 {
			break
		}
		next := filepath.Join(folder, missing[0])
		if e = os.Mkdir(next, 0o700); e != nil && !errors.Is(e, fs.ErrExist) {
			release()
			return "", nil, e
		}
		held, releaseNext, e := holdPath(next)
		release()
		if e != nil {
			return "", nil, e
		}
		folder, release, missing = held, releaseNext, missing[1:]
	}
	if info, e := os.Stat(folder); e != nil || !info.IsDir() {
		release()
		return "", nil, fs.ErrInvalid
	}
	return folder, release, nil
}

// mcpTarget reports whether something is at path and refuses what an export must
// not replace: a link, a folder and, with overwrite, a read-only file or one
// that path only calls by another name (its 8.3 name).
func (s *Service) mcpTarget(argument, path string, overwrite bool) (bool, error) {
	info, e := os.Lstat(path)
	switch {
	case errors.Is(e, fs.ErrNotExist):
		return false, nil
	case e != nil:
		return false, s.mcpWriteFailed(path, e)
	case info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0: // a symbolic link or a junction
		return false, s.mcpFail(mcpPathNotAllowed, s.msg("mcpFile.target.link", "name", argument, "path", path))
	case info.IsDir():
		return false, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.target.folder", "name", argument, "path", path))
	case !overwrite:
		return true, nil
	case info.Mode().Perm()&0o200 == 0:
		return false, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.target.readOnly", "name", argument, "path", path))
	}
	real, e := realPath(path)
	if e != nil {
		return false, s.mcpWriteFailed(path, e)
	}
	if !samePath(filepath.Base(real), filepath.Base(path)) {
		return false, s.mcpFail(mcpInvalidArgument, s.msg("mcpFile.target.alias", "name", argument, "path", path, "file", filepath.Base(real)))
	}
	return true, nil
}

// mcpWrite is how far the writing of one exported file has come.
type mcpWrite struct {
	temp   string // the new bytes, until they are renamed to the target
	aside  string // where the old file of the target went
	placed bool
}

// mcpAsidePath is the name an old file has until the export is complete; its end,
// and so its extension, stays.
func mcpAsidePath(path string) string {
	prefix := "before-export-" + NewID()[:8] + "-"
	name := []rune(filepath.Base(path))
	for len(utf16.Encode(name)) > maxMCPNameUnits-len(prefix) {
		name = name[1:]
	}
	return filepath.Join(filepath.Dir(path), prefix+string(name))
}

// mcpPutBack returns every target to what it was before the call, and lists
// those it could not: path, and oldFileAt where the old file still is.
func mcpPutBack(files []mcpExportedFile, writes []mcpWrite) []map[string]string {
	left := []map[string]string{}
	for i, w := range writes {
		path := files[i].Path
		var e error
		switch {
		case w.aside != "" && w.placed:
			e = os.Rename(w.aside, path) // replaces the new one
		case w.aside != "":
			e = renameNew(w.aside, path)
		case w.placed:
			e = os.Remove(path)
		}
		if e == nil || w.aside == "" && errors.Is(e, fs.ErrNotExist) {
			continue
		}
		entry := map[string]string{"path": path}
		if w.aside != "" {
			entry["oldFileAt"] = w.aside
		}
		left = append(left, entry)
	}
	return left
}

// mcpImageExtensions are endings of a given file name that name an image format,
// with the format each one means.
var mcpImageExtensions = map[string]string{".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".jfif": "jpeg", ".webp": "webp", ".gif": "gif", ".bmp": "bmp", ".tif": "tiff", ".tiff": "tiff", ".avif": "avif"}

// mcpExportName is name with the extension of the real format: a matching one is
// kept, the extension of another image format replaced, otherwise one is added
// (the dot of "角色 v1.2" is part of the name).
func mcpExportName(name, format string) string {
	ext := filepath.Ext(name)
	switch mcpImageExtensions[strings.ToLower(ext)] {
	case format:
		return name
	case "":
	default:
		name = strings.TrimSuffix(name, ext)
	}
	if format == "jpeg" {
		format = "jpg"
	}
	return name + "." + format
}

// mcpDefaultName is the asset's own name without its image extension, made into
// a file name; the asset ID when nothing usable is left.
func mcpDefaultName(a Asset) string {
	name := a.Name
	if ext := filepath.Ext(name); mcpImageExtensions[strings.ToLower(ext)] != "" {
		name = strings.TrimSuffix(name, ext)
	}
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '_'
		}
		return r
	}, name)
	name = strings.TrimRight(name, ". ")
	if mcpBadName(name) || len(utf16.Encode([]rune(name))) > maxMCPNameUnits-len(".webp") {
		return a.ID
	}
	return name
}
