package core

import (
	"archive/zip"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 最近生成: the professional-mode images of this run (opened since the program
// started), and the ones still unfinished when it started. The canvas's images
// and the smart generation's are not in it.

// seedRecent stores a task with the given creation time (the row the queue reads
// by its creation time is made so too).
func seedRecent(t *testing.T, s *Service, id, status, created string, change func(*Task)) {
	t.Helper()
	task := Task{ID: id, BatchID: "b-" + id, Status: status, CreatedAt: created, UpdatedAt: created, Prompt: id, AssetIDs: []string{}, References: []string{}}
	if change != nil {
		change(&task)
	}
	if e := s.store.Put("task", id, task); e != nil {
		t.Fatal(e)
	}
	if _, e := s.store.db.Exec(`UPDATE objects SET created=? WHERE kind='task' AND id=?`, created, id); e != nil {
		t.Fatal(e)
	}
}

func recentIDs(t *testing.T, s *Service, offset, limit int) []string {
	t.Helper()
	r, e := s.ListRecentSession(offset, limit)
	if e != nil {
		t.Fatal(e)
	}
	ids := []string{}
	for _, x := range r.Items {
		ids = append(ids, x.ID)
	}
	return ids
}

// restart closes the service and opens the same data directory again, as a new
// start of the program.
func restart(t *testing.T, s *Service) *Service {
	t.Helper()
	root := s.Root()
	s.store.Close()
	reopened, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(reopened.Dispose)
	return reopened
}

func TestRecentSessionScope(t *testing.T) {
	s := testService(t)
	const (
		may  = "2020-05-01T00:00:00.000000000Z"
		june = "2020-06-01T00:00:00.000000000Z"
	)
	canvas := func(x *Task) { x.Origin = originCanvas }
	agent := func(x *Task) { x.AgentRunID = "run-1" }
	// Left by the last run: finished, failed and unknown ones stay in 全部记录;
	// unfinished ones (waiting, paused) are carried into this run; the canvas's and
	// the smart generation's never belong here.
	seedRecent(t, s, "old-done", "succeeded", may, nil)
	seedRecent(t, s, "old-failed", "failed", may, nil)
	seedRecent(t, s, "old-unknown", "unknown", may, nil)
	seedRecent(t, s, "old-blocked", "blocked", may, nil)
	seedRecent(t, s, "old-queued", "queued", june, nil)
	seedRecent(t, s, "old-downloading", "downloading", "2020-06-02T00:00:00.000000000Z", nil)
	seedRecent(t, s, "old-canvas", "queued", june, canvas)
	seedRecent(t, s, "old-agent", "queued", june, agent)

	s = restart(t, s)
	seedRecent(t, s, "new-1", "succeeded", Now(), nil)
	seedRecent(t, s, "new-canvas", "succeeded", Now(), canvas)
	seedRecent(t, s, "new-agent", "succeeded", Now(), agent)
	seedRecent(t, s, "new-2", "running", Now(), nil)

	got := strings.Join(recentIDs(t, s, 0, 20), ",")
	if want := "new-2,new-1,old-downloading,old-queued,old-blocked"; got != want {
		t.Fatalf("scope or order wrong:\n got %s\nwant %s", got, want)
	}

	// A carried image that finishes stays in this run; a finished one of the last
	// run does not come in when something changes.
	seedRecent(t, s, "old-queued", "succeeded", june, nil)
	seedRecent(t, s, "old-done", "succeeded", may, nil)
	got = strings.Join(recentIDs(t, s, 0, 20), ",")
	if want := "new-2,new-1,old-downloading,old-queued,old-blocked"; got != want {
		t.Fatalf("carried image left or a finished one came in:\n got %s\nwant %s", got, want)
	}
}

func TestRecentSessionPagesAndSummary(t *testing.T) {
	s := testService(t)
	for i := 1; i <= 5; i++ {
		status, assets := "succeeded", []string{fmt.Sprintf("a%d", i)}
		switch i {
		case 4:
			status, assets = "running", nil
		case 5:
			status, assets = "failed", nil
		}
		assets = orEmpty(assets)
		seedRecent(t, s, fmt.Sprintf("t%d", i), status, fmt.Sprintf("2999-01-0%dT00:00:00.000000000Z", i), func(x *Task) { x.AssetIDs = assets })
	}
	// One task made two images.
	seedRecent(t, s, "t3", "succeeded", "2999-01-03T00:00:00.000000000Z", func(x *Task) { x.AssetIDs = []string{"a3", "a3b"} })

	all := recentIDs(t, s, 0, 20)
	if strings.Join(all, ",") != "t5,t4,t3,t2,t1" {
		t.Fatal("not newest first", all)
	}
	var paged []string
	for offset := 0; offset < 5; offset += 2 {
		paged = append(paged, recentIDs(t, s, offset, 2)...)
	}
	if strings.Join(paged, ",") != strings.Join(all, ",") {
		t.Fatal("pages do not add up", paged)
	}
	// The summary is of the whole run, whatever page is read.
	r, e := s.ListRecentSession(3, 1)
	if e != nil {
		t.Fatal(e)
	}
	if got := fmt.Sprint(r.Total, r.Completed, r.Active, r.ImageCount, r.Downloadable); got != "5 3 1 4 4" {
		t.Fatalf("summary (total, completed, active, images, downloadable) %s", got)
	}
	if len(r.Items) != 1 || r.Items[0].ID != "t2" {
		t.Fatal("page", r.Items)
	}
	// The interface gets no keys or result links.
	full, _ := s.ListRecentSession(0, 20)
	if b, _ := json.Marshal(full); strings.Contains(string(b), "b64_json") {
		t.Fatal("result data leaked")
	}
	// An empty run says so.
	empty := testService(t)
	r, e = empty.ListRecentSession(0, 20)
	if e != nil || r.Total != 0 || len(r.Items) != 0 || r.Items == nil {
		t.Fatalf("empty run: %+v %v", r, e)
	}
}

func TestRecentSessionDownloadsEveryFinishedImageOfTheRun(t *testing.T) {
	s := testService(t)
	png := tinyPNG()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"data": []Output{{Base64: base64.StdEncoding.EncodeToString(png)}}})
	}))
	defer upstream.Close()
	c := saveConnection(t, s, upstream.URL)
	// Before this run: one finished image the run must not export.
	old := request(c)
	s.Submit(old)
	s.stepNext()
	s = restart(t, s)
	for _, count := range []int{13, 12} {
		in := request(c)
		in.Count = count
		if _, e := s.Submit(in); e != nil {
			t.Fatal(e)
		}
	}
	for i := 0; i < 25; i++ {
		if !s.stepNext() {
			t.Fatal("queue ended early")
		}
	}
	// One image of the canvas is done, one of the professional mode still waits.
	s.mu.Lock()
	_, e := s.submitFromCanvas(request(c))
	s.mu.Unlock()
	if e != nil {
		t.Fatal(e)
	}
	s.stepNext()
	if _, e := s.Submit(request(c)); e != nil {
		t.Fatal(e)
	}
	r, e := s.ListRecentSession(0, 5)
	if e != nil {
		t.Fatal(e)
	}
	if got := fmt.Sprint(r.Total, r.Completed, r.Active, r.ImageCount, r.Downloadable, len(r.Items)); got != "26 25 1 25 25 5" {
		t.Fatalf("summary (total, completed, active, images, downloadable, shown) %s", got)
	}
	dest := filepath.Join(t.TempDir(), "本次.zip")
	n, e := s.ExportRecentSession(dest)
	if e != nil || n != r.Downloadable {
		t.Fatal(n, e)
	}
	z, e := zip.OpenReader(dest)
	if e != nil {
		t.Fatal(e)
	}
	defer z.Close()
	if len(z.File) != 25 {
		t.Fatal("entries", len(z.File))
	}
	for i, entry := range z.File {
		if entry.Name != fmt.Sprintf("%03d.png", i+1) {
			t.Fatal(entry.Name)
		}
	}
	// With nothing finished in this run nothing is written.
	fresh := restart(t, s)
	none := filepath.Join(t.TempDir(), "none.zip")
	if n, e := fresh.ExportRecentSession(none); e == nil || n != 0 {
		t.Fatal("an empty run exported", n, e)
	}
	if !fileMissing(none) {
		t.Fatal("empty ZIP left behind")
	}
}

