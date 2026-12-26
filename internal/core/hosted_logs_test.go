package core

import (
	"archive/zip"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"imageworkbench/internal/i18n"
	"imageworkbench/internal/license"
)

// failingLine refuses every request like a service whose own words name it.
func failingLine(t *testing.T) *httptest.Server {
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(400)
		fmt.Fprintf(w, `{"error":{"message":"no route on %s, see %s/status"}}`, strings.TrimPrefix(server.URL, "http://"), server.URL)
	}))
	t.Cleanup(server.Close)
	return server
}

// The 日志 page of the hosted edition names no address of the provider's lines,
// in a line written now or in one written before; the other editions keep the
// addresses, which are their own and help them.
func TestHostedLogsNameNoAddressOfTheProvidersLines(t *testing.T) {
	// Named hosts, with and without a port, as an earlier version logged them.
	const named = "image.provider.example"
	old := []string{
		`Post "https://` + named + `:8443/v1/images/generations": dial tcp: lookup ` + named + `: no such host`,
		`dial tcp ` + named + `:8443: connectex: refused`,
	}
	for name, hosted := range map[string]string{"hosted trial": "trial", "hosted active": "active", "open": ""} {
		t.Run(name, func(t *testing.T) {
			isolateLicenseState(t)
			fastVideo(t)
			line := failingLine(t)
			host := strings.TrimPrefix(line.URL, "http://")
			s := testService(t)
			image := saveConnection(t, s, line.URL+"/v1")
			video := saveVideoService(t, s, line.URL+"/v1")
			other := saveConnection(t, s, "https://"+named+":8443/v1")
			massMarket(t)
			if hosted != "" {
				llm := saveAssistLLM(t, s, "语言线路", line.URL+"/anthropic")
				for id, slot := range map[string]string{image.ID: "image-1", video.ID: "video-1", other.ID: "image-2", llm.ID: "llm-1"} {
					changeConnection(t, s, id, func(c *Connection) { c.Managed = slot })
				}
				s.mu.Lock()
				s.lic = licenseState{mode: hosted, profile: &license.Profile{SoftwareID: "IW-LOGS", TrialImages: 9, TrialVideoClips: 9,
					Connections: []license.Connection{{Slot: "image-1", Kind: "image"}, {Slot: "video-1", Kind: "video"}}}}
				s.mu.Unlock()
			}

			s.Start(func() {})
			// A video line that fails, then a language model line that fails.
			c, requests := clipCanvas(t, s, 2, video)
			failed := func(request string) {
				t.Helper()
				waitFor(t, "a failed clip", func() bool {
					states, e := s.CanvasClipStates([]string{request})
					return e == nil && states[0].State == "failed"
				})
			}
			confirmAndGenerate(t, s, c, []string{"h1"}, requests[:1])
			failed(requests[0])
			changeConnection(t, s, useClipLLM(t, s).connID, func(c *Connection) { c.BaseURL = line.URL + "/anthropic" })
			c, e := s.GetCanvas(c.ID)
			if e != nil {
				t.Fatal(e)
			}
			confirmAndGenerate(t, s, c, []string{"h2"}, requests[1:])
			failed(requests[1])
			// An image line that fails.
			if _, e = s.Submit(request(image)); e != nil {
				t.Fatal(e)
			}
			waitFor(t, "a failed image", func() bool {
				tasks, e := List[Task](s.store, "task")
				return e == nil && len(tasks) == 1 && tasks[0].Status == "failed"
			})
			for _, message := range old {
				if _, e = s.store.db.Exec(`INSERT INTO app_logs(time,level,source,related_id,message) VALUES(?,?,?,?,?)`, Now(), "error", "image", "old", message); e != nil {
					t.Fatal(e)
				}
			}

			page, e := s.ListLogs("", "", "", 0, 200)
			if e != nil {
				t.Fatal(e)
			}
			sources := map[string]int{}
			shown := []string{}
			for _, entry := range page.Items {
				if strings.Contains(entry.Message, "no route on") {
					sources[entry.Source]++
				}
				shown = append(shown, entry.Message)
			}
			all := strings.Join(shown, "\n")
			// The failures are there to be read: both clips and the image.
			if sources["video"] < 2 || sources["image"] < 1 {
				t.Fatalf("%v\n%s", sources, all)
			}
			diagnostics := diagnosticText(t, s)
			if hosted == "" {
				for _, want := range []string{host, named + ":8443", "lookup " + named} {
					if !strings.Contains(all, want) {
						t.Errorf("the open edition lost %q:\n%s", want, all)
					}
				}
				return
			}
			words := i18n.T(s.Language(), "log.addressHidden")
			for where, text := range map[string]string{"the log page": all, "the diagnostic package": diagnostics} {
				if strings.Contains(text, host) || strings.Contains(text, named) {
					t.Errorf("%s names a line:\n%s", where, text)
				}
			}
			if !strings.Contains(all, words) {
				t.Errorf("nothing says an address was there:\n%s", all)
			}
			// What is written now is not even kept with the address.
			rows, e := s.store.db.Query(`SELECT message FROM app_logs WHERE related_id<>'old'`)
			if e != nil {
				t.Fatal(e)
			}
			defer rows.Close()
			for rows.Next() {
				var message string
				if e = rows.Scan(&message); e != nil {
					t.Fatal(e)
				}
				if strings.Contains(message, host) {
					t.Errorf("kept with the address: %q", message)
				}
			}
		})
	}
}

// diagnosticText is everything in a diagnostic package of s.
func diagnosticText(t *testing.T, s *Service) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "diagnostics.zip")
	if e := s.ExportDiagnostics(path, ""); e != nil {
		t.Fatal(e)
	}
	r, e := zip.OpenReader(path)
	if e != nil {
		t.Fatal(e)
	}
	defer r.Close()
	all := ""
	for _, file := range r.File {
		f, e := file.Open()
		if e != nil {
			t.Fatal(e)
		}
		b, e := io.ReadAll(f)
		f.Close()
		if e != nil {
			t.Fatal(e)
		}
		all += string(b)
	}
	return all
}
