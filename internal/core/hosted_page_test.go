package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"imageworkbench/internal/license"
)

// What the page is served of texts kept from earlier versions and of 创作's
// runs (the agent program is a stand-in): the calls the program makes on failing
// lines are tried one by one in app_hosted_lines_test.go.
func TestHostedPageIsServedNoAddressOfARunOrAStoredTask(t *testing.T) {
	const domain, other = "provider.example", "upstream.example"
	// Numbers a connection dialled (documentation addresses), and a proxy on this
	// computer, which is the person's own.
	const dialled, dialled6, proxy = "203.0.113.9:443", "[2001:db8::9]:443", "127.0.0.1:7890"
	// named is a number a gateway names in its own words.
	const named = "203.0.113.7:8443"
	reason := `API Error: Post "https://llm.` + domain + `/v1/messages": dial tcp ` + dialled + `: i/o timeout; dial tcp ` + dialled6 + `; proxyconnect tcp: dial tcp ` + proxy + `; tls: failed to verify certificate: x509: certificate is valid for *.` + other + `, api.` + other + `, not llm.` + domain + `; gateway ` + named + ` did not answer。请检查网络`
	for _, mode := range []string{"trial", "active"} {
		t.Run(mode, func(t *testing.T) {
			isolateLicenseState(t)
			s := testService(t)
			llm := saveLLM(t, s, "https://llm."+domain+"/v1")
			image := saveConnection(t, s, "https://image."+domain+":8443/v1")
			changeConnection(t, s, llm.ID, func(c *Connection) { c.Managed = "llm-1" })
			changeConnection(t, s, image.ID, func(c *Connection) { c.Managed = "image-1" })
			old := Task{ID: "old", BatchID: "old", Status: "failed", CreatedAt: Now(), Connection: image,
				Error:      `Post "https://image.` + domain + `:8443/v1/images/generations": EOF`,
				Prompt:     "机房在 " + dialled,
				Diagnostic: GenerationDiagnostic{RequestURL: "https://image." + domain + ":8443/v1/images/generations", NetworkError: "lookup image." + domain + ": no such host; dial tcp " + dialled}}
			if e := s.store.Put("task", old.ID, old); e != nil {
				t.Fatal(e)
			}
			// The same lines in an edition that is not hosted: served as kept.
			task, e := s.GetTask("old")
			if e != nil {
				t.Fatal(e)
			}
			if got := OnPage(s, task); !reflect.DeepEqual(got, task) || s.OnPageText(old.Error) != old.Error {
				t.Fatalf("%+v", got)
			}

			massMarket(t)
			s.mu.Lock()
			s.lic = licenseState{mode: mode, profile: &license.Profile{SoftwareID: "IW-PAGE", TrialImages: 9}}
			s.mu.Unlock()
			s.agentRunner = func(context.Context, agentInvocation) error { return errors.New(reason) }
			s.Start(func() {})
			id, e := s.StartAgentAnalysis(agentInput(llm, image))
			if e != nil {
				t.Fatal(e)
			}
			waitFor(t, "a failed run", func() bool {
				r, e := s.GetAgentRun(id)
				return e == nil && r.Status == "failed"
			})
			served := func(name string, v any) {
				t.Helper()
				b, e := json.Marshal(v)
				if e != nil {
					t.Fatal(e)
				}
				for _, secret := range []string{domain, other, named, "dial tcp " + dialled, dialled6} {
					if strings.Contains(string(b), secret) {
						t.Errorf("%s names %s: %s", name, secret, b)
					}
				}
				if !strings.Contains(string(b), "[地址已隐藏]") {
					t.Errorf("%s says nothing was there: %s", name, b)
				}
			}
			run, e := s.GetAgentRun(id)
			if e != nil || !strings.Contains(run.Error, domain) {
				t.Fatal("the run does not quote the line:", run.Error, e)
			}
			served("GetAgentRun", OnPage(s, run))
			runs, e := s.ListAgentRuns(0, 20)
			if e != nil {
				t.Fatal(e)
			}
			served("ListAgentRuns", OnPage(s, runs))
			progress, e := s.CurrentSmartProgress()
			if e != nil {
				t.Fatal(e)
			}
			if b, _ := json.Marshal(OnPage(s, progress)); strings.Contains(string(b), domain) {
				t.Errorf("CurrentSmartProgress names a line: %s", b)
			}
			if task, e = s.GetTask("old"); e != nil {
				t.Fatal(e)
			}
			got := OnPage(s, task)
			served("GetTask", got)
			// The rest of the record is as it was, and what the program keeps
			// still has its address to send to.
			if got.ID != task.ID || got.Status != task.Status || got.CreatedAt != task.CreatedAt || got.Connection.Model != task.Connection.Model {
				t.Errorf("%+v", got)
			}
			if !strings.Contains(task.Connection.BaseURL, domain) || !strings.Contains(task.Error, domain) {
				t.Error("the record the program keeps was changed:", task.Connection.BaseURL, task.Error)
			}
			text := s.OnPageText(reason)
			for _, secret := range []string{domain, other, named, dialled, dialled6} {
				if strings.Contains(text, secret) {
					t.Error(secret, "in", text)
				}
			}
			if !strings.Contains(text, proxy) || !strings.HasSuffix(text, "。请检查网络") {
				t.Error(text)
			}
			// What the person wrote is served as written.
			if got.Prompt != task.Prompt {
				t.Error(got.Prompt)
			}
		})
	}
}

