package core

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"imageworkbench/internal/license"
)

func TestDefiniteUnbilledVideoFailure(t *testing.T) {
	dialErr := &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")}
	proxyErr := &net.OpError{Op: "proxyconnect", Net: "tcp", Err: errors.New("proxy refused")}
	dnsErr := &net.DNSError{Err: "no such host", Name: "example.com"}
	tlsErr := tls.RecordHeaderError{Msg: "first record does not look like a TLS handshake"}
	midPostErr := io.EOF
	timeoutErr := context.DeadlineExceeded

	cases := []struct {
		name   string
		status int
		resp   []byte
		err    error
		want   bool
	}{
		{name: "dial error", status: 0, err: dialErr, want: true},
		{name: "proxyconnect error", status: 0, err: proxyErr, want: true},
		{name: "dns error", status: 0, err: dnsErr, want: true},
		{name: "tls handshake error", status: 0, err: tlsErr, want: true},
		{name: "mid-post disconnect", status: 0, err: midPostErr, want: false},
		{name: "mid-post timeout", status: 0, err: timeoutErr, want: false},
		{name: "http 401", status: 401, resp: []byte(`{"error":"unauthorized"}`), want: true},
		{name: "http 403", status: 403, resp: []byte(`{"error":"forbidden"}`), want: true},
		{name: "http 404", status: 404, resp: []byte(`{"error":"not found"}`), want: true},
		{name: "http 429", status: 429, resp: []byte(`{"error":"rate limit"}`), want: true},
		{name: "http 500", status: 500, resp: []byte(`{"error":"internal error"}`), want: true},
		{name: "http 503", status: 503, resp: []byte(`{"error":"unavailable"}`), want: true},
		{name: "http 502 maybeAccepted", status: 502, resp: []byte(`{"error":"bad gateway"}`), want: false},
		{name: "http 504 maybeAccepted", status: 504, resp: []byte(`{"error":"gateway timeout"}`), want: false},
		{name: "http 520 maybeAccepted", status: 520, want: false},
		{name: "http 521 maybeAccepted", status: 521, want: false},
		{name: "http 522 maybeAccepted", status: 522, want: false},
		{name: "http 523 maybeAccepted", status: 523, want: false},
		{name: "http 524 maybeAccepted", status: 524, want: false},
		{name: "200 with bodyError and no remoteID", status: 200, resp: []byte(`{"error":{"message":"quota exceeded"}}`), want: true},
		{name: "200 without remoteID and without bodyError", status: 200, resp: []byte(`{"status":"queued"}`), want: false},
		{name: "200 with remoteID", status: 200, resp: []byte(`{"id":"task_123"}`), want: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := classifyVideoPost(nil, tc.status, tc.resp, "secret-key", "zh-CN", tc.err).kind == videoPostUnbilledFail
			if got != tc.want {
				t.Fatalf("classifyVideoPost(%d, %q, %v).kind == videoPostUnbilledFail = %v, want %v", tc.status, string(tc.resp), tc.err, got, tc.want)
			}
		})
	}
}

