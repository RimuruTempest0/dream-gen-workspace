package core

// What has to hold before the canvas line reaches customers (0.9.20): no service
// address on a shot card, a trial that counts a clip that may have been billed,
// and a diagnostic package that says what the video side did.

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
)

// The reason a look at an accepted clip failed carries Go's network error, with
// the service's full address; a card shows it, so the address goes.
func TestClipCheckProblemCarriesNoServiceAddress(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.processing = true
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitFor(t, "the clip to be accepted", func() bool { return clipState(t, s, requests[0]).Stage == "making" })
	// The service goes away: every look from now on fails to connect.
	server.CloseClientConnections()
	server.Close()
	var st ClipState
	waitFor(t, "a failed check on the card", func() bool {
		st = clipState(t, s, requests[0])
		return st.Problem != ""
	})
	host := strings.TrimPrefix(server.URL, "http://")
	for _, address := range []string{host, "127.0.0.1", "http://", "/v1/videos"} {
		if strings.Contains(st.Problem, address) {
			t.Fatalf("the card's problem carries %q: %s", address, st.Problem)
		}
	}
	if st.State != "waiting" {
		t.Fatal(st)
	}
}

// statusVideoService answers every submit with the given status.
func statusVideoService(t *testing.T, status int) (*atomic.Int32, *httptest.Server) {
	t.Helper()
	posts := &atomic.Int32{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(404)
			return
		}
		posts.Add(1)
		w.WriteHeader(status)
		io.WriteString(w, `{"error":{"message":"stand-in"}}`)
	}))
	t.Cleanup(server.Close)
	return posts, server
}

// A submit a gateway answered with 502, 504 or 520 to 524 may have been taken
// and billed: it counts as a used trial clip although the clip reads failed.
// Only a clear refusal gives the slot back.
func TestVideoTrialCountsASubmitThatMayHaveBeenBilled(t *testing.T) {
	for _, tc := range []struct {
		status int
		used   int
	}{
		{502, 1}, {504, 1}, {520, 1}, {522, 1}, {524, 1},
		{400, 0}, {401, 0}, {429, 0}, {500, 0}, {503, 0}, {525, 0},
	} {
		t.Run(strconv.Itoa(tc.status), func(t *testing.T) {
			isolateLicenseState(t)
			_, relay := newKeyRelay(t)
			posts, video := statusVideoService(t, tc.status)
			c := writeVideoCustomer(t, relay.URL, video.URL+"/v1", "", 5, 1, true, nil)
			s := testService(t)
			if e := s.LoadLicense(c.dir); e != nil {
				t.Fatal(e)
			}
			useClipLLM(t, s)
			canvas, cardIDs, reqs := seedCanvasWithShots(t, s, 2)
			plan, e := s.PlanClips(canvas.ID, cardIDs[:1])
			if e != nil {
				t.Fatal(e)
			}
			if _, e = s.GenerateClips(canvas.ID, reqs[:1], plan.Token); e != nil {
				t.Fatal(e)
			}
			s.clipPrepare(reqs[0].RequestID)
			s.videoSubmit(reqs[0].RequestID)
			if posts.Load() != 1 {
				t.Fatal("posts:", posts.Load())
			}
			if st := clipState(t, s, reqs[0].RequestID); st.State != "failed" || st.Watching {
				t.Fatalf("the clip: %+v", st)
			}
			st := s.LicenseStatus()
			if st.VideoTrialUsed != tc.used || st.VideoTrialRemaining != 1-tc.used {
				t.Fatalf("status %d: used=%d remaining=%d", tc.status, st.VideoTrialUsed, st.VideoTrialRemaining)
			}
			// The next clip: refused before any request when the slot is gone.
			next, e := s.PlanClips(canvas.ID, cardIDs[1:])
			if e == nil {
				_, e = s.GenerateClips(canvas.ID, reqs[1:], next.Token)
			}
			if tc.used == 1 && e == nil {
				t.Fatal("a second clip was accepted with the trial used up")
			}
			if tc.used == 0 && e != nil {
				t.Fatal("the slot was not given back:", e)
			}
			if posts.Load() != 1 {
				t.Fatal("posts:", posts.Load())
			}
		})
	}
}