// The agent program keeps what the bridge answers it in its conversation
// records, in the data folder: in the hosted edition with no line's address.
func TestHostedAgentRecordsAreToldNoLineAddress(t *testing.T) {
	const dialled = "203.0.113.9:443"
	for _, way := range []string{"refused", "502", "stream"} {
		t.Run(way, func(t *testing.T) {
			var server *httptest.Server
			server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				said := fmt.Sprintf(`{"type":"error","error":{"message":"upstream %s at %s: dial tcp %s: i/o timeout"}}`, server.URL, server.Listener.Addr(), dialled)
				if way == "stream" {
					// The reply has begun, and ends in an error of the line.
					w.Header().Set("Content-Type", "text/event-stream")
					fmt.Fprintf(w, "event: error\ndata: %s\n\n", said)
					return
				}
				w.WriteHeader(502)
				io.WriteString(w, said)
			}))
			defer server.Close()
			base := server.URL
			host := strings.TrimPrefix(base, "http://")
			if way == "refused" {
				server.Close()
			}
			s := testService(t)
			llm := saveLLM(t, s, base+"/v1")
			changeConnection(t, s, llm.ID, func(c *Connection) { c.Managed, c.BaseURL = "llm-1", base+"/v1" })
			if e := s.store.Get("connection", llm.ID, &llm); e != nil {
				t.Fatal(e)
			}
			run := AgentRun{ID: NewID(), Status: "analyzing", CreatedAt: Now(), LLMConnection: llm}
			if e := s.store.Put("agent_run", run.ID, run); e != nil {
				t.Fatal(e)
			}
			ask := func() string {
				t.Helper()
				ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				defer cancel()
				bridge, token, stop, e := startAgentBridge(ctx, s, run, "llm-secret-456")
				if e != nil {
					t.Fatal(e)
				}
				defer stop()
				req, _ := http.NewRequestWithContext(ctx, "POST", bridge+"/v1/messages", strings.NewReader(`{"model":"mock-model"}`))
				req.Header.Set("Authorization", "Bearer "+token)
				resp, e := http.DefaultClient.Do(req)
				if e != nil {
					t.Fatal(e)
				}
				defer resp.Body.Close()
				body, _ := io.ReadAll(resp.Body)
				return string(body)
			}
			if said := ask(); !strings.Contains(said, host) {
				t.Fatal("another edition lost the address:", said)
			}
			massMarket(t)
			said := ask()
			if strings.Contains(said, host) || strings.Contains(said, dialled) || !strings.Contains(said, "[地址已隐藏]") {
				t.Error(said)
			}
		})
	}
}
