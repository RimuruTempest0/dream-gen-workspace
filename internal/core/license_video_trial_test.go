package core

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"imageworkbench/internal/license"
)

func writeVideoCustomer(t *testing.T, imageBase, videoBase, videoUsageURL string, trialImages, trialClips int, withVideo bool, reuse *testCustomer) testCustomer {
	t.Helper()
	c := testCustomer{dir: t.TempDir()}
	if reuse != nil {
		c.id, c.code, c.priv = reuse.id, reuse.code, reuse.priv
	} else {
		pub, priv, _ := ed25519.GenerateKey(nil)
		c.priv = priv
		c.id, _ = license.NewSoftwareID()
		c.code, _ = license.NewCode()
		old := licensePublicKey
		licensePublicKey = base64.StdEncoding.EncodeToString(pub)
		t.Cleanup(func() { licensePublicKey = old })
	}
	check, _ := license.NewCodeCheck(c.code, c.id)
	conns := []license.Connection{
		{Slot: "image-1", Kind: "image", Name: "图片线路 1", BaseURL: imageBase, Model: "test-image", Key: "line-image-1", UsageURL: imageBase + "/usage"},
		{Slot: "llm-1", Kind: "llm", Name: "LLM 线路 1", BaseURL: imageBase, Model: "m", Key: "line-llm-1", Verified: true},
	}
	if withVideo {
		conns = append(conns,
			license.Connection{Slot: "video-1", Kind: "video", Name: "视频线路 1", BaseURL: videoBase, Model: "h3-enhanced-fast", Resolution: "480p", Key: "line-video-1", UsageURL: videoUsageURL},
			license.Connection{Slot: "video-2", Kind: "video", Name: "视频线路 2", BaseURL: videoBase, Model: "h3-enhanced-fast", Resolution: "480p", Key: "line-video-2"},
		)
	}
	for i := range conns {
		conns[i].KeyObf, _ = license.ObfuscateKey(conns[i].Key, c.id)
		conns[i].Key = ""
	}
	p := license.Profile{
		SoftwareID:      c.id,
		Customer:        "测试顾客",
		IssuedAt:        "2026-11-27T00:00:00Z",
		TrialImages:     trialImages,
		TrialVideoClips: trialClips,
		Connections:     conns,
		LinesRevision:   1,
		CodeCheck:       check,
	}
	signed, e := license.Sign(p, c.priv)
	if e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(filepath.Join(c.dir, license.FileName), signed, 0o600); e != nil {
		t.Fatal(e)
	}
	return c
}

func seedCanvasWithShots(t *testing.T, s *Service, nShots int) (Canvas, []string, []ClipRequest) {
	t.Helper()
	c := newCanvas(t, s, "视频试用测试")
	pic := importPNG(t, s, "shot.png", tinyPNG())
	script := scriptCard("s1", "海边")
	c.Cards = []CanvasCard{script}
	cardIDs := make([]string, 0, nShots)
	reqs := make([]ClipRequest, 0, nShots)
	for i := 0; i < nShots; i++ {
		cardID := NewID()
		reqID := NewID()
		card := shotCard(cardID, "s1", i+1)
		card.Seconds = 5
		card.Visual = "阳光下的海面"
		card.Candidates = []string{pic.ID}
		card.ClipRequests = []string{reqID}
		c.Cards = append(c.Cards, card)
		cardIDs = append(cardIDs, cardID)
		reqs = append(reqs, ClipRequest{CardID: cardID, RequestID: reqID})
	}
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	return saved, cardIDs, reqs
}