// The diagnostic package says whether there are video lines (not their addresses
// or keys), the video trial's used and limit, and how many clips failed.
func TestDiagnosticPackageSaysWhatTheVideoSideDid(t *testing.T) {
	export := func(t *testing.T, s *Service) (diagnosticSummary, map[string]any, []byte) {
		t.Helper()
		dest := filepath.Join(t.TempDir(), "diag.zip")
		if e := s.ExportDiagnostics(dest, ""); e != nil {
			t.Fatal(e)
		}
		files := readZip(t, dest)
		var sum diagnosticSummary
		if e := json.Unmarshal(files["summary.json"], &sum); e != nil {
			t.Fatal(e)
		}
		raw := map[string]any{}
		if e := json.Unmarshal(files["summary.json"], &raw); e != nil {
			t.Fatal(e)
		}
		all := []byte{}
		for _, b := range files {
			all = append(all, b...)
		}
		return sum, raw, all
	}
	putClip := func(t *testing.T, s *Service, status string, trial bool, reason string) {
		t.Helper()
		id := NewID()
		if e := s.store.Put("video_task", id, VideoTask{ID: id, RequestID: id, Status: status, Trial: trial, Error: reason, CreatedAt: Now(), UpdatedAt: Now()}); e != nil {
			t.Fatal(e)
		}
	}

	t.Run("own video line", func(t *testing.T) {
		s := testService(t)
		const key, host = "sk-video-diag-9911", "video.diag-example.test"
		if _, e := s.SaveConnection(ConnectionInput{Kind: "video", Name: "诊断视频线路", BaseURL: "https://" + host + "/v1", Model: "h3-turbo", Key: key}); e != nil {
			t.Fatal(e)
		}
		reason := "Post \"https://" + host + "/v1/videos\": Bearer " + key
		putClip(t, s, "failed", false, reason)
		putClip(t, s, "failed", false, reason)
		putClip(t, s, "succeeded", false, "")
		putClip(t, s, "unknown", false, reason)
		s.store.appendLog("error", "video", "r", reason)
		sum, _, all := export(t, s)
		if len(sum.VideoLines) != 1 || sum.VideoLines[0].Name != "诊断视频线路" || sum.VideoLines[0].Model != "h3-turbo" || !sum.VideoLines[0].HasKey {
			t.Fatalf("video lines %+v", sum.VideoLines)
		}
		if sum.ClipsByStatus["failed"] != 2 || sum.ClipsByStatus["succeeded"] != 1 || sum.ClipsByStatus["unknown"] != 1 {
			t.Fatalf("clips %+v", sum.ClipsByStatus)
		}
		for _, secret := range []string{key, host} {
			if bytes.Contains(all, []byte(secret)) {
				t.Fatalf("diagnostic package carries %q", secret)
			}
		}
	})

	t.Run("no video line", func(t *testing.T) {
		s := testService(t)
		_, raw, _ := export(t, s)
		if lines, ok := raw["videoLines"].([]any); !ok || len(lines) != 0 {
			t.Fatal("videoLines:", raw["videoLines"])
		}
		for _, field := range []string{"videoTrialUsed", "videoTrialLimit", "clipsByStatus"} {
			if _, ok := raw[field]; !ok {
				t.Fatal("missing", field)
			}
		}
	})

	t.Run("hosted trial", func(t *testing.T) {
		isolateLicenseState(t)
		_, relay := newKeyRelay(t)
		_, video := newVideoFake(t)
		c := writeVideoCustomer(t, relay.URL, video.URL+"/v1", "", 5, 3, true, nil)
		s := testService(t)
		if e := s.LoadLicense(c.dir); e != nil {
			t.Fatal(e)
		}
		putClip(t, s, "succeeded", true, "")
		putClip(t, s, "failed", true, "stand-in")
		sum, raw, all := export(t, s)
		if raw["videoTrialUsed"] != float64(1) || raw["videoTrialLimit"] != float64(3) {
			t.Fatal("trial:", raw["videoTrialUsed"], raw["videoTrialLimit"])
		}
		if len(sum.VideoLines) != 2 || sum.ClipsByStatus["failed"] != 1 {
			t.Fatalf("summary %+v", sum)
		}
		for _, secret := range []string{strings.TrimPrefix(video.URL, "http://"), "line-video-1", "line-video-2"} {
			if bytes.Contains(all, []byte(secret)) {
				t.Fatalf("diagnostic package carries %q", secret)
			}
		}
	})
}
