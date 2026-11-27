package admin

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"imageworkbench/internal/license"
)

func TestSaveVideoUpstreamDefaultsAndStripsSuffix(t *testing.T) {
	a := open(t)
	u, e := a.SaveUpstream(Upstream{
		Name:    "视频中转",
		Kind:    "video",
		BaseURL: "https://video.example.test/v1/videos/",
	})
	if e != nil {
		t.Fatal(e)
	}
	if u.BaseURL != "https://video.example.test/v1" {
		t.Fatalf("BaseURL = %q, want trailing /videos stripped", u.BaseURL)
	}
	if u.Model != "h3-enhanced-fast" {
		t.Fatalf("Model = %q, want h3-enhanced-fast", u.Model)
	}
	if u.Resolution != "768p" {
		t.Fatalf("Resolution = %q, want 768p", u.Resolution)
	}

	// Case-insensitive /VIDEOS suffix and explicit resolution/model.
	u2, e := a.SaveUpstream(Upstream{
		ID:         u.ID,
		Name:       "视频中转",
		Kind:       "video",
		BaseURL:    "https://video.example.test/v1/VIDEOS",
		Model:      "h3-turbo",
		Resolution: "608p",
		Mode:       "compatible",
		AuthMode:   "api-key",
		Protocol:   "async-jobs",
	})
	if e != nil {
		t.Fatal(e)
	}
	if u2.BaseURL != "https://video.example.test/v1" || u2.Model != "h3-turbo" || u2.Resolution != "608p" {
		t.Fatalf("unexpected u2: %+v", u2)
	}
	if u2.Mode != "" || u2.AuthMode != "" || u2.Protocol != "" {
		t.Fatalf("expected image/llm fields cleared, got %+v", u2)
	}

	// Invalid resolution rejected.
	if _, e = a.SaveUpstream(Upstream{
		Name:       "bad",
		Kind:       "video",
		BaseURL:    "https://video.example.test/v1",
		Resolution: "4k",
	}); e == nil {
		t.Fatal("expected invalid resolution to fail")
	}
}