// The run is read through the task indexes: no step walks every task.
func TestRecentSessionReadUsesTheTaskIndexes(t *testing.T) {
	s := testService(t)
	where, args := s.recentWhere()
	plan := func(query string, args ...any) string {
		rows, e := s.store.db.Query("EXPLAIN QUERY PLAN "+query, args...)
		if e != nil {
			t.Fatal(e)
		}
		defer rows.Close()
		out := ""
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if e = rows.Scan(&id, &parent, &unused, &detail); e != nil {
				t.Fatal(e)
			}
			out += detail + "\n"
		}
		return out
	}
	list := plan(`SELECT body FROM objects WHERE kind='task' AND (`+where+`) ORDER BY created DESC,id LIMIT ? OFFSET ?`, append(args, 20, 0)...)
	if !strings.Contains(list, "INDEX task_created") {
		t.Fatal("the creation index is not used:", list)
	}
	for _, line := range strings.Split(list, "\n") {
		if strings.Contains(line, "SCAN objects") && !strings.Contains(line, "USING") {
			t.Fatal("a step walks every row:", line)
		}
	}
}

// Every status the queue counts as under way is counted as active in the summary
// (the summary's list and active() are one list).
func TestRecentSessionSummaryCountsEveryActiveStatus(t *testing.T) {
	s := testService(t)
	for i, status := range []string{"queued", "submitting", "running", "downloading", "blocked", "failed", "succeeded"} {
		seedRecent(t, s, fmt.Sprintf("s%d", i), status, fmt.Sprintf("2999-01-0%dT00:00:00.000000000Z", i+1), nil)
	}
	r, e := s.ListRecentSession(0, 20)
	if e != nil {
		t.Fatal(e)
	}
	if r.Total != 7 || r.Active != 4 || r.Completed != 1 {
		t.Fatalf("summary %+v", r)
	}
	for _, status := range []string{"queued", "submitting", "running", "downloading"} {
		if !active(status) {
			t.Fatal(status, "is not active()")
		}
	}
	if active("blocked") || active("succeeded") {
		t.Fatal("active() counts a status that is not under way")
	}
}