func TestVideoTrialUsageCounting(t *testing.T) {
	isolateLicenseState(t)
	s := testService(t)

	putTask := func(id, status string, trial, lost bool) {
		t.Helper()
		vt := VideoTask{
			ID: id, RequestID: id, Status: status, Trial: trial, Lost: lost,
			CreatedAt: Now(), UpdatedAt: Now(),
		}
		if e := s.store.Put("video_task", vt.ID, vt); e != nil {
			t.Fatal(e)
		}
	}

	// Trial tasks across all statuses.
	putTask(NewID(), "succeeded", true, false)
	putTask(NewID(), "downloading", true, false)
	putTask(NewID(), "download_failed", true, false)
	putTask(NewID(), "unknown", true, false)
	putTask(NewID(), "polling", true, true) // Lost == true -> used
	putTask(NewID(), "submitting", true, false)
	putTask(NewID(), "polling", true, false) // Lost == false -> inFlight
	putTask(NewID(), "queued", true, false)
	putTask(NewID(), "failed", true, false) // failed -> 0

	// Non-trial tasks must be ignored.
	putTask(NewID(), "succeeded", false, false)
	putTask(NewID(), "queued", false, false)
	putTask(NewID(), "submitting", false, false)

	s.mu.Lock()
	used, pending, inFlight := s.videoTrialUsageLocked()
	s.mu.Unlock()

	if used != 5 || inFlight != 2 || pending != 3 {
		t.Fatalf("got used=%d pending=%d inFlight=%d, want used=5 pending=3 inFlight=2", used, pending, inFlight)
	}
}

func TestVideoTrialDualWriteAndTamperMaxesBoth(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	_, videoSrv := newVideoFake(t)
	c := writeVideoCustomer(t, relay.URL, videoSrv.URL+"/v1", "", 10, 3, true, nil)

	s := testService(t)
	if e := s.LoadLicense(c.dir); e != nil {
		t.Fatal(e)
	}

	// Record 2 trial video tasks as succeeded -> dual-write should persist VideoUsed=2.
	for i := 0; i < 2; i++ {
		id := NewID()
		_ = s.store.Put("video_task", id, VideoTask{
			ID: id, RequestID: id, Status: "succeeded", Trial: true, CreatedAt: Now(), UpdatedAt: Now(),
		})
	}
	st := s.LicenseStatus()
	if !st.HasVideoLine || st.VideoTrialLimit != 3 || st.VideoTrialUsed != 2 || st.VideoTrialRemaining != 1 {
		t.Fatalf("unexpected status before tamper: %+v", st)
	}

	// New data folder on the same computer must inherit VideoUsed=2 from sharedLicense.
	s2 := testService(t)
	if e := s2.LoadLicense(c.dir); e != nil {
		t.Fatal(e)
	}
	st2 := s2.LicenseStatus()
	if st2.VideoTrialUsed != 2 || st2.VideoTrialRemaining != 1 {
		t.Fatalf("fresh data dir did not inherit VideoUsed=2: %+v", st2)
	}

	// Corrupt the DPAPI file to trigger tamper detection -> both Used and VideoUsed max out.
	bin := filepath.Join(licenseStateDir(), c.id+".bin")
	if e := os.WriteFile(bin, []byte("tampered"), 0o600); e != nil {
		t.Fatal(e)
	}
	s3 := testService(t)
	if e := s3.LoadLicense(c.dir); e != nil {
		t.Fatal(e)
	}
	st3 := s3.LicenseStatus()
	if st3.TrialUsed < 10 || st3.TrialRemaining != 0 {
		t.Fatalf("image trial not maxed on tamper: %+v", st3)
	}
	if st3.VideoTrialUsed < 3 || st3.VideoTrialRemaining != 0 {
		t.Fatalf("video trial not maxed on tamper: %+v", st3)
	}
}

func TestVideoTrialZeroLimitBlocksUntilActivated(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	_, videoSrv := newVideoFake(t)
	c := writeVideoCustomer(t, relay.URL, videoSrv.URL+"/v1", "", 10, 0, true, nil)

	s := testService(t)
	if e := s.LoadLicense(c.dir); e != nil {
		t.Fatal(e)
	}
	st := s.LicenseStatus()
	if !st.HasVideoLine || st.VideoTrialLimit != 0 || st.VideoTrialRemaining != 0 {
		t.Fatalf("expected HasVideoLine=true, VideoTrialLimit=0, VideoTrialRemaining=0, got %+v", st)
	}

	canvas, cardIDs, reqs := seedCanvasWithShots(t, s, 1)
	plan, e := s.PlanClips(canvas.ID, cardIDs)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.GenerateClips(canvas.ID, reqs, plan.Token); e == nil {
		t.Fatal("expected GenerateClips to fail when TrialVideoClips == 0")
	}

	// Activate -> GenerateClips succeeds.
	if _, e = s.Activate(c.code); e != nil {
		t.Fatal(e)
	}
	sub, e := s.GenerateClips(canvas.ID, reqs, plan.Token)
	if e != nil || len(sub) != 1 || sub[0].Error != "" {
		t.Fatalf("expected GenerateClips to succeed after activation: sub=%+v err=%v", sub, e)
	}
}