func TestTestVideoUpstreamFreeModelsOnly(t *testing.T) {
	var called []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = append(called, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization"))
		if r.URL.Path != "/v1/models" || r.Method != http.MethodGet {
			http.Error(w, "unexpected endpoint", http.StatusBadRequest)
			return
		}
		if r.Header.Get("Authorization") != "Bearer sk-video-test-1234" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"id":"h3-enhanced-fast"},{"id":"h3-turbo"}]}`))
	}))
	defer srv.Close()

	a := open(t)
	res, e := a.TestVideoUpstream(srv.URL+"/v1/videos/", "sk-video-test-1234")
	if e != nil {
		t.Fatal(e)
	}
	if len(called) != 1 || !strings.HasPrefix(called[0], "GET /v1/models Bearer sk-video-test-1234") {
		t.Fatalf("unexpected calls: %v", called)
	}
	if len(res.IDs) != 2 || res.IDs[0] != "h3-enhanced-fast" {
		t.Fatalf("unexpected IDs: %+v", res)
	}
	if res.Generation == "" {
		t.Fatalf("expected non-empty Generation note, got %+v", res)
	}

	// 401 reports auth failure without erroring out.
	resBad, e := a.TestVideoUpstream(srv.URL+"/v1", "sk-wrong")
	if e != nil {
		t.Fatal(e)
	}
	if len(resBad.IDs) != 0 || !strings.Contains(resBad.Models, "401") {
		t.Fatalf("expected 401 result, got %+v", resBad)
	}
}

func TestCreateAndUpdateCustomerTrialVideoClips(t *testing.T) {
	a := open(t)
	c1, e := a.CreateCustomer("视频客户 A", 0, -1)
	if e != nil {
		t.Fatal(e)
	}
	if c1.TrialImages != 20 || c1.TrialVideoClips != 2 {
		t.Fatalf("unexpected defaults: %+v", c1)
	}
	c2, e := a.CreateCustomer("视频客户 B", 10, 0)
	if e != nil {
		t.Fatal(e)
	}
	if c2.TrialImages != 10 || c2.TrialVideoClips != 0 {
		t.Fatalf("expected explicit 0 trialVideoClips, got %+v", c2)
	}

	// Clear Changed flag, then update trialVideoClips.
	a.mu.Lock()
	c2Ptr, _ := a.customerLocked(c2.ID)
	c2Ptr.Changed = false
	a.mu.Unlock()

	if e = a.SetCustomerNotes(c2.ID, "标准", "额度", 10, 5); e != nil {
		t.Fatal(e)
	}
	got := a.State().Customers[1]
	if got.TrialVideoClips != 5 || !got.Changed {
		t.Fatalf("expected TrialVideoClips=5 and Changed=true, got %+v", got)
	}

	a.mu.Lock()
	c2Ptr, _ = a.customerLocked(c2.ID)
	c2Ptr.Changed = false
	a.mu.Unlock()

	// Explicit 0 updates and marks Changed; -1 leaves unchanged.
	if e = a.SetCustomerNotes(c2.ID, "标准", "额度", 10, 0); e != nil {
		t.Fatal(e)
	}
	got = a.State().Customers[1]
	if got.TrialVideoClips != 0 || !got.Changed {
		t.Fatalf("expected TrialVideoClips=0 and Changed=true, got %+v", got)
	}
	a.mu.Lock()
	c2Ptr, _ = a.customerLocked(c2.ID)
	c2Ptr.Changed = false
	a.mu.Unlock()
	if e = a.SetCustomerNotes(c2.ID, "标准", "额度", 10, -1); e != nil {
		t.Fatal(e)
	}
	got = a.State().Customers[1]
	if got.TrialVideoClips != 0 || got.Changed {
		t.Fatalf("expected -1 to leave TrialVideoClips=0 and Changed=false, got %+v", got)
	}
}

func TestAutoAssignIgnoresVideoAndAutoAssignVideoPrefersDistinctUpstreams(t *testing.T) {
	a := open(t)
	stock(t, a, 2, "")
	v1, _ := a.SaveUpstream(Upstream{Name: "视频主", Kind: "video", BaseURL: "https://v1.example.test/v1", Resolution: "768p"})
	v2, _ := a.SaveUpstream(Upstream{Name: "视频备", Kind: "video", BaseURL: "https://v2.example.test/v1", Resolution: "608p"})
	if _, e := a.ImportKeys(v1.ID, "primary", "sk-vid-p1-0001\nsk-vid-p1-0002", ""); e != nil {
		t.Fatal(e)
	}
	if _, e := a.ImportKeys(v1.ID, "backup", "sk-vid-b1-0001", ""); e != nil {
		t.Fatal(e)
	}
	if _, e := a.ImportKeys(v2.ID, "backup", "sk-vid-b2-0001", ""); e != nil {
		t.Fatal(e)
	}

	c1, _ := a.CreateCustomer("客户 1", 20, 2)
	missing, e := a.AutoAssign(c1.ID)
	if e != nil || len(missing) != 0 {
		t.Fatalf("AutoAssign missing=%v err=%v", missing, e)
	}
	st := a.State()
	if st.Customers[0].Slots["video-1"] != "" || st.Customers[0].Slots["video-2"] != "" {
		t.Fatalf("AutoAssign must not assign video slots: %+v", st.Customers[0].Slots)
	}

	vMissing, e := a.AutoAssignVideo(c1.ID)
	if e != nil || len(vMissing) != 0 {
		t.Fatalf("AutoAssignVideo missing=%v err=%v", vMissing, e)
	}
	st = a.State()
	slots := st.Customers[0].Slots
	if slots["video-1"] == "" || slots["video-2"] == "" {
		t.Fatalf("expected both video slots assigned: %+v", slots)
	}
	var up1, up2 string
	for _, k := range st.Keys {
		if k.ID == slots["video-1"] {
			up1 = k.UpstreamID
		}
		if k.ID == slots["video-2"] {
			up2 = k.UpstreamID
		}
	}
	if up1 == "" || up2 == "" || up1 == up2 {
		t.Fatalf("expected distinct upstreams for video-1 (%s) and video-2 (%s)", up1, up2)
	}

	// Manual AssignKey allows any available video key to either video-1 or video-2.
	c2, _ := a.CreateCustomer("客户 2", 20, 2)
	var freePrim, freeBack string
	for _, k := range a.State().Keys {
		if k.Kind == "video" && k.Status == "available" {
			if k.Use == "primary" && freePrim == "" {
				freePrim = k.ID
			}
			if k.Use == "backup" && freeBack == "" {
				freeBack = k.ID
			}
		}
	}
	if e = a.AssignKey(c2.ID, "video-1", freeBack); e != nil {
		t.Fatalf("expected manual AssignKey of backup key to video-1 to succeed: %v", e)
	}
	if e = a.AssignKey(c2.ID, "video-2", freePrim); e != nil {
		t.Fatalf("expected manual AssignKey of primary key to video-2 to succeed: %v", e)
	}
}

func TestCustomerProfileFormat4OnlyWhenVideoAssigned(t *testing.T) {
	a := open(t)
	stock(t, a, 2, "")
	v1, _ := a.SaveUpstream(Upstream{Name: "视频主", Kind: "video", BaseURL: "https://v1.example.test/v1", Resolution: "768p"})
	v2, _ := a.SaveUpstream(Upstream{Name: "视频备", Kind: "video", BaseURL: "https://v2.example.test/v1", Resolution: "480p"})
	a.ImportKeys(v1.ID, "primary", "sk-vid-p1-0001", "")
	a.ImportKeys(v2.ID, "backup", "sk-vid-b2-0001", "")

	// Non-video customer with default TrialVideoClips=2 stays Format <= 3.
	cNoVideo, _ := a.CreateCustomer("纯图客户", 20, 2)
	a.AutoAssign(cNoVideo.ID)
	dat, _, e := a.CustomerProfile(cNoVideo.ID)
	if e != nil {
		t.Fatal(e)
	}
	pub := []string{a.State().SigningPublicKey}
	prof, e := license.Verify(dat, pub)
	if e != nil {
		t.Fatal(e)
	}
	if prof.Format >= 4 || prof.TrialVideoClips != 0 {
		t.Fatalf("expected format < 4 and TrialVideoClips=0 for non-video customer, got format=%d clips=%d", prof.Format, prof.TrialVideoClips)
	}

	// Video customer with explicit 0 trialVideoClips still gets Format 4 and Resolution.
	cVideo, _ := a.CreateCustomer("视频客户", 20, 0)
	a.AutoAssign(cVideo.ID)
	a.AutoAssignVideo(cVideo.ID)
	dat, _, e = a.CustomerProfile(cVideo.ID)
	if e != nil {
		t.Fatal(e)
	}
	prof, e = license.Verify(dat, pub)
	if e != nil {
		t.Fatal(e)
	}
	if prof.Format != 4 || prof.TrialVideoClips != 0 {
		t.Fatalf("expected format=4 and TrialVideoClips=0, got format=%d clips=%d", prof.Format, prof.TrialVideoClips)
	}
	resBySlot := map[string]string{}
	for _, conn := range prof.Connections {
		resBySlot[conn.Slot] = conn.Resolution
	}
	if resBySlot["video-1"] != "768p" || resBySlot["video-2"] != "480p" {
		t.Fatalf("unexpected resolutions: %+v", resBySlot)
	}

	// Update TrialVideoClips to 3 and verify Format 4 carries it.
	if e = a.SetCustomerNotes(cVideo.ID, "", "", 20, 3); e != nil {
		t.Fatal(e)
	}
	dat, _, e = a.CustomerProfile(cVideo.ID)
	if e != nil {
		t.Fatal(e)
	}
	prof, e = license.Verify(dat, pub)
	if e != nil {
		t.Fatal(e)
	}
	if prof.Format != 4 || prof.TrialVideoClips != 3 {
		t.Fatalf("expected format=4 and TrialVideoClips=3, got format=%d clips=%d", prof.Format, prof.TrialVideoClips)
	}

	// video-2 without video-1 is rejected by CustomerProfile.
	if e = a.UnassignKey(cVideo.ID, "video-1"); e != nil {
		t.Fatal(e)
	}
	if _, _, e = a.CustomerProfile(cVideo.ID); e == nil {
		t.Fatal("expected CustomerProfile to reject video-2 without video-1")
	}
}
