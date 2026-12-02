package core

import (
	"archive/zip"
	"errors"
	"imageworkbench/internal/i18n"
	"io"
	"os"
	"path/filepath"
	"sort"
)

// sortTasks orders tasks oldest attempt first (attemptBefore), then by ID.
func sortTasks(tasks []Task) {
	sort.SliceStable(tasks, func(i, j int) bool {
		x, y := tasks[i], tasks[j]
		if attemptBefore(x, y) || attemptBefore(y, x) {
			return attemptBefore(x, y)
		}
		return x.ID < y.ID
	})
}

func (s *Service) AssetForExport(id string) (Asset, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var a Asset
	e := s.store.Get("asset", id, &a)
	return a, e
}

// Export only local originals belonging to this batch, not cached thumbnails,
// other batches, credentials or provider URLs. A failure leaves no partial ZIP.
func (s *Service) ExportBatch(batchID, path string) (int, error) {
	s.mu.Lock()
	root, epoch := s.store.Root, s.media.epoch.Load()
	tasks, e := List[Task](s.store, "task")
	if e != nil {
		s.mu.Unlock()
		return 0, e
	}
	sortTasks(tasks)
	// A smart-generation slot can have several attempts (retry or refine); the set
	// contains only the newest attempt that has images, in the slot's original order.
	current := map[string]Task{}
	for _, t := range tasks {
		if t.AgentRunID != "" && t.PlanItemID != "" && len(t.AssetIDs) > 0 {
			current[t.AgentRunID+"/"+t.PlanItemID] = t
		}
	}
	exported := map[string]bool{}
	picked := []Task{}
	for _, t := range tasks {
		if t.BatchID != batchID && !(t.BatchID == "" && t.ID == batchID) {
			continue
		}
		if t.AgentRunID != "" && t.PlanItemID != "" {
			slot := t.AgentRunID + "/" + t.PlanItemID
			if exported[slot] {
				continue
			}
			exported[slot] = true
			if latest, ok := current[slot]; ok {
				t = latest
			}
		}
		picked = append(picked, t)
	}
	assets, e := s.taskAssets(picked)
	s.mu.Unlock()
	if e != nil {
		return 0, e
	}
	return s.zipOriginals(root, epoch, assets, path)
}

// taskAssets reads the saved pictures of the tasks, in order, each once. The
// caller holds s.mu.
func (s *Service) taskAssets(tasks []Task) ([]Asset, error) {
	assets := []Asset{}
	seen := map[string]bool{}
	for _, t := range tasks {
		for _, id := range t.AssetIDs {
			if seen[id] {
				continue
			}
			var a Asset
			if e := s.store.Get("asset", id, &a); e != nil {
				return nil, e
			}
			if a.TaskID != t.ID {
				return nil, s.fail("data.export.mismatch")
			}
			seen[id] = true
			assets = append(assets, a)
		}
	}
	return assets, nil
}

// zipOriginals writes the originals of the assets into one ZIP numbered in
// order. The files are read under the data folder's read lock, so a swap of the
// folder is waited for; root and epoch were read together under s.mu, and a
// folder swapped in between is refused. The caller does not hold s.mu.
func (s *Service) zipOriginals(root string, epoch int64, assets []Asset, path string) (int, error) {
	if len(assets) == 0 {
		return 0, s.fail("data.export.empty")
	}
	s.media.fs.RLock()
	defer s.media.fs.RUnlock()
	if s.media.epoch.Load() != epoch {
		return 0, s.fail("data.export.unusable")
	}
	return len(assets), writeAssetZip(root, assets, zipEntryNames(assets), path, s.Language())
}

// writeAssetZip stores local originals under the given entry names. A failure
// leaves no partial ZIP at path.
func writeAssetZip(root string, assets []Asset, names []string, path, lang string) error {
	f, e := os.CreateTemp(filepath.Dir(path), ".image-set-*.partial")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	defer f.Close()
	zw := zip.NewWriter(f)
	for i, a := range assets {
		filePath, err := owned(root, a.Path)
		if err != nil {
			zw.Close()
			return err
		}
		source, err := os.Open(filePath)
		if err != nil {
			zw.Close()
			return errors.New(i18n.T(lang, "data.export.unreadable", "n", i+1, "error", err))
		}
		info, err := source.Stat()
		if err != nil || !info.Mode().IsRegular() || info.Size() > MaxImageBytes {
			source.Close()
			zw.Close()
			return errors.New(i18n.T(lang, "data.export.unusable"))
		}
		header := &zip.FileHeader{Name: names[i], Method: zip.Store}
		header.SetModTime(info.ModTime())
		entry, err := zw.CreateHeader(header)
		if err == nil {
			_, err = io.Copy(entry, io.LimitReader(source, MaxImageBytes+1))
		}
		source.Close()
		if err != nil {
			zw.Close()
			return err
		}
	}
	if e = zw.Close(); e != nil {
		return e
	}
	if e = f.Sync(); e != nil {
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	return os.Rename(f.Name(), path)
}