func TestVideoAndImageTrialQuotasAreIndependent(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	_, videoSrv := newVideoFake(t)
	c := writeVideoCustomer(t, relay.URL, videoSrv.URL+"/v1", "", 1, 1, true, nil)

	s := testService(t)
	if e := s.LoadLicense(c.dir); e != nil {
		t.Fatal(e)
	}

	// Exhaust image trial (1/1 used).
	_ = s.store.Put("task", NewID(), map[string]any{"id": NewID(), "status": "succeeded", "trial": true})
	st := s.LicenseStatus()
	if st.TrialRemaining != 0 || st.VideoTrialRemaining != 1 {
		t.Fatalf("unexpected initial quotas: %+v", st)
	}

	// Video clip generation must still succeed.
	canvas, cardIDs, reqs := seedCanvasWithShots(t, s, 1)
	plan, e := s.PlanClips(canvas.ID, cardIDs)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.GenerateClips(canvas.ID, reqs, plan.Token); e != nil {
		t.Fatalf("exhausted image trial blocked video generation: %v", e)
	}

	// Now video trial is exhausted (1 pending), image trial with a fresh service (video exhausted, image available).
	s2 := testService(t)
	c2 := writeVideoCustomer(t, relay.URL, videoSrv.URL+"/v1", "", 2, 1, true, nil)
	if e = s2.LoadLicense(c2.dir); e != nil {
		t.Fatal(e)
	}
	_ = s2.store.Put("video_task", NewID(), VideoTask{
		ID: NewID(), RequestID: NewID(), Status: "succeeded", Trial: true, CreatedAt: Now(), UpdatedAt: Now(),
	})
	imgLine := imageLine(t, s2, "image-1")
	s2.mu.Lock()
	imgErr := s2.ensureCanGenerateLocked(1, imgLine.ID)
	s2.mu.Unlock()
	if imgErr != nil {
		t.Fatalf("exhausted video trial blocked image generation: %v", imgErr)
	}
}

func TestVideoSubmitStopsWithoutPostWhenTrialExhausted(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	fake, videoSrv := newVideoFake(t)
	c := writeVideoCustomer(t, relay.URL, videoSrv.URL+"/v1", "", 5, 1, true, nil)

	s := testService(t)
	if e := s.LoadLicense(c.dir); e != nil {
		t.Fatal(e)
	}
	useClipLLM(t, s)
	canvas, cardIDs, reqs := seedCanvasWithShots(t, s, 1)
	plan, e := s.PlanClips(canvas.ID, cardIDs)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.GenerateClips(canvas.ID, reqs, plan.Token); e != nil {
		t.Fatal(e)
	}
	// The prompt is prepared first (the queue is not running here), then the clip is queued.
	s.clipPrepare(reqs[0].RequestID)
	// Simulate another task already consuming the single trial clip before videoSubmit runs.
	otherID := NewID()
	_ = s.store.Put("video_task", otherID, VideoTask{
		ID: otherID, RequestID: otherID, Status: "succeeded", Trial: true, CreatedAt: Now(), UpdatedAt: Now(),
	})

	s.videoSubmit(reqs[0].RequestID)

	fake.mu.Lock()
	posts := len(fake.posts)
	fake.mu.Unlock()
	if posts != 0 {
		t.Fatalf("expected 0 POSTs when trial exhausted, got %d", posts)
	}
	var vt VideoTask
	if e = s.store.Get("video_task", reqs[0].RequestID, &vt); e != nil {
		t.Fatal(e)
	}
	if vt.Status != "failed" || vt.Error == "" {
		t.Fatalf("expected queued task to fail cleanly, got status=%q err=%q", vt.Status, vt.Error)
	}
}