func setupHostedVideoService(t *testing.T, v1URL, v2URL string, withV2 bool, activate bool) *Service {
	t.Helper()
	fastVideo(t)
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	base := writeCustomer(t, relay.URL, 5, 1, "line-image-1", nil)
	massMarket(t)
	program := t.TempDir()

	conns := []license.Connection{
		{Slot: "image-1", Kind: "image", Name: "图片线路 1", BaseURL: relay.URL, Model: "test-image"},
		{Slot: "llm-1", Kind: "llm", Name: "LLM 线路 1", BaseURL: relay.URL, Model: "m", Verified: true},
		{Slot: "video-1", Kind: "video", Name: "视频线路 1", BaseURL: v1URL, Model: "h3-enhanced-fast", Resolution: "768p"},
	}
	if withV2 {
		conns = append(conns, license.Connection{Slot: "video-2", Kind: "video", Name: "视频线路 2", BaseURL: v2URL, Model: "h3-enhanced-fast", Resolution: "768p"})
	}
	for i := range conns {
		conns[i].KeyObf, _ = license.ObfuscateKey("k-"+conns[i].Slot, base.id)
	}
	check, _ := license.NewCodeCheck(base.code, base.id)
	data, e := license.Sign(license.Profile{
		SoftwareID:      base.id,
		Customer:        "顾客 V",
		TrialImages:     5,
		TrialVideoClips: 3,
		Connections:     conns,
		LinesRevision:   1,
		CodeCheck:       check,
	}, base.priv)
	if e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(filepath.Join(program, license.FileName), data, 0600); e != nil {
		t.Fatal(e)
	}

	s := testService(t)
	if e = s.LoadLicense(program); e != nil {
		t.Fatal(e)
	}
	if activate {
		if _, e = s.Activate(base.code); e != nil {
			t.Fatal(e)
		}
	}
	s.Start(nil)
	return s
}

func makeHostedVideoCanvas(t *testing.T, s *Service) (Canvas, []string) {
	t.Helper()
	cs, e := s.ListConnections()
	if e != nil {
		t.Fatal(e)
	}
	var v1 Connection
	for _, c := range cs {
		if c.Managed == "video-1" {
			v1 = c
			break
		}
	}
	if v1.ID == "" {
		t.Fatalf("expected managed video-1 in ListConnections, got %+v", cs)
	}
	c, reqs := clipCanvas(t, s, 1, v1)
	line, e := s.ResolveCanvasVideoLine(c.ID)
	if e != nil || !line.Ready || line.ConnectionID != v1.ID {
		t.Fatalf("expected hosted video line ready on video-1, got %+v %v", line, e)
	}
	return c, reqs
}

func TestHostedVideoTrialHidesAndNeverFailsOverToVideo2(t *testing.T) {
	v1Fake, v1Srv := newVideoFake(t)
	v2Fake, v2Srv := newVideoFake(t)
	v1Fake.mode = func(n int) string { return "boom" }

	s := setupHostedVideoService(t, v1Srv.URL+"/v1", v2Srv.URL+"/v1", true, false)

	// Trial hides video-2 in ListConnections.
	if got := listed(t, s); !strings.Contains(got, "视频线路 1") || strings.Contains(got, "视频线路 2") {
		t.Fatalf("trial connections = %s", got)
	}

	// videoConnKeyLocked refuses video-2 during trial.
	s.mu.Lock()
	all, _ := List[Connection](s.store, "connection")
	var v2ID string
	for _, conn := range all {
		if conn.Managed == "video-2" {
			v2ID = conn.ID
		}
	}
	_, _, connErr := s.videoConnKeyLocked(v2ID)
	s.mu.Unlock()
	if connErr == nil {
		t.Fatal("expected videoConnKeyLocked to reject video-2 in trial mode")
	}

	// Submitting a clip when video-1 returns 500 must fail on video-1 without touching video-2.
	canvas, reqs := makeHostedVideoCanvas(t, s)
	confirmAndGenerate(t, s, canvas, []string{"h1"}, reqs)
	st := waitClip(t, s, reqs[0], "failed")
	if st.State != "failed" {
		t.Fatalf("expected failed, got %+v", st)
	}
	if v1Fake.postCount() != 1 || v2Fake.postCount() != 0 {
		t.Fatalf("trial failover leak: v1Posts=%d, v2Posts=%d", v1Fake.postCount(), v2Fake.postCount())
	}
}