// The downloads read the originals under the data folder's read lock, so a swap
// of the folder (which holds the write lock) is waited for, not raced.
func TestExportsWaitForADataFolderSwap(t *testing.T) {
	s := testService(t)
	png := tinyPNG()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"data": []Output{{Base64: base64.StdEncoding.EncodeToString(png)}}})
	}))
	defer upstream.Close()
	c := saveConnection(t, s, upstream.URL)
	batch, e := s.Submit(request(c))
	if e != nil {
		t.Fatal(e)
	}
	s.stepNext()
	for name, export := range map[string]func(string) (int, error){
		"recent": s.ExportRecentSession,
		"batch":  func(path string) (int, error) { return s.ExportBatch(batch, path) },
	} {
		s.media.fs.Lock()
		done := make(chan error, 1)
		go func() {
			_, e := export(filepath.Join(t.TempDir(), name+".zip"))
			done <- e
		}()
		select {
		case e := <-done:
			s.media.fs.Unlock()
			t.Fatal(name, "export did not wait for the data folder lock", e)
		case <-time.After(150 * time.Millisecond):
		}
		s.media.fs.Unlock()
		select {
		case e := <-done:
			if e != nil {
				t.Fatal(name, e)
			}
		case <-time.After(5 * time.Second):
			t.Fatal(name, "export did not finish after the lock was released")
		}
	}
}