func TestVideoUnknownStopsAutoResendWhenTrialExhausted(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	_, videoSrv := newVideoFake(t)
	c := writeVideoCustomer(t, relay.URL, videoSrv.URL+"/v1", "", 5, 1, true, nil)

	s := testService(t)
	if e := s.LoadLicense(c.dir); e != nil {
		t.Fatal(e)
	}
	canvas, cardIDs, reqs := seedCanvasWithShots(t, s, 1)
	plan, e := s.PlanClips(canvas.ID, cardIDs)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.GenerateClips(canvas.ID, reqs, plan.Token); e != nil {
		t.Fatal(e)
	}

	s.mu.Lock()
	var vt VideoTask
	if e = s.store.Get("video_task", reqs[0].RequestID, &vt); e != nil {
		s.mu.Unlock()
		t.Fatal(e)
	}
	vt.Status = "submitting"
	s.videoUnknownLocked(&vt, "no reply", false)
	s.mu.Unlock()

	if vt.ResentAs != "" {
		t.Fatalf("expected no resend when trial clip quota exhausted, got ResentAs=%q", vt.ResentAs)
	}
	if !strings.Contains(vt.Error, "no reply") {
		t.Fatalf("expected original reason preserved in Error, got %q", vt.Error)
	}
	tasks, _ := s.listVideoTasks()
	if len(tasks) != 1 {
		t.Fatalf("expected only 1 task (no resend queued), got %d", len(tasks))
	}
}

func TestVideoUpstreamUsageFetchAndClamp(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t) // image-1 has 0.33 USD remaining
	_, videoSrv := newVideoFake(t)

	videoRemaining := 1.50
	usageSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"mode":  "quota_limited",
			"quota": map[string]any{"remaining": videoRemaining, "unit": "USD"},
		})
	}))
	t.Cleanup(usageSrv.Close)

	c := writeVideoCustomer(t, relay.URL, videoSrv.URL+"/v1", usageSrv.URL, 5, 2, true, nil)
	s := testService(t)
	if e := s.LoadLicense(c.dir); e != nil {
		t.Fatal(e)
	}

	// Trigger background usage fetch and wait briefly for it to complete.
	_ = s.LicenseStatus()
	deadline := time.Now().Add(2 * time.Second)
	var st LicenseStatus
	for time.Now().Before(deadline) {
		st = s.LicenseStatus()
		if st.VideoUpstreamRemaining != "" && st.UpstreamRemaining != "" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if st.VideoUpstreamRemaining != "1.50 USD" {
		t.Fatalf("expected VideoUpstreamRemaining='1.50 USD', got %q", st.VideoUpstreamRemaining)
	}
	if st.VideoTrialRemaining != 2 || st.TrialRemaining != 5 {
		t.Fatalf("unexpected remaining counts: %+v", st)
	}

	// Now video-1 upstream reports 0 remaining: VideoTrialRemaining clamps to 0, TrialRemaining stays 5.
	videoRemaining = 0
	s.mu.Lock()
	s.lic.videoUsage.at = time.Time{}
	s.mu.Unlock()
	_ = s.LicenseStatus()
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		st = s.LicenseStatus()
		if st.VideoUpstreamRemaining == "0.00 USD" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if st.VideoTrialRemaining != 0 {
		t.Fatalf("expected VideoTrialRemaining=0 when video-1 upstream exhausted, got %d", st.VideoTrialRemaining)
	}
	if st.TrialRemaining != 5 {
		t.Fatalf("expected image TrialRemaining=5 unaffected by video-1 upstream, got %d", st.TrialRemaining)
	}

	// Also visible after activation.
	if st, e := s.Activate(c.code); e != nil || st.VideoUpstreamRemaining != "0.00 USD" {
		t.Fatalf("expected VideoUpstreamRemaining in active mode too, got %+v err=%v", st, e)
	}
}
