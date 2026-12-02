package core

// 最近生成, the right column of the professional mode: the images made in the
// professional mode since the program started, and the ones that were still
// unfinished (waiting, being made or downloaded, or paused) when it started.
// The canvas's images and the smart generation's are not in it; earlier ones are
// in 全部记录. It is read through the task indexes, never by loading every task.

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
)

// recentPageMax bounds one read; the page asks for 20, 40, 60 ... as 显示更多 is pressed.
const recentPageMax = 500

// RecentSession is one page of 最近生成 (newest first) and the numbers of the
// whole run: Total images (tasks) asked for, Completed ones, Active ones still
// under way, ImageCount saved pictures, and Downloadable pictures of completed ones.
type RecentSession struct {
	Items        []Task `json:"items"`
	Total        int    `json:"total"`
	Completed    int    `json:"completed"`
	Active       int    `json:"active"`
	ImageCount   int    `json:"imageCount"`
	Downloadable int    `json:"downloadable"`
}

// unfinishedAtStart: an image the last run left waiting, being made, being
// downloaded or paused (the program pauses what is queued when it closes). One
// whose result is unknown is finished: nothing is waiting for it.
func unfinishedAtStart(status string) bool { return active(status) || status == "blocked" }

// carryRecent notes the images of the last run that this run takes over. It is
// called while the service opens, after the stored tasks are brought up to date.
func (s *Service) carryRecent(t Task) {
	if t.AgentRunID == "" && t.Origin != originCanvas && unfinishedAtStart(t.Status) {
		s.recentCarried = append(s.recentCarried, t.ID)
	}
}

// recentWhere is the SQL (over the indexed task expressions) of the images in
// this run: made since the start, or carried over; not the canvas's, not the
// smart generation's.
func (s *Service) recentWhere() (string, []any) {
	carried, _ := json.Marshal(orEmpty(s.recentCarried))
	return `COALESCE(json_extract(body,'$.origin'),'')<>'` + originCanvas + `' AND COALESCE(json_extract(body,'$.agentRunID'),'')='' AND id IN (
		SELECT id FROM objects INDEXED BY task_created WHERE kind='task' AND created>=?
		UNION SELECT value FROM json_each(?))`, []any{s.recentSince, string(carried)}
}

// ListRecentSession reads a page of 最近生成, newest first, with the numbers of
// the whole run.
func (s *Service) ListRecentSession(offset, limit int) (RecentSession, error) {
	if offset < 0 {
		offset = 0
	}
	if limit < 1 {
		limit = 20
	}
	limit = min(limit, recentPageMax)
	s.mu.Lock()
	defer s.mu.Unlock()
	where, args := s.recentWhere()
	r := RecentSession{Items: []Task{}}
	e := s.store.db.QueryRow(`SELECT COUNT(*),
			COALESCE(SUM(status='succeeded'),0),
			COALESCE(SUM(status IN ('queued','submitting','running','downloading')),0),
			COALESCE(SUM(images),0),
			COALESCE(SUM(CASE WHEN status='succeeded' THEN images ELSE 0 END),0)
		FROM (SELECT `+taskStatusExpr+` AS status, COALESCE(json_array_length(json_extract(body,'$.assetIDs')),0) AS images
			FROM objects WHERE kind='task' AND (`+where+`))`, args...).
		Scan(&r.Total, &r.Completed, &r.Active, &r.ImageCount, &r.Downloadable)
	if e != nil {
		return RecentSession{}, e
	}
	tasks, e := listTasksPage(s.store, where, limit, offset, args...)
	if e != nil {
		return RecentSession{}, e
	}
	for _, t := range tasks {
		r.Items = append(r.Items, cleanTask(t))
	}
	return r, nil
}

// ExportRecentSession writes every saved original of the completed images of
// this run into one ZIP, named and made like a set's (ExportBatch), oldest first.
func (s *Service) ExportRecentSession(path string) (int, error) {
	s.mu.Lock()
	root := s.store.Root
	where, args := s.recentWhere()
	tasks, e := listTasksWhere(s.store, `(`+where+`) AND `+taskStatusExpr+`='succeeded'`, args...)
	if e != nil {
		s.mu.Unlock()
		return 0, e
	}
	// Newest first as read; the pictures are numbered in the order they were made.
	slices.Reverse(tasks)
	assets := []Asset{}
	seen := map[string]bool{}
	for _, t := range tasks {
		for _, id := range t.AssetIDs {
			if seen[id] {
				continue
			}
			var a Asset
			if e = s.store.Get("asset", id, &a); e != nil {
				s.mu.Unlock()
				return 0, e
			}
			if a.TaskID != t.ID {
				s.mu.Unlock()
				return 0, s.fail("data.export.mismatch")
			}
			seen[id] = true
			assets = append(assets, a)
		}
	}
	s.mu.Unlock()
	if len(assets) == 0 {
		return 0, s.fail("data.export.empty")
	}
	return len(assets), writeAssetZip(root, assets, zipEntryNames(assets), path, s.Language())
}

// zipEntryNames numbers the pictures of a set: 001.png, 002.png ...
func zipEntryNames(assets []Asset) []string {
	names := make([]string, len(assets))
	for i, a := range assets {
		names[i] = fmt.Sprintf("%03d%s", i+1, filepath.Ext(a.Path))
	}
	return names
}