func TestHostedVideoActiveFailoverToVideo2AndBindsPollAndDownload(t *testing.T) {
	for _, tc := range []struct {
		name     string
		v1Mode   string
		closedV1 bool
	}{
		{name: "http 500", v1Mode: "boom"},
		{name: "http 401", v1Mode: "401"},
		{name: "http 403", v1Mode: "403"},
		{name: "http 404", v1Mode: "404"},
		{name: "http 429", v1Mode: "429"},
		{name: "http 503", v1Mode: "503"},
		{name: "200 bodyError", v1Mode: "errbody"},
		{name: "dial error", closedV1: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			v1Fake, v1Srv := newVideoFake(t)
			v2Fake, v2Srv := newVideoFake(t)
			if tc.closedV1 {
				v1Srv.Close()
			} else if tc.v1Mode == "401" || tc.v1Mode == "403" || tc.v1Mode == "404" || tc.v1Mode == "429" || tc.v1Mode == "503" {
				v1Srv.Close()
				v1Srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					v1Fake.mu.Lock()
					v1Fake.posts = append(v1Fake.posts, map[string]any{"hit": true})
					v1Fake.mu.Unlock()
					switch tc.v1Mode {
					case "401":
						w.WriteHeader(401)
					case "403":
						w.WriteHeader(403)
					case "404":
						w.WriteHeader(404)
					case "429":
						w.WriteHeader(429)
					case "503":
						w.WriteHeader(503)
					}
					io.WriteString(w, `{"error":{"message":"refused with k-video-1"}}`)
				}))
				t.Cleanup(v1Srv.Close)
			} else {
				v1Fake.mode = func(n int) string { return tc.v1Mode }
			}

			s := setupHostedVideoService(t, v1Srv.URL+"/v1", v2Srv.URL+"/v1", true, true)

			// Active mode shows both video-1 and video-2.
			if got := listed(t, s); !strings.Contains(got, "视频线路 1") || !strings.Contains(got, "视频线路 2") {
				t.Fatalf("active connections = %s", got)
			}

			canvas, reqs := makeHostedVideoCanvas(t, s)
			confirmAndGenerate(t, s, canvas, []string{"h1"}, reqs)
			st := waitClip(t, s, reqs[0], "done")
			if st.State != "done" {
				t.Fatalf("expected done after failover, got %+v", st)
			}

			v1Fake.mu.Lock()
			v1Polls := len(v1Fake.polls)
			v1Contents := v1Fake.contents
			v1Fake.mu.Unlock()
			v2Fake.mu.Lock()
			v2Posts := len(v2Fake.posts)
			v2Polls := len(v2Fake.polls)
			v2Contents := v2Fake.contents
			v2Auth := append([]string(nil), v2Fake.auth...)
			v2Fake.mu.Unlock()

			if v2Posts != 1 || v2Polls == 0 || v2Contents != 1 {
				t.Fatalf("expected video-2 to handle POST, poll, and download; got posts=%d polls=%d contents=%d", v2Posts, v2Polls, v2Contents)
			}
			if v1Polls != 0 || v1Contents != 0 {
				t.Fatalf("expected video-1 to have 0 polls/downloads after failover; got polls=%d contents=%d", v1Polls, v1Contents)
			}
			if len(v2Auth) == 0 || v2Auth[0] != "Bearer k-video-2" {
				t.Fatalf("expected video-2 key in Authorization, got %v", v2Auth)
			}

			// Verify task ConnectionID is bound to video-2.
			s.mu.Lock()
			tasks, _ := s.listVideoTasks()
			allConns, _ := List[Connection](s.store, "connection")
			var v2ID string
			for _, c := range allConns {
				if c.Managed == "video-2" {
					v2ID = c.ID
				}
			}
			s.mu.Unlock()
			if len(tasks) != 1 || tasks[0].ConnectionID != v2ID {
				t.Fatalf("expected task ConnectionID=%s, got %+v", v2ID, tasks)
			}

			// Verify log records switch without leaking either key.
			page, e := s.ListLogs("", "video", reqs[0], 0, 50)
			if e != nil {
				t.Fatal(e)
			}
			foundSwitch := false
			for _, entry := range page.Items {
				if strings.Contains(entry.Message, "k-video-1") || strings.Contains(entry.Message, "k-video-2") {
					t.Fatalf("secret key leaked in log: %s", entry.Message)
				}
				if strings.Contains(entry.Message, "video-1") && strings.Contains(entry.Message, "video-2") {
					foundSwitch = true
				}
			}
			if !foundSwitch {
				t.Fatalf("expected failover log entry mentioning video-1 and video-2, got %+v", page.Items)
			}

			// Verify ledger recorded the failed video-1 attempt and accepted video-2 attempt.
			ledgerRaw, e := os.ReadFile(filepath.Join(s.store.Root, videoDir, "video-ledger.jsonl"))
			if e != nil {
				t.Fatal(e)
			}
			ledger := string(ledgerRaw)
			if !strings.Contains(ledger, `"accepted":false`) || !strings.Contains(ledger, `"accepted":true`) {
				t.Fatalf("expected both failed failover ledger entry and accepted entry, got:\n%s", ledger)
			}
		})
	}
}

func TestHostedVideoActiveDoesNotFailoverOnMaybeAcceptedOrUnknown(t *testing.T) {
	for _, tc := range []struct {
		name      string
		status    int
		mode      string
		wantState string
	}{
		{name: "http 502", status: 502, wantState: "failed"},
		{name: "http 504", status: 504, wantState: "failed"},
		{name: "http 520", status: 520, wantState: "failed"},
		{name: "http 522", status: 522, wantState: "failed"},
		{name: "http 524", status: 524, wantState: "failed"},
		{name: "mid-post drop", mode: "drop", wantState: "unknown"},
		{name: "200 no task id", mode: "noid", wantState: "unknown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			v1Fake, v1Srv := newVideoFake(t)
			v2Fake, v2Srv := newVideoFake(t)
			if tc.status != 0 {
				v1Srv.Close()
				v1Srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					v1Fake.mu.Lock()
					v1Fake.posts = append(v1Fake.posts, map[string]any{"hit": true})
					v1Fake.mu.Unlock()
					w.WriteHeader(tc.status)
					io.WriteString(w, `{"error":{"message":"gateway error"}}`)
				}))
				t.Cleanup(v1Srv.Close)
			} else {
				v1Fake.mode = func(n int) string { return tc.mode }
			}

			s := setupHostedVideoService(t, v1Srv.URL+"/v1", v2Srv.URL+"/v1", true, true)
			canvas, reqs := makeHostedVideoCanvas(t, s)
			confirmAndGenerate(t, s, canvas, []string{"h1"}, reqs)

			// Wait until either failed or a resend is queued (unknown).
			waitFor(t, "v1 attempt settled without failover", func() bool {
				s.mu.Lock()
				tasks, _ := s.listVideoTasks()
				s.mu.Unlock()
				if len(tasks) == 0 {
					return false
				}
				if tc.wantState == "failed" {
					return tasks[0].Status == "failed"
				}
				return tasks[0].Status == "unknown" || len(tasks) > 1
			})

			if v2Fake.postCount() != 0 {
				t.Fatalf("%s must NOT failover to video-2, but v2Posts=%d", tc.name, v2Fake.postCount())
			}
		})
	}
}

func TestHostedVideoActiveWithoutVideo2FailsCleanlyOnVideo1(t *testing.T) {
	v1Fake, v1Srv := newVideoFake(t)
	v1Fake.mode = func(n int) string { return "boom" }

	s := setupHostedVideoService(t, v1Srv.URL+"/v1", "", false, true)
	canvas, reqs := makeHostedVideoCanvas(t, s)
	confirmAndGenerate(t, s, canvas, []string{"h1"}, reqs)

	st := waitClip(t, s, reqs[0], "failed")
	if st.State != "failed" {
		t.Fatalf("expected failed cleanly on video-1, got %+v", st)
	}
}
